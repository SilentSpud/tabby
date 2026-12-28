//! The second login step (plan §3.4b). Every login path calls [`login`]; a user with two-step login on is left
//! owing a code, which `POST /api/1/auth/mfa/verify` takes. Sync tokens never pass through here: the desktop app
//! holds a token, not a login.
use std::net::SocketAddr;
use std::time::Instant;

use axum::extract::{ConnectInfo, State};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Extension, Json, Router};
use http::{HeaderMap, HeaderValue, StatusCode, header};
use sea_orm::EntityTrait;
use serde::Deserialize;
use serde_json::json;
use tabby_core::entities::user;
use tabby_core::mfa::{self, Method};
use tabby_core::{CoreResult, passwords};

use crate::AppState;
use crate::auth::Auth;
use crate::csrf;
use crate::error::ApiError;
use crate::origin::client_ip;
use crate::session::Session;

/// Route that takes the second-step code.
pub const VERIFY_PATH: &str = "/api/1/auth/mfa/verify";
/// Where a login owing a code is sent; the page shows the challenge while one is pending.
pub const CHALLENGE_PAGE: &str = "/login";
/// Answer to a wrong code.
pub const INVALID: &str = "That code doesn't match.";
/// Answer when the session holds no pending login.
pub const NOTHING_PENDING: &str = "No login is waiting for a code. Log in again.";

/// Where a login stands after its first step.
#[derive(Debug, PartialEq, Eq)]
pub enum Step {
    LoggedIn,
    CodeOwed,
}

/// Logs `user` in, or, when they have a second step, leaves the session owing it. `next` is where to go after
/// the code, already checked by the caller.
pub async fn login(state: &AppState, session: &Session, user: &user::Model, next: Option<String>) -> CoreResult<Step> {
    if mfa::status(&state.db, user.id).await?.enabled() {
        session.begin_mfa(user.id, next);
        return Ok(Step::CodeOwed);
    }
    session.login(user.id);
    Ok(Step::LoggedIn)
}

/// The account the limits count against: never a username, so it can't share one's count.
fn limit_key(user_id: i64) -> String {
    format!("mfa:{user_id}")
}

fn detail(status: StatusCode, message: &str) -> Response {
    (status, [(header::CACHE_CONTROL, "no-store")], Json(json!({ "detail": message }))).into_response()
}

/// No `Debug`: the code is a credential.
#[derive(Deserialize)]
struct CodeInput {
    method: Method,
    code: String,
}

async fn pending_user(state: &AppState, session: &Session) -> Result<user::Model, Response> {
    let Some(pending) = session.pending_mfa() else {
        return Err(detail(StatusCode::GONE, NOTHING_PENDING));
    };
    match user::Entity::find_by_id(pending.user_id).one(&state.db).await {
        Ok(Some(u)) if u.is_active => Ok(u),
        Ok(_) => {
            session.take_mfa();
            Err(detail(StatusCode::GONE, NOTHING_PENDING))
        }
        Err(e) => Err(ApiError::from(e).into_response()),
    }
}

async fn verify(
    State(state): State<AppState>,
    headers: HeaderMap,
    session: Session,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    Json(input): Json<CodeInput>,
) -> Response {
    // Same as the local login: a forged second step would finish someone else's login in the victim's browser
    if let Err(e) = csrf::check_headers(&headers, &state.settings) {
        return e.into_response();
    }
    let user = match pending_user(&state, &session).await {
        Ok(u) => u,
        Err(res) => return res,
    };
    let ip = client_ip(&state.settings.trusted_proxies, &headers, peer.map(|Extension(ConnectInfo(p))| p));
    let key = limit_key(user.id);
    if let Some(wait) = state.login_limits.locked(&key, ip, Instant::now()) {
        tracing::info!(user = user.id, %ip, "two-step code refused: locked out");
        let mut res = detail(StatusCode::TOO_MANY_REQUESTS, crate::api::local_login::LOCKED);
        res.headers_mut().insert(header::RETRY_AFTER, HeaderValue::from(wait.as_secs().max(1)));
        return res;
    }
    let ok = match mfa::verify(&state.db, &state.settings, &user, input.method, input.code.trim()).await {
        Ok(ok) => ok,
        Err(tabby_core::CoreError::Conflict("mfa_locked")) => {
            return detail(StatusCode::TOO_MANY_REQUESTS, crate::api::local_login::LOCKED);
        }
        Err(e) => return ApiError::from(e).into_response(),
    };
    if !ok {
        state.login_limits.failed(&key, ip, Instant::now());
        tracing::info!(user = user.id, %ip, method = ?input.method, "two-step code failed");
        return detail(StatusCode::BAD_REQUEST, INVALID);
    }
    state.login_limits.succeeded(&key);
    let pending = session.take_mfa();
    if let Err(e) = passwords::record_login(&state.db, user.id).await {
        return ApiError::from(e).into_response();
    }
    tracing::info!(user = user.id, %ip, method = ?input.method, "two-step login");
    session.login(user.id);
    let next = pending.and_then(|p| p.next).unwrap_or_else(|| state.settings.login_redirect_url());
    let mut res =
        (StatusCode::OK, [(header::CACHE_CONTROL, "no-store")], Json(json!({ "next": next }))).into_response();
    csrf::rotate(&state.settings, &headers, &mut res);
    res
}

/// Mails a code to the pending user, when they turned email codes on.
async fn email(State(state): State<AppState>, headers: HeaderMap, session: Session) -> Response {
    if let Err(e) = csrf::check_headers(&headers, &state.settings) {
        return e.into_response();
    }
    let user = match pending_user(&state, &session).await {
        Ok(u) => u,
        Err(res) => return res,
    };
    match mfa::send_code(&state.db, &state.settings, &user).await {
        Ok(()) => detail(StatusCode::OK, "Code sent."),
        Err(e) => ApiError::from(e).into_response(),
    }
}

/// Gives up the pending login, to start over or as someone else.
async fn cancel(
    State(state): State<AppState>,
    headers: HeaderMap,
    session: Session,
    auth: Extension<Auth>,
) -> Response {
    if let Err(e) = csrf::check_headers(&headers, &state.settings) {
        return e.into_response();
    }
    session.take_mfa();
    if matches!(auth.0, Auth::Anonymous) {
        session.flush();
    }
    StatusCode::NO_CONTENT.into_response()
}

/// The second login step: verify a code, mail one, or cancel. All `POST`.
pub fn routes() -> Router<AppState> {
    Router::new()
        .route(VERIFY_PATH, post(verify))
        .route("/api/1/auth/mfa/email", post(email))
        .route("/api/1/auth/mfa/cancel", post(cancel))
}
