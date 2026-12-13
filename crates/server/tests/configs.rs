//! Config sync (upstream Eugeny/tabby-web#155): content kept verbatim (B16).
mod common;

use axum::Router;
use axum::body::Body;
use bytes::Bytes;
use common::*;
use http::{Request, StatusCode, header};
use serde_json::{Value, json};
use tower::ServiceExt;

async fn patch(app: &Router, token: &str, id: i64, body: Value) -> (StatusCode, Value) {
    let req = Request::builder()
        .method("PATCH")
        .uri(format!("/api/1/configs/{id}"))
        .header(header::HOST, "tabby")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(header::CONTENT_TYPE, "application/json");
    let res = app.clone().oneshot(req.body(Body::from(body.to_string())).unwrap()).await.unwrap();
    let status = res.status();
    let bytes: Bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
    (status, if bytes.is_empty() { Value::Null } else { json(&bytes) })
}

async fn current(app: &Router, id: i64) -> Value {
    let (status, _, body) = call(app, "GET", &format!("/api/1/configs/{id}"), Some(ALICE), None).await;
    assert_eq!(status, 200);
    json(&body)
}

#[tokio::test]
async fn b16_content_round_trips_verbatim() {
    let env = env().await;
    let bug = fixture("bugs/B16.json");
    let sent = &bug["observed"]["request"]["body"];
    let expected = bug["expected"]["content"].as_str().unwrap();
    assert_ne!(bug["observed"]["content"].as_str().unwrap(), expected);

    let (status, body) = patch(&env.app, ALICE, 1, sent.clone()).await;
    assert_eq!((status, body["content"].as_str()), (StatusCode::OK, Some(expected)));
    assert_eq!(current(&env.app, 1).await["content"], expected);

    // Created the same way; the name is still trimmed as DRF did
    let body = json!({"name": "  Spaced  ", "content": " leading\n"});
    let (status, _, res) = call(&env.app, "POST", "/api/1/configs", Some(ALICE), Some(body)).await;
    assert_eq!(status, 201);
    let res = json(&res);
    assert_eq!((res["name"].as_str(), res["content"].as_str()), (Some("Spaced"), Some(" leading\n")));
}
