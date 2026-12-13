//! Local password login (`LOCAL_LOGIN`, plan §3.4a): the login endpoint, its CSRF and rate limits, and the admin
//! services that create accounts and set passwords.
mod common;

use std::time::{Duration, Instant};

use axum::Router;
use axum::body::Body;
use common::*;
use http::{HeaderMap, Request, StatusCode, header};
use sea_orm::{ActiveModelTrait, ActiveValue::Set, ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter};
use serde_json::{Value, json};
use tabby_core::audit::{self, Actor};
use tabby_core::entities::{session, social_auth, user};
use tabby_core::{admin, passwords, util};
use tabby_server::login_limits::{ACCOUNT_FREE, IP_FREE};
use tower::ServiceExt;

const PASSWORD: &str = "correct horse battery staple";
const CSRF: &str = "csrf-token-for-tests";
const IP: &str = "203.0.113.10";

/// `passwords::verifications()` is process-wide; tests that read it, or time logins, take turns.
static SERIAL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

struct Login<'a> {
    username: &'a str,
    password: &'a str,
    ip: &'a str,
    cookie: Option<String>,
    header: Option<&'a str>,
    origin: Option<&'a str>,
}

impl<'a> Login<'a> {
    fn new(username: &'a str, password: &'a str) -> Self {
        Login {
            username,
            password,
            ip: IP,
            cookie: Some(format!("XSRF-TOKEN={CSRF}")),
            header: Some(CSRF),
            origin: None,
        }
    }

    async fn send(self, app: &Router) -> (StatusCode, HeaderMap, Value) {
        let mut req = Request::builder()
            .method("POST")
            .uri("/api/1/auth/local/login")
            .header(header::HOST, "tabby")
            .header(header::CONTENT_TYPE, "application/json")
            .header("x-forwarded-for", self.ip);
        if let Some(c) = &self.cookie {
            req = req.header(header::COOKIE, c);
        }
        if let Some(h) = self.header {
            req = req.header("X-XSRF-TOKEN", h);
        }
        if let Some(o) = self.origin {
            req = req.header(header::ORIGIN, o);
        }
        let body = json!({ "username": self.username, "password": self.password }).to_string();
        let res = app.clone().oneshot(req.body(Body::from(body)).unwrap()).await.unwrap();
        let (status, headers) = (res.status(), res.headers().clone());
        let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
        (status, headers, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }
}

fn set_cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    headers.get_all(header::SET_COOKIE).iter().find_map(|v| {
        let v = v.to_str().ok()?;
        let (k, rest) = v.split_once('=')?;
        (k == name).then(|| rest.split(';').next().unwrap_or_default().to_owned())
    })
}

async fn local_env() -> Env {
    let env = env_with(&[("LOCAL_LOGIN", "1")]).await;
    let alice = id_of(&env.db, "alice").await;
    admin::set_password(&env.db, &Actor::cli(), alice, PASSWORD).await.unwrap();
    env
}

async fn id_of(db: &DatabaseConnection, name: &str) -> i64 {
    user::Entity::find().filter(user::Column::Username.eq(name)).one(db).await.unwrap().unwrap().id
}

async fn audit_actions(db: &DatabaseConnection) -> Vec<String> {
    let page = audit::list(db, &Default::default(), admin::PageRequest::default()).await.unwrap();
    page.items.into_iter().rev().map(|e| e.action).collect()
}

#[tokio::test]
async fn success_logs_in_with_a_new_session_and_csrf_token() {
    let _serial = SERIAL.lock().await;
    let env = local_env().await;
    // A session from before the login, which must not survive it (fixation)
    let mut data = serde_json::Map::new();
    data.insert("oauth:github".into(), json!({"state": "x"}));
    let before = tabby_server::session::store_new(&env.db, &data).await.unwrap();

    let mut login = Login::new("alice", PASSWORD);
    login.cookie = Some(format!("XSRF-TOKEN={CSRF}; sessionid={before}"));
    let (status, headers, body) = login.send(&env.app).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let key = set_cookie(&headers, "sessionid").expect("a session cookie");
    assert_ne!(key, before, "the session key changes on login");
    assert!(session::Entity::find_by_id(before).one(&env.db).await.unwrap().is_none(), "the old row is gone");
    let csrf = set_cookie(&headers, "XSRF-TOKEN").expect("a new CSRF token");
    assert_ne!(csrf, CSRF);
    assert_eq!(headers.get(header::CACHE_CONTROL).unwrap(), "no-store");

    let req = Request::builder()
        .uri("/api/1/user")
        .header(header::HOST, "tabby")
        .header(header::COOKIE, format!("sessionid={key}"))
        .body(Body::empty())
        .unwrap();
    let res = env.app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let me = json(&axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap());
    assert_eq!(me["username"], "alice");
    let alice = user::Entity::find_by_id(id_of(&env.db, "alice").await).one(&env.db).await.unwrap().unwrap();
    assert!(alice.last_login.is_some());
}

#[tokio::test]
async fn wrong_password_is_refused() {
    let _serial = SERIAL.lock().await;
    let env = local_env().await;
    let (status, headers, body) = Login::new("alice", "not the password at all").send(&env.app).await;
    assert_eq!((status, body["detail"].as_str()), (StatusCode::BAD_REQUEST, Some("Invalid username or password.")));
    assert!(set_cookie(&headers, "sessionid").is_none());
    // Same answer for a case variant: usernames match exactly, as Django's did
    let (status, _, _) = Login::new("Alice", PASSWORD).send(&env.app).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    // Bob came over from Django with an unusable password
    let (status, _, _) = Login::new("bob", "").send(&env.app).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn inactive_users_cannot_log_in() {
    let _serial = SERIAL.lock().await;
    let env = local_env().await;
    let alice = id_of(&env.db, "alice").await;
    let off = admin::UserPatch { is_active: Some(false), ..Default::default() };
    admin::update_user(&env.db, &Actor::cli(), alice, off).await.unwrap();
    let (status, _, _) = Login::new("alice", PASSWORD).send(&env.app).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

/// Unknown users, users without a password and wrong passwords all run exactly one argon2 verification, so the
/// response time doesn't tell which usernames exist.
#[tokio::test]
async fn unknown_user_takes_the_same_path() {
    let _serial = SERIAL.lock().await;
    let env = local_env().await;
    async fn timed(app: &Router, username: &str, ip: &str) -> (Duration, u64) {
        let n = passwords::verifications();
        let start = Instant::now();
        let mut login = Login::new(username, "wrong password, long enough");
        login.ip = ip;
        let (status, _, _) = login.send(app).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        (start.elapsed(), passwords::verifications() - n)
    }
    let mut known = Vec::new();
    let mut unknown = Vec::new();
    for i in 0..3 {
        // Fresh addresses and accounts keep the rate limits out of it
        let ip = format!("198.51.100.{i}");
        let (t, n) = timed(&env.app, "alice", &ip).await;
        assert_eq!(n, 1);
        known.push(t);
        let (t, n) = timed(&env.app, &format!("nobody{i}"), &ip).await;
        assert_eq!(n, 1, "an unknown user still verifies once");
        unknown.push(t);
        let (_, n) = timed(&env.app, "bob", &ip).await;
        assert_eq!(n, 1, "a user without a password still verifies once");
    }
    known.sort();
    unknown.sort();
    // Loose: only catches a path that skips hashing, which is orders of magnitude faster
    assert!(unknown[1] * 3 > known[1], "unknown {unknown:?} vs known {known:?}");
}

#[tokio::test]
async fn account_locks_out_with_backoff() {
    let _serial = SERIAL.lock().await;
    let env = local_env().await;
    for i in 0..ACCOUNT_FREE {
        // Spread over addresses: the account's own count must lock it
        let ip = format!("192.0.2.{i}");
        let mut login = Login::new("alice", "wrong password, long enough");
        login.ip = &ip;
        assert_eq!(login.send(&env.app).await.0, StatusCode::BAD_REQUEST);
    }
    let n = passwords::verifications();
    let (status, headers, body) = Login::new("alice", PASSWORD).send(&env.app).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "even the right password waits: {body}");
    let wait: u64 = headers.get(header::RETRY_AFTER).unwrap().to_str().unwrap().parse().unwrap();
    assert!((1..=30).contains(&wait), "{wait}");
    assert_eq!(passwords::verifications(), n, "a locked attempt hashes nothing");
    // Case doesn't get around it
    assert_eq!(Login::new("ALICE", PASSWORD).send(&env.app).await.0, StatusCode::TOO_MANY_REQUESTS);
    // Other accounts are unaffected
    assert_eq!(Login::new("bob", "x").send(&env.app).await.0, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn address_locks_out_across_accounts() {
    let _serial = SERIAL.lock().await;
    let env = local_env().await;
    for i in 0..IP_FREE {
        let name = format!("spray{i}");
        assert_eq!(Login::new(&name, "guess").send(&env.app).await.0, StatusCode::BAD_REQUEST);
    }
    assert_eq!(Login::new("alice", PASSWORD).send(&env.app).await.0, StatusCode::TOO_MANY_REQUESTS);
    let mut elsewhere = Login::new("alice", PASSWORD);
    elsewhere.ip = "198.51.100.200";
    assert_eq!(elsewhere.send(&env.app).await.0, StatusCode::OK, "another address still gets in");
}

#[tokio::test]
async fn csrf_is_required() {
    let _serial = SERIAL.lock().await;
    let env = local_env().await;
    let mut no_header = Login::new("alice", PASSWORD);
    no_header.header = None;
    let mut no_cookie = Login::new("alice", PASSWORD);
    no_cookie.cookie = None;
    let mut mismatch = Login::new("alice", PASSWORD);
    mismatch.header = Some("another-token");
    let mut cross = Login::new("alice", PASSWORD);
    cross.origin = Some("https://evil.example");
    for (what, login) in [("header", no_header), ("cookie", no_cookie), ("mismatch", mismatch), ("origin", cross)] {
        let n = passwords::verifications();
        let (status, headers, body) = login.send(&env.app).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{what}: {body}");
        assert!(body["detail"].as_str().unwrap().starts_with("CSRF Failed"), "{what}");
        assert!(set_cookie(&headers, "sessionid").is_none(), "{what}");
        assert_eq!(passwords::verifications(), n, "{what}: refused before hashing");
    }
    let mut same = Login::new("alice", PASSWORD);
    same.origin = Some("http://tabby");
    assert_eq!(same.send(&env.app).await.0, StatusCode::OK);
}

#[tokio::test]
async fn off_unless_enabled() {
    let env = env().await;
    let (status, _, _) = Login::new("alice", PASSWORD).send(&env.app).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn sync_token_callers_are_refused() {
    let _serial = SERIAL.lock().await;
    let env = local_env().await;
    let req = Request::builder()
        .method("POST")
        .uri("/api/1/auth/local/login")
        .header(header::HOST, "tabby")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::AUTHORIZATION, format!("Bearer {BOB}"))
        .header(header::COOKIE, format!("XSRF-TOKEN={CSRF}"))
        .header("X-XSRF-TOKEN", CSRF)
        .body(Body::from(json!({"username": "alice", "password": PASSWORD}).to_string()))
        .unwrap();
    let res = env.app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn admin_changes_write_audit_rows() {
    let env = env_with(&[("LOCAL_LOGIN", "1")]).await;
    let cli = Actor::cli();
    let carol = admin::create_local_user(&env.db, &cli, "carol", "carol@example.test").await.unwrap();
    let stored = user::Entity::find_by_id(carol.id).one(&env.db).await.unwrap().unwrap();
    assert!(!passwords::is_usable(&stored.password), "created without a password");
    assert!(admin::create_local_user(&env.db, &cli, "carol", "").await.is_err(), "usernames are unique");
    assert!(admin::create_local_user(&env.db, &cli, "has space", "").await.is_err());

    // Too short: refused, and nothing is recorded
    assert!(admin::set_password(&env.db, &cli, carol.id, "short").await.is_err());
    assert_eq!(audit_actions(&env.db).await, vec!["user.create"]);

    let mut data = serde_json::Map::new();
    data.insert("_auth_user_id".into(), json!(carol.id.to_string()));
    tabby_server::session::store_new(&env.db, &data).await.unwrap();
    admin::set_password(&env.db, &cli, carol.id, PASSWORD).await.unwrap();
    let sessions = session::Entity::find().filter(session::Column::UserId.eq(carol.id)).all(&env.db).await.unwrap();
    assert!(sessions.is_empty(), "setting a password ends the user's sessions");
    let stored = user::Entity::find_by_id(carol.id).one(&env.db).await.unwrap().unwrap();
    assert!(stored.password.starts_with("$argon2id$"));
    assert!(!stored.password.contains(PASSWORD));
    assert_eq!(Login::new("carol", PASSWORD).send(&env.app).await.0, StatusCode::OK);

    // Her password is her only login until a provider is linked
    assert!(admin::clear_password(&env.db, &cli, carol.id).await.is_err());
    let now = util::now();
    let link = social_auth::ActiveModel {
        provider: Set("github".into()),
        uid: Set("carol-1".into()),
        extra_data: Set("{}".into()),
        user_id: Set(carol.id),
        created: Set(now),
        modified: Set(now),
        ..Default::default()
    };
    link.insert(&env.db).await.unwrap();
    admin::clear_password(&env.db, &cli, carol.id).await.unwrap();
    assert_eq!(Login::new("carol", PASSWORD).send(&env.app).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(audit_actions(&env.db).await, vec!["user.create", "user.set_password", "user.clear_password"]);

    let page = audit::list(&env.db, &Default::default(), admin::PageRequest::default()).await.unwrap();
    for e in &page.items {
        assert!(!e.detail.to_string().contains(PASSWORD), "{}", e.detail);
    }
    assert_eq!(page.items[1].detail["replaced"], false);

    // Plain staff may not set passwords: one would let them become anyone
    let alice = id_of(&env.db, "alice").await;
    let staff = admin::UserPatch { is_staff: Some(true), ..Default::default() };
    admin::update_user(&env.db, &cli, alice, staff).await.unwrap();
    let alice = user::Entity::find_by_id(alice).one(&env.db).await.unwrap().unwrap();
    let web = Actor::web(&alice).unwrap();
    assert!(admin::set_password(&env.db, &web, carol.id, PASSWORD).await.is_err());
    assert!(admin::create_local_user(&env.db, &web, "dave", "").await.is_err());
    assert_eq!(audit_actions(&env.db).await.len(), 4, "the refusals recorded nothing (only alice's staff flag)");
}
