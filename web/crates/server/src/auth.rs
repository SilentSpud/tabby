//! Who a request is: sync token (header, then query) or session, as Django's TokenMiddleware decided.
use axum::extract::{FromRequestParts, Request, State};
use axum::middleware::Next;
use axum::response::Response;
use http::request::Parts;
use http::{Method, header};
use sea_orm::EntityTrait;
use tabby_core::entities::user;

use crate::AppState;
use crate::csrf;
use crate::error::ApiError;
use crate::forward_auth;
use crate::session::Session;

/// Who the request comes from, and how they proved it.
#[derive(Clone, Debug)]
pub enum Auth {
    Anonymous,
    /// The desktop app's sync token. Never saves a session or sets a cookie; exempt from CSRF.
    Token(user::Model),
    Session(user::Model),
}

impl Auth {
    /// The user, unless anonymous.
    pub fn user(&self) -> Option<&user::Model> {
        match self {
            Auth::Anonymous => None,
            Auth::Token(u) | Auth::Session(u) => Some(u),
        }
    }
}

fn token(req: &Request) -> Option<String> {
    let bearer = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| {
            let mut words = v.split_whitespace();
            (words.next() == Some("Bearer")).then(|| words.next()).flatten()
        })
        .map(str::to_owned);
    bearer.or_else(|| {
        url::form_urlencoded::parse(req.uri().query()?.as_bytes())
            .find(|(k, _)| k == "auth_token")
            .map(|(_, v)| v.into_owned())
    })
}

/// Resolves [`Auth`] from a sync token, the forward-auth header or the session, and puts it on the request.
pub async fn layer(State(state): State<AppState>, mut req: Request, next: Next) -> Response {
    let session = req.extensions().get::<Session>().cloned().unwrap_or_default();
    let forwarded = forward_auth::take(&state, &mut req);
    let mut auth = Auth::Anonymous;
    if let Some(t) = token(&req).filter(|t| !t.is_empty()) {
        match tabby_core::users::find_by_sync_token(&state.db, &t).await {
            Ok(Some(u)) if u.is_active => auth = Auth::Token(u),
            Ok(_) => {}
            Err(e) => tracing::error!("token lookup failed: {e}"),
        }
    }
    let mut rotate_csrf = None;
    if matches!(auth, Auth::Anonymous)
        && let Some(uid) = &forwarded
    {
        // The proxy decides who this is: a session left from someone else never stands in
        match forward_auth::login(&state, &session, uid).await {
            Ok(forward_auth::Login::User(u, fresh)) => {
                if fresh {
                    rotate_csrf = Some(req.headers().clone());
                }
                auth = Auth::Session(*u);
            }
            Ok(forward_auth::Login::CodeOwed { fresh }) => {
                if fresh {
                    rotate_csrf = Some(req.headers().clone());
                }
            }
            Err(e) => {
                match e {
                    tabby_core::oauth::LoginError::Db(_) => tracing::error!("forward-auth login failed: {e}"),
                    _ => tracing::info!("forward-auth login refused: {e}"),
                }
                if session.user_id().is_some() {
                    session.flush();
                }
            }
        }
    } else if matches!(auth, Auth::Anonymous)
        && let Some(id) = session.user_id()
    {
        match user::Entity::find_by_id(id).one(&state.db).await {
            Ok(Some(u)) if u.is_active => auth = Auth::Session(u),
            Ok(_) => {}
            Err(e) => tracing::error!("session user lookup failed: {e}"),
        }
    }
    let is_token = matches!(auth, Auth::Token(_));
    if is_token {
        session.disable();
    }
    req.extensions_mut().insert(auth);
    let mut res = next.run(req).await;
    if is_token {
        res.headers_mut().remove(header::SET_COOKIE);
    }
    if let Some(headers) = rotate_csrf {
        // Replaces any token the handler set, so the browser gets one
        let prefix = format!("{}=", csrf::COOKIE);
        let kept: Vec<_> = res
            .headers()
            .get_all(header::SET_COOKIE)
            .iter()
            .filter(|v| !v.as_bytes().starts_with(prefix.as_bytes()))
            .cloned()
            .collect();
        res.headers_mut().remove(header::SET_COOKIE);
        for v in kept {
            res.headers_mut().append(header::SET_COOKIE, v);
        }
        csrf::rotate(&state.settings, &headers, &mut res);
    }
    res
}

fn is_unsafe(method: &Method) -> bool {
    !matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS | Method::TRACE)
}

/// Resolves the caller and, for a session on an unsafe method, enforces CSRF (DRF did both in `authenticate`).
impl FromRequestParts<AppState> for Auth {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Self::Rejection> {
        let auth = parts.extensions.get::<Auth>().cloned().unwrap_or(Auth::Anonymous);
        if matches!(auth, Auth::Session(_)) && is_unsafe(&parts.method) {
            csrf::check(parts, &state.settings)?;
        }
        Ok(auth)
    }
}

/// A signed-in caller; anonymous requests get DRF's 403.
pub struct CurrentUser(pub user::Model);

impl FromRequestParts<AppState> for CurrentUser {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Self::Rejection> {
        match Auth::from_request_parts(parts, state).await? {
            Auth::Token(u) | Auth::Session(u) => Ok(CurrentUser(u)),
            Auth::Anonymous => Err(ApiError::not_authenticated()),
        }
    }
}

impl FromRequestParts<AppState> for Session {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(parts: &mut Parts, _: &AppState) -> Result<Self, Self::Rejection> {
        Ok(parts.extensions.get::<Session>().cloned().unwrap_or_default())
    }
}
