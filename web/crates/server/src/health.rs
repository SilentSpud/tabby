//! `/healthz` and `/readyz` for container and load-balancer probes.
use std::time::Duration;

use axum::Router;
use axum::extract::State;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use sea_orm::ConnectionTrait;

use crate::AppState;

/// Under the usual probe timeouts, so a hung database reads as not ready instead of a probe timeout.
const DB_TIMEOUT: Duration = Duration::from_secs(3);

/// Readiness probe path; `tabby healthcheck` requests it.
pub const READY_PATH: &str = "/readyz";

/// Mounted outside every other layer: no session, CSRF, origin split or request log for probes.
pub fn routes(state: AppState) -> Router {
    Router::new().route("/healthz", get(live)).route(READY_PATH, get(ready)).with_state(state)
}

fn plain(status: StatusCode, body: &'static str) -> Response {
    let headers = [
        (header::CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8")),
        (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
    ];
    (status, headers, body).into_response()
}

async fn live() -> Response {
    plain(StatusCode::OK, "ok\n")
}

async fn ready(State(state): State<AppState>) -> Response {
    match tokio::time::timeout(DB_TIMEOUT, state.db.execute_unprepared("SELECT 1")).await {
        Ok(Ok(_)) => plain(StatusCode::OK, "ok\n"),
        // The error stays in the server log: it can name hosts and users
        Ok(Err(e)) => {
            tracing::warn!("readiness check failed: {e}");
            plain(StatusCode::SERVICE_UNAVAILABLE, "unavailable\n")
        }
        Err(_) => {
            tracing::warn!("readiness check timed out after {}s", DB_TIMEOUT.as_secs());
            plain(StatusCode::SERVICE_UNAVAILABLE, "unavailable\n")
        }
    }
}
