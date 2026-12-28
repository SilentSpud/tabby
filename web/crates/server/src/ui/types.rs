//! What the pages' calls send and receive (`webapp/src/page/types.ts` mirrors it). Shapes follow the REST API (plan §1.1) plus roles (§3.9); config
//! content is never among them (§4.3).
use serde::{Deserialize, Serialize};

/// `GET /api/1/user`, plus `is_staff`, `roles` and `connection_limit`, without `config_sync_token` (stored hashed).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct User {
    pub id: i64,
    pub username: String,
    pub active_config: Option<i64>,
    pub custom_connection_gateway: Option<String>,
    pub custom_connection_gateway_token: Option<String>,
    pub is_pro: bool,
    pub is_sponsor: bool,
    pub github_username: Option<String>,
    pub is_staff: bool,
    pub roles: Vec<String>,
    /// `None`: unlimited.
    pub connection_limit: Option<u32>,
}

/// A config without its content.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Config {
    pub id: i64,
    pub name: String,
    pub last_used_with_version: Option<String>,
    pub created_at: String,
    pub modified_at: String,
}

/// A Tabby app version this server offers.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Version {
    pub version: String,
    pub plugins: Vec<String>,
}

/// `GET /api/1/auth/providers`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Provider {
    pub id: String,
    pub name: String,
    pub icon: String,
    pub cls: String,
}

/// What `/login` offers: the providers and, with `LOCAL_LOGIN`, the form.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LoginState {
    pub providers: Vec<Provider>,
    pub local_login: bool,
    /// A first step passed and a code is owed.
    pub mfa: Option<MfaChallenge>,
}

/// Which codes the login waiting at the second step can use; recovery codes always can.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MfaChallenge {
    pub totp: bool,
    pub email: bool,
}

/// The viewer's two-step login, for the settings dialog.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MfaState {
    pub totp: bool,
    pub email: bool,
    pub recovery_left: u64,
    /// `SMTP_URL` is set and the account has an address.
    pub email_available: bool,
}

/// An authenticator to add; shown once.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TotpSetup {
    pub secret: String,
    pub otpauth_url: String,
    pub qr_svg: String,
}

/// A role that would raise the viewer's connection limit, for the upgrade dialog (F13).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoleOffer {
    pub name: String,
    pub max_connections: Option<u32>,
    pub upgrade_text: String,
    pub upgrade_url: Option<String>,
}

/// Everything the main view needs, in one round trip.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionState {
    pub user: Option<User>,
    pub configs: Vec<Config>,
    /// The one bundled app version, or none when the app wasn't built.
    pub versions: Vec<Version>,
    /// Applies to anonymous visitors too (the default role).
    pub connection_limit: Option<u32>,
    pub upgrade_offers: Vec<RoleOffer>,
    /// Whether a GitHub login exists, for "Connect a GitHub account".
    pub github_login: bool,
    /// The viewer's own logins, for Settings (B15).
    pub links: Vec<OwnLink>,
    /// The viewer can log in with a local password, so may drop their last provider link.
    pub password_login: bool,
}

/// One of the viewer's logins. Never carries `extra_data` (provider tokens live there).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct OwnLink {
    pub id: i64,
    pub provider: String,
    pub label: String,
}

/// Settings → Apply. `None` clears the field.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct UserUpdate {
    pub custom_connection_gateway: Option<String>,
    pub custom_connection_gateway_token: Option<String>,
}

// ----- admin zone (§3.7) -----

/// One page of a listing.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Page<T> {
    pub items: Vec<T>,
    /// 1-based.
    pub page: u32,
    pub pages: u32,
    pub total: u64,
}

/// A user row of the admin zone.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AdminUser {
    pub id: i64,
    pub username: String,
    pub email: String,
    pub is_active: bool,
    pub is_staff: bool,
    pub is_superuser: bool,
    pub force_pro: bool,
    /// RFC 3339.
    pub date_joined: String,
    pub last_login: Option<String>,
    pub config_count: u32,
}

/// A user's linked provider account.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SocialLink {
    pub id: i64,
    pub provider: String,
    pub uid: String,
    /// When the OIDC groups claim was last read, if this provider sends one.
    pub groups_refreshed_at: Option<String>,
}

/// Never carries content (§3.7).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AdminConfig {
    pub id: i64,
    pub name: String,
    pub size: u64,
    pub last_used_with_version: Option<String>,
    pub created_at: String,
    pub modified_at: String,
}

/// A role a user holds.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct EffectiveRole {
    pub role_id: i64,
    pub name: String,
    /// `None` is unlimited.
    pub max_connections: Option<u32>,
    /// "default", "manual grant", or the rule that matched, e.g. "github_sponsor #3".
    pub source: String,
}

/// The admin zone's view of one user.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AdminUserDetail {
    pub user: AdminUser,
    pub custom_connection_gateway: Option<String>,
    pub has_gateway_token: bool,
    pub social: Vec<SocialLink>,
    pub configs: Vec<AdminConfig>,
    pub roles: Vec<EffectiveRole>,
    /// `None` is unlimited.
    pub connection_limit: Option<u32>,
    /// Whether the user has a local login password; only shown when `local_login` is on.
    pub has_password: bool,
    pub local_login: bool,
    pub mfa_totp: bool,
    pub mfa_email: bool,
}

/// `PATCH users/<id>`: only the fields that are `Some` change.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AdminUserPatch {
    pub is_active: Option<bool>,
    pub is_staff: Option<bool>,
    pub is_superuser: Option<bool>,
    pub force_pro: Option<bool>,
    /// `Some(None)` clears the gateway and its token.
    #[serde(default, skip_serializing_if = "Option::is_none", with = "double_option")]
    pub custom_connection_gateway: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none", with = "double_option")]
    pub custom_connection_gateway_token: Option<Option<String>>,
}

/// `None` is a missing field and `Some(None)` a `null`; plain serde reads both as `None`.
mod double_option {
    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    pub fn serialize<S: Serializer, T: Serialize>(value: &Option<Option<T>>, s: S) -> Result<S::Ok, S::Error> {
        match value {
            Some(inner) => inner.serialize(s),
            None => s.serialize_none(),
        }
    }

    pub fn deserialize<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<Option<T>>, D::Error> {
        Option::<T>::deserialize(d).map(Some)
    }
}

/// A rule that gives a role.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoleRule {
    pub id: i64,
    /// `github_sponsor`, `oidc_group`, `staff`, `logged_in`.
    pub kind: String,
    pub params: serde_json::Value,
}

/// A role given by hand.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoleGrant {
    pub user_id: i64,
    pub username: String,
    pub granted_by: Option<String>,
    pub granted_at: String,
}

/// A role with its rules and manual grants.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Role {
    pub id: i64,
    pub name: String,
    pub description: String,
    /// `None` is unlimited.
    pub max_connections: Option<u32>,
    pub upgrade_text: String,
    pub upgrade_url: Option<String>,
    pub is_default: bool,
    pub rules: Vec<RoleRule>,
    pub grants: Vec<RoleGrant>,
}

/// Create (`id: None`) or edit a role's own fields.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoleInput {
    pub id: Option<i64>,
    pub name: String,
    pub description: String,
    pub max_connections: Option<u32>,
    pub upgrade_text: String,
    pub upgrade_url: Option<String>,
    pub is_default: bool,
}

/// A connection profile shared with `roles` (ids).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SharedProfile {
    pub id: i64,
    /// What another profile's `jumpHost` names it by.
    pub app_id: String,
    pub name: String,
    /// `ssh`, `telnet`, `websocket`.
    pub kind: String,
    pub options: serde_json::Map<String, serde_json::Value>,
    pub roles: Vec<i64>,
}

/// Create (`id: None`) or replace a shared profile.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct SharedProfileInput {
    pub id: Option<i64>,
    pub name: String,
    pub kind: String,
    pub options: serde_json::Map<String, serde_json::Value>,
    pub roles: Vec<i64>,
}

/// Two accounts that may be one person.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DuplicatePair {
    pub a: AdminUser,
    pub b: AdminUser,
    /// Readable, `; `-separated.
    pub reason: String,
}

/// What a merge moved.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MergeResult {
    pub survivor_id: i64,
    pub moved_configs: u32,
    pub moved_social: u32,
}

/// A shared connection gateway.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Gateway {
    pub id: i64,
    pub host: String,
    pub port: u16,
    /// The mTLS port this server asks for client tokens on.
    pub admin_port: u16,
    pub enabled: bool,
    pub secure: bool,
}

/// Add (`id: None`) or edit a gateway.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GatewayInput {
    pub id: Option<i64>,
    pub host: String,
    pub port: u16,
    pub admin_port: u16,
    pub enabled: bool,
    pub secure: bool,
}

/// Outcome of a gateway probe.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProbeResult {
    pub ok: bool,
    pub message: String,
    pub millis: u64,
}

/// One audit log row.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AuditEntry {
    pub id: i64,
    pub at: String,
    pub actor: Option<String>,
    /// `web` or `cli`.
    pub actor_kind: String,
    pub action: String,
    pub target_type: String,
    pub target_id: String,
    /// Field names and old/new flags; never tokens or content.
    pub detail: serde_json::Value,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_patch_tells_clearing_from_keeping() {
        let clear = AdminUserPatch {
            custom_connection_gateway: Some(None),
            custom_connection_gateway_token: Some(None),
            ..Default::default()
        };
        let keep = AdminUserPatch { is_active: Some(false), ..Default::default() };
        for patch in [clear, keep, AdminUserPatch::default()] {
            let json = serde_json::to_string(&patch).unwrap();
            assert_eq!(serde_json::from_str::<AdminUserPatch>(&json).unwrap(), patch, "{json}");
        }
        let set = AdminUserPatch { custom_connection_gateway: Some(Some("wss://gw".into())), ..Default::default() };
        let json = serde_json::to_value(&set).unwrap();
        assert_eq!(json["custom_connection_gateway"], "wss://gw");
        assert!(json.get("custom_connection_gateway_token").is_none());
    }
}
