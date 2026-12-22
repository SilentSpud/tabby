//! Forward-auth login: a `TRUSTED_PROXIES` peer's `FORWARD_AUTH_HEADER` logs the browser in; nobody else's does.
use std::collections::BTreeMap;
use std::net::SocketAddr;

use axum::Router;
use axum::body::Body;
use axum::extract::ConnectInfo;
use http::{Request, Response, StatusCode, header};
use sea_orm::{ActiveModelTrait, ActiveValue::Set, ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter};
use serde_json::{Value, json};
use tabby_core::entities::{social_auth, user};
use tabby_server::build_router;
use tower::ServiceExt;

mod common;

const PROXY: &str = "10.0.0.2:41000";
const STRANGER: &str = "198.51.100.7:41000";

type Jar = BTreeMap<String, String>;

struct Env {
    app: Router,
    db: DatabaseConnection,
}

async fn env() -> Env {
    let state = common::seeded(&[("TRUSTED_PROXIES", "10.0.0.0/24"), ("FORWARD_AUTH_HEADER", "Remote-User")]).await;
    Env { db: state.db.clone(), app: build_router(state) }
}

struct Call<'a> {
    method: &'a str,
    path: &'a str,
    peer: &'a str,
    user: Option<&'a str>,
    headers: Vec<(&'a str, String)>,
    body: Option<Value>,
}

fn get<'a>(path: &'a str, peer: &'a str, user: Option<&'a str>) -> Call<'a> {
    Call { method: "GET", path, peer, user, headers: vec![], body: None }
}

impl Env {
    async fn send(&self, call: Call<'_>, jar: &mut Jar) -> (Response<Body>, Value) {
        let mut req = Request::builder().method(call.method).uri(call.path).header(header::HOST, "tabby");
        if let Some(u) = call.user {
            req = req.header("remote-user", u);
        }
        for (k, v) in &call.headers {
            req = req.header(*k, v);
        }
        if !jar.is_empty() {
            let cookies: Vec<String> = jar.iter().map(|(k, v)| format!("{k}={v}")).collect();
            req = req.header(header::COOKIE, cookies.join("; "));
        }
        let body = match call.body {
            Some(v) => {
                req = req.header(header::CONTENT_TYPE, "application/json");
                Body::from(v.to_string())
            }
            None => Body::empty(),
        };
        let mut req = req.body(body).unwrap();
        req.extensions_mut().insert(ConnectInfo(call.peer.parse::<SocketAddr>().unwrap()));
        let res = self.app.clone().oneshot(req).await.unwrap();
        for v in res.headers().get_all(header::SET_COOKIE) {
            let v = v.to_str().unwrap();
            let (pair, attrs) = v.split_once(';').unwrap_or((v, ""));
            let (name, value) = pair.split_once('=').unwrap();
            if attrs.contains("Max-Age=0") {
                jar.remove(name);
            } else {
                jar.insert(name.to_owned(), value.trim_matches('"').to_owned());
            }
        }
        let (parts, body) = res.into_parts();
        let bytes = axum::body::to_bytes(body, usize::MAX).await.unwrap();
        let json = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        (Response::from_parts(parts, Body::empty()), json)
    }

    async fn rows(&self) -> Vec<social_auth::Model> {
        social_auth::Entity::find()
            .filter(social_auth::Column::Provider.eq("forward-auth"))
            .all(&self.db)
            .await
            .unwrap()
    }

    async fn users(&self) -> usize {
        user::Entity::find().all(&self.db).await.unwrap().len()
    }
}

#[tokio::test]
async fn trusted_proxy_logs_a_new_user_in_and_back_again() {
    let e = env().await;
    let before = e.users().await;
    let mut jar = Jar::new();
    let (res, body) = e.send(get("/api/1/user", PROXY, Some("carol")), &mut jar).await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(body["username"], "carol");
    assert!(jar.contains_key("sessionid") && jar.contains_key("XSRF-TOKEN"));
    let xsrf = jar["XSRF-TOKEN"].clone();
    assert_eq!(e.users().await, before + 1);
    let rows = e.rows().await;
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].uid, "carol");
    let carol = user::Entity::find_by_id(rows[0].user_id).one(&e.db).await.unwrap().unwrap();
    assert_eq!(carol.email, "", "nothing the proxy didn't vouch for");

    // Same proxy user on the same session: no new login, no new token
    let (res, body) = e.send(get("/api/1/user", PROXY, Some("carol")), &mut jar).await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(body["id"], carol.id);
    assert_eq!(jar["XSRF-TOKEN"], xsrf);

    // A returning user in a fresh browser maps to the same account
    let mut other = Jar::new();
    let (_, body) = e.send(get("/api/1/user", PROXY, Some("carol")), &mut other).await;
    assert_eq!(body["id"], carol.id);
    assert_eq!(e.users().await, before + 1);
    assert_eq!(e.rows().await.len(), 1);
}

#[tokio::test]
async fn header_from_an_untrusted_peer_is_ignored() {
    let e = env().await;
    let before = e.users().await;
    let mut jar = Jar::new();
    let (res, _) = e.send(get("/api/1/user", STRANGER, Some("carol")), &mut jar).await;
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    assert!(!jar.contains_key("sessionid"));
    assert_eq!(e.users().await, before);
    assert!(e.rows().await.is_empty());
    // Logged in through the proxy, a direct request can't switch the session to someone else
    e.send(get("/api/1/user", PROXY, Some("carol")), &mut jar).await;
    let (_, body) = e.send(get("/api/1/user", STRANGER, Some("alice")), &mut jar).await;
    assert_eq!(body["username"], "carol");
}

#[tokio::test]
async fn off_without_the_settings() {
    let state = common::seeded(&[]).await;
    let e = Env { db: state.db.clone(), app: build_router(state) };
    let (res, _) = e.send(get("/api/1/user", PROXY, Some("carol")), &mut Jar::new()).await;
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    // TRUSTED_PROXIES alone logs nobody in
    let state = common::seeded(&[("TRUSTED_PROXIES", "10.0.0.0/24")]).await;
    let e = Env { db: state.db.clone(), app: build_router(state) };
    let (res, _) = e.send(get("/api/1/user", PROXY, Some("carol")), &mut Jar::new()).await;
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn never_links_by_email() {
    let e = env().await;
    let alice = user::Entity::find().filter(user::Column::Username.eq("alice")).one(&e.db).await.unwrap().unwrap();
    // Neither the address nor the username of an existing account takes it over
    for name in ["alice@example.test", "alice"] {
        let (res, body) = e.send(get("/api/1/user", PROXY, Some(name)), &mut Jar::new()).await;
        assert_eq!(res.status(), StatusCode::OK);
        assert_ne!(body["id"], alice.id, "{name}");
    }
    assert!(e.rows().await.iter().all(|r| r.user_id != alice.id));
}

#[tokio::test]
async fn header_names_who_is_here_not_who_was() {
    let e = env().await;
    let mut jar = Jar::new();
    let (_, carol) = e.send(get("/api/1/user", PROXY, Some("carol")), &mut jar).await;
    let (_, dave) = e.send(get("/api/1/user", PROXY, Some("dave")), &mut jar).await;
    assert_ne!(carol["id"], dave["id"]);
    assert_eq!(dave["username"], "dave");
    // Not linked to the session it found: dave got his own row and account
    let rows = e.rows().await;
    assert_eq!(rows.len(), 2);
    assert_ne!(rows[0].user_id, rows[1].user_id);
    // A trusted request without the header keeps the session (paths the proxy lets through)
    let (_, body) = e.send(get("/api/1/user", PROXY, None), &mut jar).await;
    assert_eq!(body["username"], "dave");
}

#[tokio::test]
async fn disabled_account_is_refused_and_logged_out() {
    let e = env().await;
    let mut jar = Jar::new();
    let (_, body) = e.send(get("/api/1/user", PROXY, Some("carol")), &mut jar).await;
    let carol = user::Entity::find_by_id(body["id"].as_i64().unwrap()).one(&e.db).await.unwrap().unwrap();
    let mut active: user::ActiveModel = carol.into();
    active.is_active = Set(false);
    active.update(&e.db).await.unwrap();
    let (res, _) = e.send(get("/api/1/user", PROXY, Some("carol")), &mut jar).await;
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn csrf_still_enforced() {
    let e = env().await;
    let mut jar = Jar::new();
    e.send(get("/api/1/user", PROXY, Some("carol")), &mut jar).await;
    let put = |csrf: Option<String>| Call {
        method: "PUT",
        path: "/api/1/user",
        peer: PROXY,
        user: Some("carol"),
        headers: csrf.map(|t| vec![("x-xsrf-token", t)]).unwrap_or_default(),
        body: Some(json!({ "custom_connection_gateway": "wss://gw.test" })),
    };
    let (res, body) = e.send(put(None), &mut jar).await;
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    assert!(body["detail"].as_str().unwrap().starts_with("CSRF Failed"), "{body}");
    let (res, _) = e.send(put(Some("wrong".into())), &mut jar).await;
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    let token = jar["XSRF-TOKEN"].clone();
    let (res, body) = e.send(put(Some(token)), &mut jar).await;
    assert_eq!(res.status(), StatusCode::OK, "{body}");
    assert_eq!(body["custom_connection_gateway"], "wss://gw.test");
}

#[tokio::test]
async fn sync_token_works_alone_and_wins() {
    let e = env().await;
    // The proxy lets the desktop app's sync requests through without its login: no header, token only
    let mut call = get("/api/1/configs", PROXY, None);
    call.headers.push(("authorization", format!("Bearer {}", common::ALICE)));
    let (res, body) = e.send(call, &mut Jar::new()).await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(body.as_array().unwrap().len(), 2);
    // Both at once: the token decides, and no session is made for the header's user
    let mut call = get("/api/1/user", PROXY, Some("carol"));
    call.headers.push(("authorization", format!("Bearer {}", common::ALICE)));
    let mut jar = Jar::new();
    let (res, body) = e.send(call, &mut jar).await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(body["username"], "alice");
    assert!(jar.is_empty());
    assert!(e.rows().await.is_empty());
}

#[tokio::test]
async fn unusable_headers_are_ignored() {
    let e = env().await;
    let long = "x".repeat(256);
    for value in ["", "   ", long.as_str()] {
        let (res, _) = e.send(get("/api/1/user", PROXY, Some(value)), &mut Jar::new()).await;
        assert_eq!(res.status(), StatusCode::FORBIDDEN, "{value:?}");
    }
    // A client copy the proxy appended to rather than replaced
    let mut call = get("/api/1/user", PROXY, Some("carol"));
    call.headers.push(("remote-user", "alice".into()));
    let (res, _) = e.send(call, &mut Jar::new()).await;
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    assert!(e.rows().await.is_empty());
}

#[tokio::test]
async fn social_routes_cannot_reach_forward_auth() {
    let e = env().await;
    for path in ["/api/1/auth/social/login/forward-auth/", "/api/1/auth/social/complete/forward-auth/"] {
        let (res, _) = e.send(get(path, PROXY, None), &mut Jar::new()).await;
        assert_eq!(res.status(), StatusCode::NOT_FOUND, "{path}");
    }
    let (_, body) = e.send(get("/api/1/auth/providers", PROXY, None), &mut Jar::new()).await;
    assert_eq!(body, json!([]));
}

/// MariaDB's default collation took these for one name, and so for one account
#[tokio::test]
async fn names_differing_by_case_are_different_people() {
    let e = env().await;
    let (_, lower) = e.send(get("/api/1/user", PROXY, Some("jose")), &mut Jar::new()).await;
    let (_, upper) = e.send(get("/api/1/user", PROXY, Some("Jose")), &mut Jar::new()).await;
    assert_eq!((&lower["username"], &upper["username"]), (&"jose".into(), &"Jose".into()));
    assert_ne!(lower["id"], upper["id"]);
}
