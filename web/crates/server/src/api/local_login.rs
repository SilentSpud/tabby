//! `POST /api/1/auth/local/login`: username and password, when `LOCAL_LOGIN` is on (plan §3.4a). Accounts and
//! passwords come from an admin only; there is no sign-up here.
use std::net::SocketAddr;
use std::time::Instant;

use axum::extract::{ConnectInfo, State};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Extension, Json, Router};
use http::{HeaderMap, HeaderValue, StatusCode, header};
use serde::Deserialize;
use serde_json::json;
use tabby_core::passwords;

use crate::AppState;
use crate::api::mfa::Step;
use crate::auth::Auth;
use crate::csrf;
use crate::error::ApiError;
use crate::login_limits::account_key;
use crate::origin::client_ip;
use crate::session::Session;
use crate::web;

/// Route of the username and password login.
pub const PATH: &str = "/api/1/auth/local/login";
/// The one answer to a wrong username or password, so it doesn't reveal which accounts exist.
pub const INVALID: &str = "Invalid username or password.";
/// Answer while the account or address is locked out.
pub const LOCKED: &str = "Too many failed logins. Try again later.";

/// No `Debug`: nothing should ever print the password.
#[derive(Deserialize)]
struct Credentials {
    username: String,
    password: String,
}

fn detail(status: StatusCode, message: &str) -> Response {
    (status, [(header::CACHE_CONTROL, "no-store")], Json(json!({ "detail": message }))).into_response()
}

async fn login(
    State(state): State<AppState>,
    headers: HeaderMap,
    session: Session,
    Extension(auth): Extension<Auth>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    Json(creds): Json<Credentials>,
) -> Response {
    if !state.settings.local_login {
        return web::not_found();
    }
    // Login CSRF: a forged login would sign the victim into the attacker's account
    if let Err(e) = csrf::check_headers(&headers, &state.settings) {
        return e.into_response();
    }
    if matches!(auth, Auth::Token(_)) {
        return ApiError::forbidden("Log in from the browser, without a sync token.").into_response();
    }
    if creds.username.is_empty() || creds.password.is_empty() {
        return detail(StatusCode::BAD_REQUEST, INVALID);
    }
    let ip = client_ip(&state.settings.trusted_proxies, &headers, peer.map(|Extension(ConnectInfo(p))| p));
    let key = account_key(&creds.username);
    if let Some(wait) = state.login_limits.locked(&key, ip, Instant::now()) {
        tracing::info!(%ip, "local login refused: locked out");
        let mut res = detail(StatusCode::TOO_MANY_REQUESTS, LOCKED);
        res.headers_mut().insert(header::RETRY_AFTER, HeaderValue::from(wait.as_secs().max(1)));
        return res;
    }
    let user = match passwords::authenticate(&state.db, &creds.username, &creds.password).await {
        Ok(u) => u,
        Err(e) => return ApiError::from(e).into_response(),
    };
    let Some(user) = user else {
        state.login_limits.failed(&key, ip, Instant::now());
        // Never the attempted username: people type their password into it
        tracing::info!(%ip, "local login failed");
        return detail(StatusCode::BAD_REQUEST, INVALID);
    };
    state.login_limits.succeeded(&key);
    // A new session key (fixation) and a new CSRF token, as Django's `login()` did; [`mfa::login`] does both
    match crate::api::mfa::login(&state, &session, &user, None).await {
        Ok(Step::CodeOwed) => {
            tracing::info!(user = user.id, %ip, "local login: second step owed");
            let mut res = (
                StatusCode::ACCEPTED,
                [(header::CACHE_CONTROL, "no-store")],
                Json(json!({ "detail": "Enter your two-step code.", "mfa": true })),
            )
                .into_response();
            csrf::rotate(&state.settings, &headers, &mut res);
            return res;
        }
        Ok(Step::LoggedIn) => {}
        Err(e) => return ApiError::from(e).into_response(),
    }
    if let Err(e) = passwords::record_login(&state.db, user.id).await {
        return ApiError::from(e).into_response();
    }
    tracing::info!(user = user.id, %ip, "local login");
    let mut res = detail(StatusCode::OK, "Logged in.");
    csrf::rotate(&state.settings, &headers, &mut res);
    res
}

/// `POST` [`PATH`], which 404s unless `LOCAL_LOGIN` is on.
pub fn routes() -> Router<AppState> {
    Router::new().route(PATH, post(login))
}
