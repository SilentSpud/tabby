//! `/healthz`, `/readyz` and `tabby healthcheck`.
mod common;

use common::*;
use http::{StatusCode, header};
use tabby_core::config::HttpTimeouts;
use tabby_server::build_router;

#[tokio::test]
async fn healthz_answers_without_session_or_csrf() {
    let env = env().await;
    let (status, headers, body) = call(&env.app, "GET", "/healthz", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(&body[..], b"ok\n");
    assert_eq!(headers[header::CACHE_CONTROL], "no-store");
    // No session or XSRF-TOKEN cookie: probes every few seconds would otherwise make a session each
    assert!(headers.get(header::SET_COOKIE).is_none(), "{headers:?}");
}

#[tokio::test]
async fn readyz_checks_the_database() {
    let env = env().await;
    let (status, headers, body) = call(&env.app, "GET", "/readyz", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(&body[..], b"ok\n");
    assert!(headers.get(header::SET_COOKIE).is_none(), "{headers:?}");

    env.db.close_by_ref().await.unwrap();
    let (status, _, body) = call(&env.app, "GET", "/readyz", None, None).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    // Fixed text, never the database error
    assert_eq!(&body[..], b"unavailable\n");
    let (status, _, _) = call(&env.app, "GET", "/healthz", None, None).await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn probes_answer_on_the_app_origin() {
    // A probe's Host is whatever the orchestrator uses; it must not be sent to the terminal app's router
    let state = seeded(&[("APP_ORIGIN", "http://term.test:8080"), ("SITE_ORIGIN", "http://tabby.test:8080")]).await;
    let app = build_router(state);
    let req = http::Request::get("/readyz").header(header::HOST, "term.test:8080").body(axum::body::Body::empty());
    let res = tower::ServiceExt::oneshot(app, req.unwrap()).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
}

#[tokio::test]
async fn healthcheck_command_follows_readyz() {
    let state = seeded(&[]).await;
    let db = state.db.clone();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    let server = tokio::spawn(tabby_server::serve::run(
        listener,
        build_router(state),
        HttpTimeouts { header: None, body: None },
        async {
            let _ = stopped.await;
        },
    ));

    tabby_server::cli::healthcheck(port).await.unwrap();
    db.close_by_ref().await.unwrap();
    let err = tabby_server::cli::healthcheck(port).await.unwrap_err();
    assert!(err.to_string().contains("503"), "{err:#}");

    let _ = stop.send(());
    server.await.unwrap();
    // Nothing listening any more
    assert!(tabby_server::cli::healthcheck(port).await.is_err());
}
