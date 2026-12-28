//! `GET /api/1/shared-profiles`: the connection profiles the caller's roles give them. Anonymous visitors have the
//! default role, so its profiles are public.
use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use serde::Serialize;
use tabby_core::shared_profiles::{self, Options};

use crate::AppState;
use crate::auth::Auth;
use crate::error::ApiResult;

/// A Tabby profile; which role gives it is the administrators' business.
#[derive(Serialize)]
struct ProfileOut {
    id: String,
    #[serde(rename = "type")]
    kind: String,
    name: String,
    options: Options,
}

async fn list(State(state): State<AppState>, auth: Auth) -> ApiResult<Json<Vec<ProfileOut>>> {
    let profiles = shared_profiles::for_user(&state.db, auth.user()).await?;
    Ok(Json(
        profiles
            .into_iter()
            .map(|p| ProfileOut { id: shared_profiles::app_id(p.id), kind: p.kind, name: p.name, options: p.options })
            .collect(),
    ))
}

/// `GET /api/1/shared-profiles`: what the caller's roles share with them.
pub fn routes() -> Router<AppState> {
    Router::new().route("/api/1/shared-profiles", get(list))
}
