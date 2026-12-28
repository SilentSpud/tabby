//! `/api/1/*`. Each area owns one module and its `routes()`.
use axum::Router;

use crate::AppState;

pub mod auth;
pub mod configs;
pub mod gateways;
pub mod local_login;
pub mod mfa;
pub mod shared_profiles;
pub mod social;
pub mod user;
pub mod versions;

/// Every `/api/1` route.
pub fn routes() -> Router<AppState> {
    Router::new()
        .merge(auth::routes())
        .merge(social::routes())
        .merge(local_login::routes())
        .merge(mfa::routes())
        .merge(user::routes())
        .merge(configs::routes())
        .merge(versions::routes())
        .merge(gateways::routes())
        .merge(shared_profiles::routes())
}
