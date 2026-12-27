//! The UI as the server mounts it: the pages' status and headers (in place of the Angular `index-*` replay cases),
//! session-only access, the `/_sf/` origin guard, B15 and an audited admin toggle.
mod common;

use axum::Router;
use axum::body::Body;
use bytes::Bytes;
use common::*;
use http::{HeaderMap, Request, StatusCode, header};
use sea_orm::{ActiveModelTrait, ActiveValue::Set, DatabaseConnection, EntityTrait, IntoActiveModel};
use serde_json::{Map, Value, json};
use tabby_core::entities::{social_auth, user};
use tabby_core::util;
use tower::ServiceExt;

async fn session_for(db: &DatabaseConnection, user_id: i64) -> String {
    let data: Map<String, Value> = [("_auth_user_id".to_owned(), json!(user_id.to_string()))].into_iter().collect();
    tabby_server::session::store_new(db, &data).await.unwrap()
}

async fn make_staff(db: &DatabaseConnection, name: &str, superuser: bool) -> user::Model {
    let u = user::Entity::find().all(db).await.unwrap().into_iter().find(|u| u.username == name).unwrap();
    let mut am = u.into_active_model();
    am.is_staff = Set(true);
    am.is_superuser = Set(superuser);
    am.update(db).await.unwrap()
}

async fn link(db: &DatabaseConnection, user_id: i64, provider: &str, uid: &str) -> i32 {
    let now = util::now();
    social_auth::ActiveModel {
        provider: Set(provider.into()),
        uid: Set(uid.into()),
        extra_data: Set(json!({"login": uid, "access_token": "gho_secret"}).to_string()),
        user_id: Set(user_id),
        created: Set(now),
        modified: Set(now),
        ..Default::default()
    }
    .insert(db)
    .await
    .unwrap()
    .id
}

enum Who<'a> {
    Anonymous,
    Session(&'a str),
    Token(&'a str),
}

async fn send(app: &Router, req: http::request::Builder, who: &Who<'_>, body: Body) -> (StatusCode, HeaderMap, Bytes) {
    let req = match who {
        Who::Anonymous => req,
        Who::Session(key) => req.header(header::COOKIE, format!("sessionid={key}")),
        Who::Token(t) => req.header(header::AUTHORIZATION, format!("Bearer {t}")),
    };
    let res = app.clone().oneshot(req.body(body).unwrap()).await.unwrap();
    let (status, headers) = (res.status(), res.headers().clone());
    (status, headers, axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap())
}

async fn page(app: &Router, path: &str, who: &Who<'_>) -> (StatusCode, HeaderMap, String) {
    let req = Request::builder().uri(path).header(header::HOST, "tabby").header(header::ACCEPT, "text/html");
    let (s, h, b) = send(app, req, who, Body::empty()).await;
    (s, h, String::from_utf8_lossy(&b).into_owned())
}

/// A `/_sf/` call as the page makes it: a JSON POST from our own origin.
async fn call_as(app: &Router, path: &str, args: &Value, who: &Who<'_>, site: &str) -> (StatusCode, String) {
    let req = Request::builder()
        .method("POST")
        .uri(path)
        .header(header::HOST, "tabby")
        .header("sec-fetch-site", site)
        .header(header::CONTENT_TYPE, "application/json");
    let (s, _, b) = send(app, req, who, Body::from(args.to_string())).await;
    (s, String::from_utf8_lossy(&b).into_owned())
}

#[tokio::test]
async fn pages_render_with_django_headers() {
    let e = env().await;
    for path in ["/", "/login"] {
        let (status, h, body) = page(&e.app, path, &Who::Anonymous).await;
        assert_eq!(status, StatusCode::OK, "{path}");
        assert!(h[header::CONTENT_TYPE].to_str().unwrap().starts_with("text/html"), "{path}");
        assert_eq!(h[header::X_FRAME_OPTIONS], "DENY", "{path}");
        assert_eq!(h[header::X_CONTENT_TYPE_OPTIONS], "nosniff", "{path}");
        assert!(body.contains("/pages/page.js"), "{path}: the page script");
        assert!(!h.contains_key(header::SET_COOKIE), "{path}: anonymous pages set no cookie");
    }
    let (status, h, _) = page(&e.app, "/app", &Who::Anonymous).await;
    assert_eq!((status, h.get(header::LOCATION).map(|v| v.to_str().unwrap())), (StatusCode::FOUND, Some("/")));
    // Angular-only pages are gone; unknown paths keep Django's 404 page
    for path in ["/about", "/about/features", "/static/main.js", "/nope"] {
        let (status, _, body) = page(&e.app, path, &Who::Anonymous).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{path}");
        assert!(body.contains("<h1>Not Found</h1>"), "{path}");
    }
    // The API still wins over the UI's fallback
    let (status, _, _) = page(&e.app, "/api/1/versions", &Who::Anonymous).await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn logged_in_page_leaves_the_xsrf_cookie_for_logout() {
    let e = env().await;
    let alice = user::Entity::find().all(&e.db).await.unwrap().into_iter().find(|u| u.username == "alice").unwrap();
    let key = session_for(&e.db, alice.id).await;
    let (status, h, _) = page(&e.app, "/", &Who::Session(&key)).await;
    assert_eq!(status, StatusCode::OK);
    let cookies: Vec<_> = h.get_all(header::SET_COOKIE).iter().map(|v| v.to_str().unwrap().to_owned()).collect();
    assert!(cookies.iter().any(|c| c.starts_with("XSRF-TOKEN=")), "{cookies:?}");

    let (status, body) = call_as(&e.app, "/_sf/session_state", &json!({}), &Who::Session(&key), "same-origin").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(body.contains("Alice main") && !body.contains("Bob main"), "the viewer's own configs");
    // Nothing to log in to any more
    let (status, h, _) = page(&e.app, "/login", &Who::Session(&key)).await;
    assert_eq!((status, h[header::LOCATION].to_str().unwrap()), (StatusCode::FOUND, "/"));
    let (_, body) = call_as(&e.app, "/_sf/session_state", &json!({}), &Who::Anonymous, "same-origin").await;
    assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["user"], Value::Null);
}

#[tokio::test]
async fn admin_zone_is_session_and_staff_only() {
    let e = env().await;
    let alice = make_staff(&e.db, "alice", false).await;
    let bob = user::Entity::find().all(&e.db).await.unwrap().into_iter().find(|u| u.username == "bob").unwrap();
    let staff = session_for(&e.db, alice.id).await;
    let plain = session_for(&e.db, bob.id).await;

    let (status, _, _) = page(&e.app, "/admin", &Who::Session(&staff)).await;
    assert_eq!(status, StatusCode::OK);
    for who in [Who::Anonymous, Who::Session(&plain), Who::Token(ALICE)] {
        for path in ["/admin", "/admin/users", "/admin/users/1", "/admin/audit"] {
            let (status, _, _) = page(&e.app, path, &who).await;
            assert_eq!(status, StatusCode::FORBIDDEN, "{path}");
        }
        let users = json!({"q": "", "page": 1});
        let (status, body) = call_as(&e.app, "/_sf/admin/users", &users, &who, "same-origin").await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert!(!body.contains("bob@example.test"));
    }
    let (status, _, _) = page(&e.app, "/admin/versions", &Who::Session(&staff)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let (status, body) = call_as(&e.app, "/_sf/admin/me", &json!({}), &Who::Session(&staff), "same-origin").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    // A valid sync token is not a session, even for a staff member
    let (status, _) = call_as(&e.app, "/_sf/admin/me", &json!({}), &Who::Token(ALICE), "same-origin").await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = call_as(&e.app, "/_sf/admin/me", &json!({}), &Who::Session(&plain), "same-origin").await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = call_as(&e.app, "/_sf/admin/me", &json!({}), &Who::Session(&staff), "cross-site").await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn admin_toggle_writes_an_audit_row() {
    let e = env().await;
    let alice = make_staff(&e.db, "alice", true).await;
    let bob = user::Entity::find().all(&e.db).await.unwrap().into_iter().find(|u| u.username == "bob").unwrap();
    let key = session_for(&e.db, alice.id).await;
    let mut with_gateway: user::ActiveModel = bob.clone().into();
    with_gateway.custom_connection_gateway = Set(Some("wss://gw.example.test".into()));
    with_gateway.custom_connection_gateway_token = Set(Some("gw-token".into()));
    with_gateway.update(&e.db).await.unwrap();
    let form = json!({ "id": bob.id, "patch": { "is_active": false } });
    let (status, body) = call_as(&e.app, "/_sf/admin/update_user", &form, &Who::Session(&key), "same-origin").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let bob = user::Entity::find_by_id(bob.id).one(&e.db).await.unwrap().unwrap();
    assert!(!bob.is_active);
    assert!(bob.custom_connection_gateway.is_some(), "a field the patch leaves out is kept");
    // `null` clears, which URL encoding couldn't say
    let form = json!({ "id": bob.id, "patch": { "custom_connection_gateway": null, "custom_connection_gateway_token": null } });
    let (status, body) = call_as(&e.app, "/_sf/admin/update_user", &form, &Who::Session(&key), "same-origin").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let bob = user::Entity::find_by_id(bob.id).one(&e.db).await.unwrap().unwrap();
    assert_eq!(
        (bob.custom_connection_gateway, bob.custom_connection_gateway_token, bob.is_active),
        (None, None, false)
    );

    let (status, body) = call_as(
        &e.app,
        "/_sf/admin/audit",
        &json!({"actor": "alice", "action": "user.", "page": 1}),
        &Who::Session(&key),
        "same-origin",
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let page: Value = serde_json::from_str(&body).unwrap();
    // Newest first: the gateway clearing, then the toggle
    let row = &page["items"][1];
    assert_eq!(
        (row["action"].as_str(), row["target_id"].as_str()),
        (Some("user.update"), Some(bob.id.to_string().as_str()))
    );
    assert_eq!(row["detail"]["is_active"], json!({"old": true, "new": false}));
}

#[tokio::test]
async fn local_login_form_and_admin_password() {
    let e = env_with(&[("LOCAL_LOGIN", "1")]).await;
    let (status, h, _) = page(&e.app, "/login", &Who::Anonymous).await;
    assert_eq!(status, StatusCode::OK);
    let offered = async |app: &Router| {
        let (status, body) = call_as(app, "/_sf/login_state", &json!({}), &Who::Anonymous, "same-origin").await;
        assert_eq!(status, StatusCode::OK, "{body}");
        serde_json::from_str::<Value>(&body).unwrap()["local_login"].clone()
    };
    assert_eq!(offered(&e.app).await, true);
    let cookies: Vec<_> = h.get_all(header::SET_COOKIE).iter().map(|v| v.to_str().unwrap().to_owned()).collect();
    assert!(cookies.iter().any(|c| c.starts_with("XSRF-TOKEN=")), "the form's CSRF cookie: {cookies:?}");

    let alice = make_staff(&e.db, "alice", true).await;
    let bob = user::Entity::find().all(&e.db).await.unwrap().into_iter().find(|u| u.username == "bob").unwrap();
    let key = session_for(&e.db, alice.id).await;
    let form = json!({"id": bob.id, "password": "correct horse battery"});
    let (status, body) = call_as(&e.app, "/_sf/admin/set_password", &form, &Who::Session(&key), "same-origin").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let bob = user::Entity::find_by_id(bob.id).one(&e.db).await.unwrap().unwrap();
    assert!(tabby_core::passwords::is_usable(&bob.password));
    let (_, body) = call_as(
        &e.app,
        "/_sf/admin/audit",
        &json!({"actor": "alice", "action": "user.", "page": 1}),
        &Who::Session(&key),
        "same-origin",
    )
    .await;
    let audit: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(audit["items"][0]["action"], "user.set_password");
    assert!(!body.contains("correct horse"));

    // Without LOCAL_LOGIN the page is told to show no form and the admin zone sets no passwords
    let off = env().await;
    assert_eq!(offered(&off.app).await, false);
    let alice = make_staff(&off.db, "alice", true).await;
    let key = session_for(&off.db, alice.id).await;
    let (status, _) = call_as(&off.app, "/_sf/admin/set_password", &form, &Who::Session(&key), "same-origin").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn b15_settings_disconnects_any_login_but_the_last() {
    let e = env().await;
    let alice = user::Entity::find().all(&e.db).await.unwrap().into_iter().find(|u| u.username == "alice").unwrap();
    let bob = user::Entity::find().all(&e.db).await.unwrap().into_iter().find(|u| u.username == "bob").unwrap();
    let gh = link(&e.db, alice.id, "github", "alice-gh").await;
    let google = link(&e.db, alice.id, "google-oauth2", "alice@gmail").await;
    let bobs = link(&e.db, bob.id, "github", "bob-gh").await;
    let key = session_for(&e.db, alice.id).await;

    let (_, state) = call_as(&e.app, "/_sf/session_state", &json!({}), &Who::Session(&key), "same-origin").await;
    assert!(state.contains("alice-gh") && state.contains("alice@gmail"));
    assert!(!state.contains("gho_secret"), "extra_data never reaches the page");

    // Someone else's link is reported like a missing one
    let (status, _) =
        call_as(&e.app, "/_sf/disconnect_social", &json!({"id": bobs}), &Who::Session(&key), "same-origin").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, body) =
        call_as(&e.app, "/_sf/disconnect_social", &json!({"id": gh}), &Who::Session(&key), "same-origin").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let left: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(left, json!([{"id": google, "provider": "google-oauth2", "label": "alice@gmail"}]));
    let (status, body) =
        call_as(&e.app, "/_sf/disconnect_social", &json!({"id": google}), &Who::Session(&key), "same-origin").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body.contains("last way to log in"), "{body}");
    // The sync token alone can't do it either
    let (status, _) =
        call_as(&e.app, "/_sf/disconnect_social", &json!({"id": google}), &Who::Token(ALICE), "same-origin").await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn pages_name_the_negotiated_locale() {
    let e = env().await;
    let get = async |lang: Option<&str>, cookie: Option<&str>| {
        let mut req = Request::builder().uri("/").header(header::HOST, "tabby");
        for (name, value) in [(header::ACCEPT_LANGUAGE, lang), (header::COOKIE, cookie)] {
            if let Some(value) = value {
                req = req.header(name, value);
            }
        }
        let (status, h, body) = send(&e.app, req, &Who::Anonymous, Body::empty()).await;
        assert_eq!(status, StatusCode::OK);
        assert!(h.get_all(header::VARY).iter().any(|v| v.to_str().unwrap().contains("Accept-Language")));
        String::from_utf8_lossy(&body).split("<html lang=\"").nth(1).unwrap().split('"').next().unwrap().to_owned()
    };
    assert_eq!(get(None, None).await, "en-US");
    assert_eq!(get(Some("de-AT,de;q=0.9,en;q=0.5"), None).await, "de-DE");
    // The picker's cookie wins over the browser's languages
    assert_eq!(get(Some("de"), Some("x=1; tabby-lang=fr-FR")).await, "fr-FR");
}

#[tokio::test]
async fn call_bodies_are_capped() {
    let e = env().await;
    let alice = user::Entity::find().all(&e.db).await.unwrap().into_iter().find(|u| u.username == "alice").unwrap();
    let key = session_for(&e.db, alice.id).await;
    // A valid call but for its size: unknown fields are ignored
    let big = json!({"version": "1.0", "pad": "a".repeat(tabby_server::ui::BODY_LIMIT)}).to_string();
    let req = |len: bool| {
        let req = Request::builder()
            .method("POST")
            .uri("/_sf/create_config")
            .header(header::HOST, "tabby")
            .header("sec-fetch-site", "same-origin")
            .header(header::CONTENT_TYPE, "application/json");
        if len { req.header(header::CONTENT_LENGTH, big.len()) } else { req }
    };
    let (status, _, _) = send(&e.app, req(true), &Who::Session(&key), Body::from(big.clone())).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    // Without a length the body is cut off while it streams in
    let chunks =
        big.as_bytes().chunks(4096).map(|c| Ok::<_, std::io::Error>(Bytes::copy_from_slice(c))).collect::<Vec<_>>();
    let (status, _, _) =
        send(&e.app, req(false), &Who::Session(&key), Body::from_stream(futures::stream::iter(chunks))).await;
    assert!(!status.is_success(), "{status}");
    assert!(tabby_core::configs::list(&e.db, alice.id).await.unwrap().len() == 2, "no config was created");

    let (status, body) =
        call_as(&e.app, "/_sf/create_config", &json!({"version": "1.0"}), &Who::Session(&key), "same-origin").await;
    assert_eq!(status, StatusCode::OK, "{body}");
}

#[tokio::test]
async fn superusers_share_profiles_and_staff_only_read_them() {
    let e = env().await;
    let boss = make_staff(&e.db, "alice", true).await;
    let staff = make_staff(&e.db, "bob", false).await;
    let (boss, staff) = (session_for(&e.db, boss.id).await, session_for(&e.db, staff.id).await);
    let form = json!({ "input": {
        "id": null, "name": "Database", "kind": "ssh", "options": {"host": "db.example.com", "port": 2222}, "roles": [],
    }});
    let save = async |form: &Value, key: &str| {
        call_as(&e.app, "/_sf/admin/save_profile", form, &Who::Session(key), "same-origin").await
    };
    assert_eq!(save(&form, &staff).await.0, StatusCode::FORBIDDEN);
    let (status, body) = save(&form, &boss).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let id = serde_json::from_str::<Value>(&body).unwrap()["id"].clone();
    let mut with_secret = form.clone();
    with_secret["input"]["name"] = json!("Other");
    with_secret["input"]["options"]["password"] = json!("hunter2");
    let (status, body) = save(&with_secret, &boss).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert!(!body.contains("hunter2"));

    let (status, body) = call_as(&e.app, "/_sf/admin/profiles", &json!({}), &Who::Session(&staff), "same-origin").await;
    assert_eq!(status, StatusCode::OK);
    assert!(body.contains("db.example.com"), "staff read them");
    let delete = json!({"id": id});
    for (key, status) in [(&staff, StatusCode::FORBIDDEN), (&boss, StatusCode::OK)] {
        let r = call_as(&e.app, "/_sf/admin/delete_profile", &delete, &Who::Session(key), "same-origin").await;
        assert_eq!(r.0, status, "{}", r.1);
    }
}
