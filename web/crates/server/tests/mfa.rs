//! Two-step login (plan §3.4b): every login path stops at the code, codes work once, wrong ones lock, and the
//! admin reset, deletes and email codes over SMTP.
use std::collections::BTreeMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::body::Body;
use axum::extract::ConnectInfo;
use http::{Request, StatusCode, header};
use sea_orm::{ColumnTrait, DatabaseConnection, EntityTrait, PaginatorTrait, QueryFilter};
use serde_json::{Value, json};
use tabby_core::audit::{self, Actor};
use tabby_core::config::Settings;
use tabby_core::entities::user;
use tabby_core::{admin, mfa};
use tabby_server::build_router;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tower::ServiceExt;

mod common;

const PASSWORD: &str = "correct horse battery staple";
const PROXY: &str = "10.0.0.2:41000";
const BROWSER: &str = "198.51.100.7:41000";

struct Env {
    app: Router,
    db: DatabaseConnection,
    settings: Arc<Settings>,
}

async fn env_with(extra: &[(&str, &str)]) -> Env {
    let mut vars =
        vec![("LOCAL_LOGIN", "1"), ("TRUSTED_PROXIES", "10.0.0.0/24"), ("FORWARD_AUTH_HEADER", "Remote-User")];
    vars.extend_from_slice(extra);
    let state = common::seeded(&vars).await;
    let alice = alice(&state.db).await;
    admin::set_password(&state.db, &Actor::cli(), alice.id, PASSWORD).await.unwrap();
    Env { db: state.db.clone(), settings: state.settings.clone(), app: build_router(state) }
}

async fn env() -> Env {
    env_with(&[]).await
}

async fn alice(db: &DatabaseConnection) -> user::Model {
    user::Entity::find().filter(user::Column::Username.eq("alice")).one(db).await.unwrap().unwrap()
}

/// An authenticator on alice's account; returns its secret.
async fn enrol(env: &Env) -> String {
    let u = alice(&env.db).await;
    let setup = mfa::begin_totp(&env.db, &env.settings, &u).await.unwrap();
    assert!(setup.qr_svg.starts_with("<?xml") || setup.qr_svg.starts_with("<svg"));
    let codes = mfa::confirm_totp(&env.db, &env.settings, &u, &code(&setup.secret, 0)).await.unwrap();
    assert_eq!(codes.map(|c| c.len()), Some(mfa::RECOVERY_COUNT), "the first step brings recovery codes");
    setup.secret
}

/// The code `ahead` seconds from now: the one enrolment used is spent.
fn code(secret: &str, ahead: u64) -> String {
    let bytes = totp_rs::Secret::try_from_base32(secret).unwrap();
    let t = totp_rs::Builder::new().with_secret(bytes.as_ref()).build().unwrap();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs();
    t.generate(now + ahead).to_string()
}

/// A browser: its cookies, its CSRF header, and the address it calls from.
struct Browser<'a> {
    env: &'a Env,
    jar: BTreeMap<String, String>,
    peer: &'a str,
    proxy_user: Option<&'a str>,
}

impl<'a> Browser<'a> {
    fn new(env: &'a Env) -> Self {
        let jar = [("XSRF-TOKEN".to_owned(), "csrf-for-tests".to_owned())].into_iter().collect();
        Browser { env, jar, peer: BROWSER, proxy_user: None }
    }

    fn behind_proxy(env: &'a Env, user: &'a str) -> Self {
        Browser { peer: PROXY, proxy_user: Some(user), ..Browser::new(env) }
    }

    async fn send(&mut self, method: &str, path: &str, body: Option<Value>) -> (StatusCode, Value) {
        let mut req = Request::builder().method(method).uri(path).header(header::HOST, "tabby");
        if let Some(u) = self.proxy_user {
            req = req.header("remote-user", u);
        }
        let cookies: Vec<String> = self.jar.iter().map(|(k, v)| format!("{k}={v}")).collect();
        req = req.header(header::COOKIE, cookies.join("; "));
        req = req.header("X-XSRF-TOKEN", self.jar.get("XSRF-TOKEN").cloned().unwrap_or_default());
        let body = match body {
            Some(v) => {
                req = req.header(header::CONTENT_TYPE, "application/json");
                Body::from(v.to_string())
            }
            None => Body::empty(),
        };
        let mut req = req.body(body).unwrap();
        req.extensions_mut().insert(ConnectInfo(self.peer.parse::<SocketAddr>().unwrap()));
        let res = self.env.app.clone().oneshot(req).await.unwrap();
        for v in res.headers().get_all(header::SET_COOKIE) {
            let v = v.to_str().unwrap();
            let (pair, attrs) = v.split_once(';').unwrap_or((v, ""));
            let (name, value) = pair.split_once('=').unwrap();
            if attrs.contains("Max-Age=0") {
                self.jar.remove(name);
            } else {
                self.jar.insert(name.to_owned(), value.trim_matches('"').to_owned());
            }
        }
        let status = res.status();
        let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    async fn post(&mut self, path: &str, body: Value) -> (StatusCode, Value) {
        self.send("POST", path, Some(body)).await
    }

    async fn password_login(&mut self) -> StatusCode {
        self.post("/api/1/auth/local/login", json!({ "username": "alice", "password": PASSWORD })).await.0
    }

    async fn verify(&mut self, method: &str, code: &str) -> (StatusCode, Value) {
        self.post("/api/1/auth/mfa/verify", json!({ "method": method, "code": code })).await
    }

    /// Who `/api/1/user` says this is, if anyone.
    async fn me(&mut self) -> Option<String> {
        let (status, body) = self.send("GET", "/api/1/user", None).await;
        (status == StatusCode::OK).then(|| body["username"].as_str().unwrap().to_owned())
    }
}

#[tokio::test]
async fn without_two_step_login_nothing_changes() {
    let env = env().await;
    let mut b = Browser::new(&env);
    assert_eq!(b.password_login().await, StatusCode::OK);
    assert_eq!(b.me().await.as_deref(), Some("alice"));
}

#[tokio::test]
async fn password_login_waits_for_the_code() {
    let env = env().await;
    let secret = enrol(&env).await;
    let mut b = Browser::new(&env);
    let csrf_before = b.jar["XSRF-TOKEN"].clone();
    assert_eq!(b.password_login().await, StatusCode::ACCEPTED);
    assert_ne!(b.jar["XSRF-TOKEN"], csrf_before, "CSRF rotates at the first step");
    let pending_key = b.jar["sessionid"].clone();
    assert_eq!(b.me().await, None, "nobody is logged in yet");

    let (status, body) = b.verify("totp", "000000").await;
    assert_eq!((status, body["detail"].as_str()), (StatusCode::BAD_REQUEST, Some("That code doesn't match.")));
    let good = code(&secret, 30);
    let (status, body) = b.verify("totp", &good).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["next"], "/");
    assert_ne!(b.jar["sessionid"], pending_key, "the key changes again on the full login");
    assert_eq!(b.me().await.as_deref(), Some("alice"));
    assert!(alice(&env.db).await.last_login.is_some());

    // The same code never works twice, even in a fresh login
    let mut other = Browser::new(&env);
    assert_eq!(other.password_login().await, StatusCode::ACCEPTED);
    assert_eq!(other.verify("totp", &good).await.0, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn recovery_codes_work_once() {
    let env = env().await;
    let u = alice(&env.db).await;
    enrol(&env).await;
    let codes = mfa::regenerate_recovery(&env.db, u.id).await.unwrap();
    assert_eq!(mfa::status(&env.db, u.id).await.unwrap().recovery_left, mfa::RECOVERY_COUNT as u64);

    let mut b = Browser::new(&env);
    assert_eq!(b.password_login().await, StatusCode::ACCEPTED);
    // Typed loosely: upper case, no dash
    let typed = codes[0].to_uppercase().replace('-', "");
    assert_eq!(b.verify("recovery", &typed).await.0, StatusCode::OK);
    assert_eq!(b.me().await.as_deref(), Some("alice"));

    let mut again = Browser::new(&env);
    assert_eq!(again.password_login().await, StatusCode::ACCEPTED);
    assert_eq!(again.verify("recovery", &codes[0]).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(mfa::status(&env.db, u.id).await.unwrap().recovery_left, mfa::RECOVERY_COUNT as u64 - 1);
}

#[tokio::test]
async fn verify_needs_a_pending_login_and_csrf() {
    let env = env().await;
    let secret = enrol(&env).await;
    let mut b = Browser::new(&env);
    assert_eq!(b.verify("totp", &code(&secret, 30)).await.0, StatusCode::GONE);

    assert_eq!(b.password_login().await, StatusCode::ACCEPTED);
    let mut forged = Browser::new(&env);
    forged.jar = b.jar.clone();
    forged.jar.insert("XSRF-TOKEN".into(), String::new());
    assert_eq!(forged.verify("totp", &code(&secret, 30)).await.0, StatusCode::FORBIDDEN);

    // Cancelling drops the pending login
    assert_eq!(b.post("/api/1/auth/mfa/cancel", json!({})).await.0, StatusCode::NO_CONTENT);
    assert_eq!(b.verify("totp", &code(&secret, 30)).await.0, StatusCode::GONE);
    assert_eq!(b.me().await, None);
}

#[tokio::test]
async fn wrong_codes_lock_the_account() {
    let env = env().await;
    let secret = enrol(&env).await;
    let mut b = Browser::new(&env);
    assert_eq!(b.password_login().await, StatusCode::ACCEPTED);
    for _ in 0..5 {
        assert_eq!(b.verify("totp", "000000").await.0, StatusCode::BAD_REQUEST);
    }
    assert_eq!(b.verify("totp", &code(&secret, 30)).await.0, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(b.me().await, None);
    // The database count holds across processes and paths, such as Settings' re-checks
    let u = alice(&env.db).await;
    let err = mfa::verify(&env.db, &env.settings, &u, mfa::Method::Totp, &code(&secret, 30)).await.unwrap_err();
    assert!(matches!(err, tabby_core::CoreError::Conflict("mfa_locked")), "{err:?}");
}

#[tokio::test]
async fn sync_tokens_skip_the_second_step() {
    let env = env().await;
    enrol(&env).await;
    let req = Request::builder()
        .uri("/api/1/user")
        .header(header::HOST, "tabby")
        .header(header::AUTHORIZATION, format!("Bearer {}", common::ALICE))
        .body(Body::empty())
        .unwrap();
    assert_eq!(env.app.clone().oneshot(req).await.unwrap().status(), StatusCode::OK);
}

#[tokio::test]
async fn forward_auth_waits_for_the_code() {
    let env = env().await;
    // The proxy's first request makes the account; then it turns two-step login on
    let mut first = Browser::behind_proxy(&env, "carol");
    assert_eq!(first.me().await.as_deref(), Some("carol"));
    let made = user::Entity::find().count(&env.db).await.unwrap();
    let proxied = user::Entity::find().filter(user::Column::Username.eq("carol")).one(&env.db).await.unwrap().unwrap();
    let setup = mfa::begin_totp(&env.db, &env.settings, &proxied).await.unwrap();
    mfa::confirm_totp(&env.db, &env.settings, &proxied, &code(&setup.secret, 0)).await.unwrap();

    let mut b = Browser::behind_proxy(&env, "carol");
    assert_eq!(b.me().await, None, "pending: nobody is logged in");
    let key = b.jar["sessionid"].clone();
    assert_eq!(b.me().await, None);
    assert_eq!(b.jar["sessionid"], key, "a pending login isn't restarted on every request");
    assert_eq!(user::Entity::find().count(&env.db).await.unwrap(), made, "nor is another user made");
    assert_eq!(b.verify("totp", &code(&setup.secret, 30)).await.0, StatusCode::OK);
    assert_eq!(b.me().await.as_deref(), Some(proxied.username.as_str()));
}

#[tokio::test]
async fn admin_reset_turns_it_off_and_ends_sessions() {
    let env = env().await;
    let secret = enrol(&env).await;
    let mut b = Browser::new(&env);
    assert_eq!(b.password_login().await, StatusCode::ACCEPTED);
    assert_eq!(b.verify("totp", &code(&secret, 30)).await.0, StatusCode::OK);
    assert_eq!(b.me().await.as_deref(), Some("alice"));

    let u = alice(&env.db).await;
    admin::reset_mfa(&env.db, &Actor::cli(), u.id).await.unwrap();
    assert_eq!(mfa::status(&env.db, u.id).await.unwrap(), mfa::Status::default());
    assert_eq!(b.me().await, None, "sessions end");
    let page = audit::list(&env.db, &Default::default(), admin::PageRequest::default()).await.unwrap();
    let entry = page.items.iter().find(|e| e.action == "user.reset_mfa").expect("an audit row");
    assert_eq!(entry.target_id.as_deref(), Some(u.id.to_string().as_str()));
    assert!(!entry.detail.to_string().contains(&secret));

    assert!(admin::reset_mfa(&env.db, &Actor::cli(), u.id).await.is_err(), "nothing left to reset");
    let mut b = Browser::new(&env);
    assert_eq!(b.password_login().await, StatusCode::OK);
}

#[tokio::test]
async fn deleting_a_user_removes_their_two_step_rows() {
    let env = env().await;
    enrol(&env).await;
    let u = alice(&env.db).await;
    admin::delete_user(&env.db, &Actor::cli(), u.id).await.unwrap();
    assert_eq!(mfa::entity::settings::Entity::find().count(&env.db).await.unwrap(), 0);
    assert_eq!(mfa::entity::recovery::Entity::find().count(&env.db).await.unwrap(), 0);
}

#[tokio::test]
async fn a_changed_secret_key_falls_back_to_recovery_codes() {
    let env = env().await;
    let secret = enrol(&env).await;
    let u = alice(&env.db).await;
    let codes = mfa::regenerate_recovery(&env.db, u.id).await.unwrap();
    let mut moved = (*env.settings).clone();
    moved.secret_key = "another key".into();
    let err = mfa::verify(&env.db, &moved, &u, mfa::Method::Totp, &code(&secret, 30)).await.unwrap_err();
    assert!(matches!(err, tabby_core::CoreError::Unavailable(_)), "{err:?}");
    assert!(mfa::verify(&env.db, &moved, &u, mfa::Method::Recovery, &codes[0]).await.unwrap());
}

/// Just enough SMTP for lettre: accepts everything and keeps each message.
async fn fake_smtp() -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("smtp://{}", listener.local_addr().unwrap());
    let mails = Arc::new(Mutex::new(Vec::new()));
    let kept = mails.clone();
    tokio::spawn(async move {
        loop {
            let Ok((sock, _)) = listener.accept().await else { return };
            let kept = kept.clone();
            tokio::spawn(async move {
                let (read, mut write) = sock.into_split();
                let mut lines = BufReader::new(read).lines();
                write.write_all(b"220 fake\r\n").await.unwrap();
                let mut data: Option<String> = None;
                while let Ok(Some(line)) = lines.next_line().await {
                    if let Some(body) = &mut data {
                        if line == "." {
                            kept.lock().unwrap().push(data.take().unwrap());
                            write.write_all(b"250 queued\r\n").await.unwrap();
                        } else {
                            body.push_str(&line);
                            body.push('\n');
                        }
                        continue;
                    }
                    let verb = line.split_whitespace().next().unwrap_or_default().to_ascii_uppercase();
                    let reply: &[u8] = match verb.as_str() {
                        "EHLO" | "HELO" => b"250 fake\r\n",
                        "DATA" => {
                            data = Some(String::new());
                            b"354 go on\r\n"
                        }
                        "QUIT" => {
                            write.write_all(b"221 bye\r\n").await.unwrap();
                            return;
                        }
                        _ => b"250 ok\r\n",
                    };
                    write.write_all(reply).await.unwrap();
                }
            });
        }
    });
    (url, mails)
}

fn mailed_code(mail: &str) -> String {
    let re = regex::Regex::new(r"code is (\d{6})").unwrap();
    re.captures(mail).expect("a code in the mail")[1].to_owned()
}

#[tokio::test]
async fn email_codes_over_smtp() {
    let (url, mails) = fake_smtp().await;
    let env = env_with(&[("SMTP_URL", &url), ("SMTP_FROM", "Tabby <tabby@example.test>")]).await;
    let u = alice(&env.db).await;

    mfa::begin_email(&env.db, &env.settings, &u).await.unwrap();
    let enrol_mail = mails.lock().unwrap().last().cloned().unwrap();
    assert!(enrol_mail.contains("alice@example.test"));
    let wrong = mfa::confirm_email(&env.db, &env.settings, &u, "000000").await;
    assert!(wrong.is_err());
    let codes = mfa::confirm_email(&env.db, &env.settings, &u, &mailed_code(&enrol_mail)).await.unwrap();
    assert!(codes.is_some());
    assert!(mfa::status(&env.db, u.id).await.unwrap().email);

    let mut b = Browser::new(&env);
    assert_eq!(b.password_login().await, StatusCode::ACCEPTED);
    assert_eq!(b.post("/api/1/auth/mfa/email", json!({})).await.0, StatusCode::OK);
    // Once a minute at most
    assert_eq!(b.post("/api/1/auth/mfa/email", json!({})).await.0, StatusCode::CONFLICT);
    let login_mail = mails.lock().unwrap().last().cloned().unwrap();
    let sent = mailed_code(&login_mail);
    assert_eq!(b.verify("email", &sent).await.0, StatusCode::OK);
    assert_eq!(b.me().await.as_deref(), Some("alice"));

    // The enrolment code never passes for a login, and a login code works once
    let mut again = Browser::new(&env);
    assert_eq!(again.password_login().await, StatusCode::ACCEPTED);
    assert_eq!(again.verify("email", &sent).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(again.verify("email", &mailed_code(&enrol_mail)).await.0, StatusCode::BAD_REQUEST);
}
