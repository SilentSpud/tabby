//! `POST /_sf/*`: the pages' calls, JSON arguments in and JSON out, each one a [`Backend`] method.
use std::sync::Arc;

use axum::extract::State;
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Extension, Json, Router};
use http::StatusCode;
use serde::Deserialize;
use serde_json::json;

use super::backend::{Backend, BackendError, Viewer};
use super::types::*;

impl BackendError {
    /// `status` as a [`StatusCode`]; 500 if it isn't a valid one.
    pub fn status(&self) -> StatusCode {
        StatusCode::from_u16(self.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR)
    }
}

impl IntoResponse for BackendError {
    fn into_response(self) -> Response {
        (self.status(), Json(json!({ "detail": self.message }))).into_response()
    }
}

/// `call!(method(arg: Type, ...))`: a handler taking `{"arg": ...}` that answers with what the method returns.
macro_rules! call {
    ($method:ident($($arg:ident: $ty:ty),*)) => {{
        #[derive(Deserialize)]
        struct Args {
            $($arg: $ty,)*
        }
        post(
            |State(backend): State<Arc<Backend>>,
             Extension(viewer): Extension<Viewer>,
             Json(Args { $($arg),* }): Json<Args>| async move {
                backend.$method(&viewer, $($arg),*).await.map(Json)
            },
        )
    }};
}

pub fn routes() -> Router<Arc<Backend>> {
    Router::new()
        .route("/session_state", call!(open_session()))
        .route("/login_state", call!(login_state()))
        .route("/select_config", call!(select_config(id: i64, version: Option<String>)))
        .route("/create_config", call!(create_config(version: Option<String>)))
        .route("/duplicate_config", call!(duplicate_config(id: i64)))
        .route("/delete_config", call!(delete_config(id: i64)))
        .route("/update_user", call!(update_user(update: UserUpdate)))
        .route("/regenerate_token", call!(regenerate_token()))
        .route("/disconnect_social", call!(disconnect_social(id: i64)))
        .route("/mfa_settings", call!(mfa_settings()))
        .route("/mfa_begin_totp", call!(mfa_begin_totp()))
        .route("/mfa_confirm_totp", call!(mfa_confirm_totp(code: String)))
        .route("/mfa_begin_email", call!(mfa_begin_email()))
        .route("/mfa_confirm_email", call!(mfa_confirm_email(code: String)))
        .route("/mfa_send_code", call!(mfa_send_code()))
        .route("/mfa_disable", call!(mfa_disable(step: String, method: String, code: String)))
        .route("/mfa_regenerate_recovery", call!(mfa_regenerate_recovery(method: String, code: String)))
        .nest("/admin", admin())
}

/// Staff only, checked in every backend method.
fn admin() -> Router<Arc<Backend>> {
    Router::new()
        .route("/me", call!(admin_me()))
        .route("/users", call!(admin_users(q: String, page: u32)))
        .route("/user", call!(admin_user(id: i64)))
        .route("/update_user", call!(admin_update_user(id: i64, patch: AdminUserPatch)))
        .route("/regenerate_token", call!(admin_regenerate_token(id: i64)))
        .route("/local_login", call!(admin_local_login()))
        .route("/create_user", call!(admin_create_user(username: String, email: String)))
        .route("/set_password", call!(admin_set_password(id: i64, password: String)))
        .route("/clear_password", call!(admin_clear_password(id: i64)))
        .route("/delete_user", call!(admin_delete_user(id: i64, confirm: String)))
        .route("/reset_mfa", call!(admin_reset_mfa(id: i64)))
        .route("/delete_social", call!(admin_delete_social(user_id: i64, social_id: i64)))
        .route("/delete_config", call!(admin_delete_config(id: i64)))
        .route("/roles", call!(admin_roles()))
        .route("/save_role", call!(admin_save_role(input: RoleInput)))
        .route("/delete_role", call!(admin_delete_role(id: i64)))
        .route("/add_rule", call!(admin_add_rule(role_id: i64, kind: String, params: String)))
        .route("/remove_rule", call!(admin_remove_rule(rule_id: i64)))
        .route("/preview_rule", call!(admin_preview_rule(kind: String, params: String)))
        .route("/grant", call!(admin_grant(role_id: i64, username: String)))
        .route("/revoke", call!(admin_revoke(role_id: i64, user_id: i64)))
        .route("/profiles", call!(admin_profiles()))
        .route("/save_profile", call!(admin_save_profile(input: SharedProfileInput)))
        .route("/delete_profile", call!(admin_delete_profile(id: i64)))
        .route("/duplicates", call!(admin_duplicates()))
        .route("/merge", call!(admin_merge(loser: i64, survivor: i64)))
        .route("/gateways", call!(admin_gateways()))
        .route("/save_gateway", call!(admin_save_gateway(input: GatewayInput)))
        .route("/delete_gateway", call!(admin_delete_gateway(id: i64)))
        .route("/probe_gateway", call!(admin_probe_gateway(id: i64)))
        .route("/audit", call!(admin_audit(actor: String, action: String, page: u32)))
}
