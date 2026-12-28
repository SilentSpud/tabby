//! Login by a trusted proxy's user header (`FORWARD_AUTH_HEADER`), only from a `TRUSTED_PROXIES` peer.
use std::net::SocketAddr;

use axum::extract::{ConnectInfo, Request};
use sea_orm::EntityTrait;
use tabby_core::entities::user;
use tabby_core::oauth::{self, Identity, LoginError};

use crate::AppState;
use crate::api::mfa::Step;
use crate::session::Session;

/// Which proxy user the session was logged in for, so later requests skip the pipeline.
const SESSION_KEY: &str = "forward_auth_user";
/// `social_auth_usersocialauth.uid` is a varchar(255).
const UID_MAX: usize = 255;

/// Whether the request's socket peer is within `TRUSTED_PROXIES`.
pub fn peer_is_trusted(state: &AppState, req: &Request) -> bool {
    req.extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .is_some_and(|ConnectInfo(p)| state.settings.is_trusted_proxy(p.ip()))
}

/// The user the header names. Always removed from the request, so nothing downstream reads one a client sent.
pub fn take(state: &AppState, req: &mut Request) -> Option<String> {
    let name = state.settings.forward_auth_header.as_deref()?;
    let trusted = peer_is_trusted(state, req);
    let copies = req.headers().get_all(name).iter().count();
    let value = req.headers_mut().remove(name);
    if !trusted {
        if value.is_some() {
            tracing::debug!("ignored {name} from an untrusted peer");
        }
        return None;
    }
    // Two copies mean the proxy appended its own to a client's instead of replacing it
    if copies > 1 {
        tracing::warn!("ignored a repeated {name} header");
        return None;
    }
    let value = String::from_utf8(value?.as_bytes().to_vec()).ok()?;
    let value = value.trim();
    if value.is_empty() || value.len() > UID_MAX || value.chars().any(char::is_control) {
        tracing::warn!("ignored an unusable {name} header");
        return None;
    }
    Some(value.to_owned())
}

/// What the proxy's user header led to.
pub enum Login {
    /// `fresh` when the session changed hands.
    User(Box<user::Model>, bool),
    /// The user has two-step login on: nobody is logged in until the login page takes a code.
    CodeOwed { fresh: bool },
}

/// Logs the session in as `uid`'s user, creating it on first sight.
pub async fn login(state: &AppState, session: &Session, uid: &str) -> Result<Login, LoginError> {
    if session.get::<String>(SESSION_KEY).as_deref() == Some(uid) {
        if let Some(id) = session.user_id()
            && let Some(u) = user::Entity::find_by_id(id).one(&state.db).await?
            && u.is_active
        {
            return Ok(Login::User(Box::new(u), false));
        }
        // Still waiting for this uid's code: running the pipeline again would restart the wait on every request
        if session.user_id().is_none() && session.pending_mfa().is_some() {
            return Ok(Login::CodeOwed { fresh: false });
        }
    }
    // Never `current`: a proxy header names who is here, it doesn't link an account to whoever was
    let user = oauth::complete(&state.db, &Identity::forwarded(uid), None).await?;
    if !user.is_active {
        return Err(LoginError::Inactive);
    }
    let step = crate::api::mfa::login(state, session, &user, None).await.map_err(|e| match e {
        tabby_core::CoreError::Db(e) => LoginError::Db(e),
        other => LoginError::Provider(other.to_string()),
    })?;
    session.insert(SESSION_KEY, uid);
    Ok(match step {
        Step::LoggedIn => Login::User(Box::new(user), true),
        Step::CodeOwed => Login::CodeOwed { fresh: true },
    })
}
