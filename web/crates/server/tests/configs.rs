//! Config sync (upstream Eugeny/tabby-web#155): content kept verbatim (B16), no new revision for an unchanged
//! upload (B17), and the optional `X-Tabby-Expected-Revision` precondition.
mod common;

use axum::Router;
use axum::body::Body;
use bytes::Bytes;
use common::*;
use http::{Request, StatusCode, header};
use sea_orm::ConnectionTrait;
use serde_json::{Value, json};
use tower::ServiceExt;

const REVISION: &str = "X-Tabby-Expected-Revision";

async fn patch(app: &Router, token: &str, id: i64, body: Value, revision: Option<&str>) -> (StatusCode, Value) {
    let mut req = Request::builder()
        .method("PATCH")
        .uri(format!("/api/1/configs/{id}"))
        .header(header::HOST, "tabby")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(header::CONTENT_TYPE, "application/json");
    if let Some(r) = revision {
        req = req.header(REVISION, r);
    }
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

async fn revision(app: &Router, id: i64) -> String {
    current(app, id).await["modified_at"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn b16_content_round_trips_verbatim() {
    let env = env().await;
    let bug = fixture("bugs/B16.json");
    let sent = &bug["observed"]["request"]["body"];
    let expected = bug["expected"]["content"].as_str().unwrap();
    assert_ne!(bug["observed"]["content"].as_str().unwrap(), expected);

    let (status, body) = patch(&env.app, ALICE, 1, sent.clone(), None).await;
    assert_eq!((status, body["content"].as_str()), (StatusCode::OK, Some(expected)));
    assert_eq!(current(&env.app, 1).await["content"], expected);

    // Created the same way; the name is still trimmed as DRF did
    let body = json!({"name": "  Spaced  ", "content": " leading\n"});
    let (status, _, res) = call(&env.app, "POST", "/api/1/configs", Some(ALICE), Some(body)).await;
    assert_eq!(status, 201);
    let res = json(&res);
    assert_eq!((res["name"].as_str(), res["content"].as_str()), (Some("Spaced"), Some(" leading\n")));
}

#[tokio::test]
async fn b17_unchanged_upload_keeps_revision() {
    let env = env().await;
    let bug = fixture("bugs/B17.json");
    assert_eq!(bug["expected"]["modified_at"], "<unchanged>");
    let before = current(&env.app, 1).await;

    let body = json!({"content": before["content"], "last_used_with_version": "1.0.999"});
    let (status, res) = patch(&env.app, ALICE, 1, body, None).await;
    assert_eq!(status, 200);
    assert_eq!(res["modified_at"], before["modified_at"]);
    assert_eq!(res["last_used_with_version"], "1.0.999", "the version is still saved");
    assert_eq!(current(&env.app, 1).await["last_used_with_version"], "1.0.999");

    // The same name, or nothing at all, is no revision either
    let (_, res) = patch(&env.app, ALICE, 1, json!({"name": before["name"]}), None).await;
    assert_eq!(res["modified_at"], before["modified_at"]);
    let (_, res) = patch(&env.app, ALICE, 1, json!({}), None).await;
    assert_eq!(res["modified_at"], before["modified_at"]);

    // A rename or new content is
    let (_, renamed) = patch(&env.app, ALICE, 1, json!({"name": "Renamed"}), None).await;
    assert_ne!(renamed["modified_at"], before["modified_at"]);
    let (_, edited) = patch(&env.app, ALICE, 1, json!({"content": "{\"a\": 1}"}), None).await;
    assert_ne!(edited["modified_at"], renamed["modified_at"]);
}

#[tokio::test]
async fn expected_revision_refuses_stale_writes() {
    let env = env().await;
    let before = revision(&env.app, 1).await;

    let (status, first) = patch(&env.app, ALICE, 1, json!({"content": "first"}), Some(&before)).await;
    assert_eq!(status, 200);
    let (status, stale) = patch(&env.app, ALICE, 1, json!({"content": "stale"}), Some(&before)).await;
    assert_eq!((status, stale), (StatusCode::PRECONDITION_FAILED, json!({"code": "revision_changed"})));
    assert_eq!(current(&env.app, 1).await["content"], "first");

    // A stale version-only upload is refused too; the current revision goes through
    let (status, _) = patch(&env.app, ALICE, 1, json!({"last_used_with_version": "9"}), Some(&before)).await;
    assert_eq!(status, 412);
    let latest = first["modified_at"].as_str().unwrap();
    let (status, res) = patch(&env.app, ALICE, 1, json!({"last_used_with_version": "9"}), Some(latest)).await;
    assert_eq!((status, res["modified_at"].as_str()), (StatusCode::OK, Some(latest)));

    // Compared as instants, not strings
    let offset = chrono::DateTime::parse_from_rfc3339(latest)
        .unwrap()
        .with_timezone(&chrono::FixedOffset::east_opt(3600).unwrap());
    let (status, _) = patch(&env.app, ALICE, 1, json!({"content": "second"}), Some(&offset.to_rfc3339())).await;
    assert_eq!(status, 200);

    // Not a timestamp: matches no revision
    let (status, _) = patch(&env.app, ALICE, 1, json!({"content": "third"}), Some("yesterday")).await;
    assert_eq!(status, 412);
    assert_eq!(current(&env.app, 1).await["content"], "second");
}

#[tokio::test]
async fn without_the_header_writes_are_unconditional() {
    let env = env().await;
    patch(&env.app, ALICE, 1, json!({"content": "first"}), None).await;
    let (status, res) = patch(&env.app, ALICE, 1, json!({"content": "second"}), None).await;
    assert_eq!((status, res["content"].as_str()), (StatusCode::OK, Some("second")));
}

#[tokio::test]
async fn ownership_comes_before_the_revision() {
    let env = env().await;
    // Config 3 is Bob's
    let (status, _) = patch(&env.app, ALICE, 3, json!({"content": "x"}), Some("2000-01-01T00:00:00Z")).await;
    assert_eq!(status, 404);
    let (status, _) = patch(&env.app, ALICE, 99, json!({"content": "x"}), Some("2000-01-01T00:00:00Z")).await;
    assert_eq!(status, 404);
    let (status, _, body) = call(&env.app, "GET", "/api/1/configs/3", Some(BOB), None).await;
    assert_eq!((status, json(&body)["content"].clone()), (StatusCode::OK, json!("{}")));
}

#[tokio::test]
async fn concurrent_writers_with_one_revision() {
    let env = env().await;
    let before = revision(&env.app, 1).await;
    let writes = (0..8).map(|n| {
        let app = env.app.clone();
        let before = before.clone();
        tokio::spawn(async move { patch(&app, ALICE, 1, json!({"content": format!("w{n}")}), Some(&before)).await.0 })
    });
    let statuses: Vec<StatusCode> = futures::future::join_all(writes).await.into_iter().map(Result::unwrap).collect();
    assert_eq!(statuses.iter().filter(|s| **s == StatusCode::OK).count(), 1, "{statuses:?}");
    assert!(statuses.iter().all(|s| *s == StatusCode::OK || *s == StatusCode::PRECONDITION_FAILED), "{statuses:?}");
}

/// SQLite rows last saved by Django hold its text format, not sqlx's.
#[tokio::test]
async fn django_written_sqlite_rows() {
    let env = env().await;
    for (stored, shown) in
        [("2026-01-02 03:04:05.678901", "2026-01-02T03:04:05.678901Z"), ("2026-01-02 03:04:06", "2026-01-02T03:04:06Z")]
    {
        env.db
            .execute_unprepared(&format!("UPDATE app_config SET modified_at = '{stored}' WHERE id = 1"))
            .await
            .unwrap();
        assert_eq!(revision(&env.app, 1).await, shown);
        let (status, res) = patch(&env.app, ALICE, 1, json!({"content": stored}), Some(shown)).await;
        assert_eq!(status, 200, "{stored}");
        assert_ne!(res["modified_at"], shown);
    }
}

#[tokio::test]
async fn preflight_allows_the_revision_header() {
    let env = env_with(&[("FRONTEND_URL", "http://frontend.test"), ("BACKEND_URL", "http://tabby-split-http")]).await;
    let recorded = fixture("contract/split-http/preflight-user.json");
    let req = Request::builder()
        .method("OPTIONS")
        .uri("/api/1/configs/1")
        .header(header::HOST, "tabby-split-http")
        .header(header::ORIGIN, "http://frontend.test")
        .header(header::ACCESS_CONTROL_REQUEST_METHOD, "PATCH")
        .header(header::ACCESS_CONTROL_REQUEST_HEADERS, "authorization,content-type,x-tabby-expected-revision")
        .body(Body::empty())
        .unwrap();
    let res = env.app.clone().oneshot(req).await.unwrap();
    let allowed = res.headers()[header::ACCESS_CONTROL_ALLOW_HEADERS].to_str().unwrap();
    let django = recorded["response"]["headers"]["access-control-allow-headers"].as_str().unwrap();
    assert_eq!(allowed, format!("{django}, x-tabby-expected-revision"));
}

async fn change(app: &Router, token: &str, id: i64, body: Value) -> (StatusCode, Value) {
    let (status, _, res) = call(app, "PATCH", &format!("/api/1/configs/{id}/settings"), Some(token), Some(body)).await;
    (status, if res.is_empty() { Value::Null } else { json(&res) })
}

fn document(config: &Value) -> Value {
    Value::Object(tabby_core::setting_changes::parse_document(config["content"].as_str().unwrap()).unwrap())
}

#[tokio::test]
async fn setting_changes_edit_the_stored_document() {
    let env = env().await;
    patch(&env.app, ALICE, 1, json!({"content": "theme: dark\nterminal:\n  font: Mono\nprofiles:\n  - id: a\n    name: A\n  - id: b\n    name: B\n"}), None).await;
    let before = current(&env.app, 1).await;
    let body = json!({
        "changes": [
            {"path": ["terminal", "fontSize"], "value": 13},
            {"path": ["theme"], "delete": true},
            {"path": ["profiles", {"id": "b"}], "value": {"id": "b", "name": "B2"}},
            {"path": ["profiles", {"id": "c"}], "value": {"id": "c"}},
            {"path": ["profiles", {"id": "a"}], "delete": true},
        ],
        "last_used_with_version": "1.0.300",
    });
    let (status, res) = change(&env.app, ALICE, 1, body).await;
    assert_eq!(status, 200, "{res}");
    assert_eq!(
        document(&res),
        json!({"terminal": {"font": "Mono", "fontSize": 13}, "profiles": [{"id": "b", "name": "B2"}, {"id": "c"}]})
    );
    assert_eq!(res["last_used_with_version"], "1.0.300");
    assert_ne!(res["modified_at"], before["modified_at"]);
    // Answered exactly as GET answers
    assert_eq!(res, current(&env.app, 1).await);

    // Nothing to change, or a change to what is already there: the stored text and revision stay
    let (status, same) = change(&env.app, ALICE, 1, json!({"changes": []})).await;
    assert_eq!((status, &same), (StatusCode::OK, &res));
    let (_, same) =
        change(&env.app, ALICE, 1, json!({"changes": [{"path": ["terminal", "fontSize"], "value": 13}]})).await;
    assert_eq!(same, res);
}

#[tokio::test]
async fn setting_changes_only_touch_own_configs() {
    let env = env().await;
    let body = json!({"changes": [{"path": ["secret"], "value": "alice"}]});
    assert_eq!(change(&env.app, ALICE, 3, body.clone()).await.0, 404);
    assert_eq!(change(&env.app, ALICE, 99, body.clone()).await.0, 404);
    assert_eq!(change(&env.app, ALICE, 3, json!("not even an object")).await.0, 404);
    let (status, _, _) = call(&env.app, "PATCH", "/api/1/configs/1/settings", None, Some(body)).await;
    assert_eq!(status, 403);
    let (_, _, bob) = call(&env.app, "GET", "/api/1/configs/3", Some(BOB), None).await;
    assert_eq!(json(&bob)["content"], "{}");
}

#[tokio::test]
async fn setting_changes_refuse_bad_requests() {
    let env = env().await;
    patch(&env.app, ALICE, 1, json!({"content": "a: text\no: {}\n"}), None).await;
    let before = current(&env.app, 1).await;

    let cases = [
        (json!({}), "This field is required."),
        (json!({"changes": {}}), "Change 0: expected a list of changes"),
        (json!({"changes": [{"path": ["b"], "value": 1}, {"path": []}]}), "Change 1: path must not be empty"),
        (
            json!({"changes": [{"path": ["b"], "value": 1}, {"path": ["a", "x"], "value": 1}]}),
            "Change 1: path segment 1 is not inside an object",
        ),
        (
            json!({"changes": [{"path": ["o", {"id": "x"}], "delete": true}]}),
            "Change 0: path segment 1 is not inside a list",
        ),
    ];
    for (body, message) in cases {
        let (status, res) = change(&env.app, ALICE, 1, body.clone()).await;
        assert_eq!((status, res), (StatusCode::BAD_REQUEST, json!({"changes": [message]})), "{body}");
    }
    let (status, res) =
        change(&env.app, ALICE, 1, json!({"changes": [], "last_used_with_version": "x".repeat(33)})).await;
    assert_eq!(status, 400, "{res}");
    // A failed batch leaves nothing behind, not even its valid changes
    assert_eq!(current(&env.app, 1).await, before);
}

#[tokio::test]
async fn setting_changes_refuse_encrypted_configs() {
    let env = env().await;
    patch(&env.app, ALICE, 1, json!({"content": "encrypted: true\nvault:\n  contents: abc\n"}), None).await;
    let before = current(&env.app, 1).await;
    let (status, res) = change(&env.app, ALICE, 1, json!({"changes": [{"path": ["x"], "value": 1}]})).await;
    assert_eq!((status, res), (StatusCode::CONFLICT, json!({"code": "encrypted"})));
    assert_eq!(current(&env.app, 1).await, before);

    patch(&env.app, ALICE, 1, json!({"content": "- not a mapping\n"}), None).await;
    let (status, res) = change(&env.app, ALICE, 1, json!({"changes": [{"path": ["x"], "value": 1}]})).await;
    assert_eq!((status, res), (StatusCode::CONFLICT, json!({"code": "unreadable"})));
}

#[tokio::test]
async fn setting_changes_from_two_clients_merge() {
    let env = env().await;
    patch(&env.app, ALICE, 1, json!({"content": "terminal:\n  font: Mono\nhotkeys: {}\n"}), None).await;
    // Both started from the same document; neither knows of the other's change
    let (status, _) =
        change(&env.app, ALICE, 1, json!({"changes": [{"path": ["terminal", "font"], "value": "Fira"}]})).await;
    assert_eq!(status, 200);
    let (status, res) =
        change(&env.app, ALICE, 1, json!({"changes": [{"path": ["hotkeys", "copy"], "value": ["Ctrl-C"]}]})).await;
    assert_eq!(status, 200);
    assert_eq!(document(&res), json!({"terminal": {"font": "Fira"}, "hotkeys": {"copy": ["Ctrl-C"]}}));

    // At once, each on its own key: every change lands
    let writes = (0..8).map(|n| {
        let app = env.app.clone();
        tokio::spawn(async move {
            change(&app, ALICE, 1, json!({"changes": [{"path": ["racers", format!("r{n}")], "value": n}]})).await.0
        })
    });
    let statuses: Vec<StatusCode> = futures::future::join_all(writes).await.into_iter().map(Result::unwrap).collect();
    assert!(statuses.iter().all(|s| *s == StatusCode::OK), "{statuses:?}");
    let racers = document(&current(&env.app, 1).await)["racers"].clone();
    assert_eq!(racers.as_object().unwrap().len(), 8, "{racers}");
}

#[tokio::test]
async fn preflight_allows_setting_changes() {
    let env = env_with(&[("FRONTEND_URL", "http://frontend.test"), ("BACKEND_URL", "http://tabby-split-http")]).await;
    let req = Request::builder()
        .method("OPTIONS")
        .uri("/api/1/configs/1/settings")
        .header(header::HOST, "tabby-split-http")
        .header(header::ORIGIN, "http://frontend.test")
        .header(header::ACCESS_CONTROL_REQUEST_METHOD, "PATCH")
        .header(header::ACCESS_CONTROL_REQUEST_HEADERS, "authorization,content-type")
        .body(Body::empty())
        .unwrap();
    let res = env.app.clone().oneshot(req).await.unwrap();
    assert!(res.status().is_success(), "{}", res.status());
    assert!(res.headers()[header::ACCESS_CONTROL_ALLOW_METHODS].to_str().unwrap().contains("PATCH"));
    assert_eq!(res.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN], "http://frontend.test");
}
