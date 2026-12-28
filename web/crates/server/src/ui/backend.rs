//! Every server-side call the pages make, in one place, over the `tabby_core` services. The handlers in
//! `calls` only call these.
//!
//! Callers are identified by [`Viewer`], which the server builds from a **session** only (never a sync token),
//! so a leaked token can't drive the UI or the admin zone (plan §3.7, §4.3). Admin calls go through
//! [`audit::Actor::web`]; the admin services make the finer checks (superuser targets, self-demotion).
use std::collections::BTreeMap;
use std::sync::Arc;

use sea_orm::{ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter, TransactionTrait};
use serde_json::{Value, json};
use tabby_core::audit::{self, Actor, ActorKind, AuditFilter};
use tabby_core::config::Settings;
use tabby_core::configs::{self, ConfigInput, NAME_MAX};
use tabby_core::entities::user;
use tabby_core::roles::{self, Reason, RoleFields, RuleKind};
use tabby_core::users::{self, ProfileUpdate};
use tabby_core::util::drf_datetime;
use tabby_core::versions::AppVersion;
use tabby_core::{CoreError, admin, mfa, oauth, shared_profiles, sponsors};

use super::types::*;

/// The session's user id, inserted into request extensions by the server. `None`: anonymous or token-only.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Viewer {
    pub user_id: Option<i64>,
    /// The user whose login waits for a second step, when nobody is logged in yet.
    pub mfa_pending: Option<i64>,
}

/// A failed page call: an HTTP status and the message to show.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BackendError {
    pub status: u16,
    pub message: String,
}

impl BackendError {
    /// `status` is an HTTP status code.
    pub fn new(status: u16, message: impl Into<String>) -> Self {
        BackendError { status, message: message.into() }
    }
    fn not_logged_in() -> Self {
        Self::new(403, "Authentication credentials were not provided.")
    }
    fn not_found() -> Self {
        Self::new(404, "Not found.")
    }
}

impl From<CoreError> for BackendError {
    fn from(e: CoreError) -> Self {
        match e {
            CoreError::NotFound => Self::not_found(),
            CoreError::Forbidden => Self::new(403, "You do not have permission to perform this action."),
            // The UI shows one line; field names add nothing a person needs
            CoreError::Invalid(fields) => Self::new(400, fields.into_values().flatten().collect::<Vec<_>>().join(" ")),
            CoreError::Unavailable(m) => Self::new(503, m),
            CoreError::Conflict(code) => Self::new(409, conflict_text(code)),
            other => {
                tracing::error!("UI backend: {other}");
                Self::new(500, "Something went wrong on the server.")
            }
        }
    }
}

fn conflict_text(code: &str) -> &'static str {
    match code {
        "mfa_locked" => "Too many wrong codes. Try again later.",
        "code_recently_sent" => "A code was just sent. Wait a minute before asking for another.",
        "totp_enabled" => "An authenticator app is already set up.",
        "totp_not_started" => "Start adding the authenticator app again.",
        "email_not_enabled" => "Email codes aren't turned on.",
        "mfa_not_enabled" => "Two-step login isn't turned on.",
        _ => "That conflicts with a change made elsewhere. Reload and try again.",
    }
}

/// Result of a page call.
pub type BResult<T> = Result<T, BackendError>;

/// Rows per page in the admin listings.
pub const PAGE_SIZE: u64 = 50;

/// The pages' data layer: each method serves one `/_sf` call for a given [`Viewer`], checking it itself.
pub struct Backend {
    db: DatabaseConnection,
    settings: Arc<Settings>,
    /// The Tabby app this server serves, if it was built
    app: Option<AppVersion>,
}

impl Backend {
    /// `app` is the built Tabby app's version, if there is one.
    pub fn new(db: DatabaseConnection, settings: Arc<Settings>, app: Option<AppVersion>) -> Self {
        Backend { db, settings, app }
    }

    /// `APP_ORIGIN`, when the Tabby app is served from an origin of its own.
    pub fn app_origin(&self) -> Option<&str> {
        self.settings.app_origin.as_ref().map(|o| o.app.as_str())
    }

    /// The viewer's row, if they are logged in and still active.
    async fn viewer_user(&self, viewer: &Viewer) -> BResult<Option<user::Model>> {
        let Some(id) = viewer.user_id else { return Ok(None) };
        let u = user::Entity::find_by_id(id).one(&self.db).await.map_err(CoreError::from)?;
        Ok(u.filter(|u| u.is_active))
    }

    async fn logged_in(&self, viewer: &Viewer) -> BResult<user::Model> {
        self.viewer_user(viewer).await?.ok_or_else(BackendError::not_logged_in)
    }

    async fn actor(&self, viewer: &Viewer) -> BResult<(user::Model, Actor)> {
        let u = self.logged_in(viewer).await?;
        let actor = Actor::web(&u)?;
        Ok((u, actor))
    }

    async fn superuser(&self, viewer: &Viewer) -> BResult<(user::Model, Actor)> {
        let (u, actor) = self.actor(viewer).await?;
        actor.require_superuser().map_err(|_| BackendError::new(403, "This needs a superuser."))?;
        Ok((u, actor))
    }

    async fn public_user(&self, u: user::Model) -> BResult<User> {
        let s = sponsors::check(&self.db, &u).await?;
        Ok(User {
            id: u.id,
            username: u.username,
            active_config: u.active_config_id,
            custom_connection_gateway: u.custom_connection_gateway,
            custom_connection_gateway_token: u.custom_connection_gateway_token,
            is_pro: s.is_pro,
            is_sponsor: s.is_sponsor,
            github_username: s.github_username,
            is_staff: u.is_staff,
            roles: s.roles,
            connection_limit: s.connection_limit,
        })
    }

    async fn version_list(&self) -> BResult<Vec<Version>> {
        Ok(self.app.iter().map(|v| Version { version: v.version.clone(), plugins: v.plugins.clone() }).collect())
    }

    // ----- main view -----

    /// What `/` starts from. A signed-in user always has a config once a version exists.
    pub async fn open_session(&self, viewer: &Viewer) -> BResult<SessionState> {
        let mut state = self.session_state(viewer).await?;
        if state.user.is_some() && state.configs.is_empty() && !state.versions.is_empty() {
            let newest = state.versions.first().map(|v| v.version.clone());
            state.configs.push(self.create_config(viewer, newest).await?);
        }
        Ok(state)
    }

    /// `/_sf/login_state`: the sign-in choices, and any login waiting for its second step.
    pub async fn login_state(&self, viewer: &Viewer) -> BResult<LoginState> {
        Ok(LoginState {
            providers: self.providers(),
            local_login: self.settings.local_login,
            mfa: self.mfa_challenge(viewer).await?,
        })
    }

    /// Whether the viewer's session names an active user.
    pub async fn is_logged_in(&self, viewer: &Viewer) -> BResult<bool> {
        Ok(self.viewer_user(viewer).await?.is_some())
    }

    async fn session_state(&self, viewer: &Viewer) -> BResult<SessionState> {
        let user = self.viewer_user(viewer).await?;
        let versions = self.version_list().await?;
        let resolution = roles::resolve(&self.db, user.as_ref()).await?;
        let offers: Vec<RoleOffer> = roles::upgrade_options(&self.db, &resolution)
            .await?
            .into_iter()
            .map(|r| RoleOffer {
                name: r.name,
                max_connections: r.max_connections.map(|n| u32::try_from(n).unwrap_or(0)),
                upgrade_text: r.upgrade_text,
                upgrade_url: Some(r.upgrade_url).filter(|u| !u.trim().is_empty()),
            })
            .collect();
        let (configs, links) = match &user {
            Some(u) => (
                configs::list(&self.db, u.id).await?.into_iter().map(public_config).collect(),
                users::own_links(&self.db, u.id)
                    .await?
                    .into_iter()
                    .map(|l| OwnLink { id: l.id.into(), provider: l.provider, label: l.label })
                    .collect(),
            ),
            None => (vec![], vec![]),
        };
        let password_login = user.as_ref().is_some_and(|u| users::password_login(u, self.settings.local_login));
        let user = match user {
            Some(u) => Some(self.public_user(u).await?),
            None => None,
        };
        let limit = resolution.connection_limit;
        Ok(SessionState {
            user,
            configs,
            versions,
            connection_limit: limit,
            upgrade_offers: raising_offers(limit, &offers),
            github_login: oauth::providers(&self.settings).iter().any(|p| p.id == oauth::Backend::Github.name()),
            links,
            password_login,
        })
    }

    /// The challenge a pending login shows, unless its user is gone or disabled meanwhile.
    async fn mfa_challenge(&self, viewer: &Viewer) -> BResult<Option<MfaChallenge>> {
        let Some(id) = viewer.mfa_pending.filter(|_| viewer.user_id.is_none()) else { return Ok(None) };
        let s = mfa::status(&self.db, id).await?;
        Ok(s.enabled().then_some(MfaChallenge { totp: s.totp, email: s.email }))
    }

    /// `/_sf/mfa_settings`: the viewer's two-step state. Needs a login.
    pub async fn mfa_settings(&self, viewer: &Viewer) -> BResult<MfaState> {
        let u = self.logged_in(viewer).await?;
        let s = mfa::status(&self.db, u.id).await?;
        Ok(MfaState {
            totp: s.totp,
            email: s.email,
            recovery_left: s.recovery_left,
            email_available: self.settings.smtp.is_some() && !u.email.trim().is_empty(),
        })
    }

    /// `/_sf/mfa_begin_totp`: a new authenticator secret, pending its first code. Needs a login.
    pub async fn mfa_begin_totp(&self, viewer: &Viewer) -> BResult<TotpSetup> {
        let u = self.logged_in(viewer).await?;
        let s = mfa::begin_totp(&self.db, &self.settings, &u).await?;
        Ok(TotpSetup { secret: s.secret, otpauth_url: s.otpauth_url, qr_svg: s.qr_svg })
    }

    /// Fresh recovery codes when this was the first second step.
    pub async fn mfa_confirm_totp(&self, viewer: &Viewer, code: String) -> BResult<Option<Vec<String>>> {
        let u = self.logged_in(viewer).await?;
        Ok(mfa::confirm_totp(&self.db, &self.settings, &u, &code).await?)
    }

    /// `/_sf/mfa_begin_email`: mails the code that turns email codes on. Needs a login.
    pub async fn mfa_begin_email(&self, viewer: &Viewer) -> BResult<()> {
        let u = self.logged_in(viewer).await?;
        Ok(mfa::begin_email(&self.db, &self.settings, &u).await?)
    }

    /// `/_sf/mfa_confirm_email`: turns email codes on; returns recovery codes if any were issued.
    pub async fn mfa_confirm_email(&self, viewer: &Viewer, code: String) -> BResult<Option<Vec<String>>> {
        let u = self.logged_in(viewer).await?;
        Ok(mfa::confirm_email(&self.db, &self.settings, &u, &code).await?)
    }

    /// Mails a code for `mfa_reauth`, to a user with email codes on.
    pub async fn mfa_send_code(&self, viewer: &Viewer) -> BResult<()> {
        let u = self.logged_in(viewer).await?;
        Ok(mfa::send_code(&self.db, &self.settings, &u).await?)
    }

    /// Turning a step off, or replacing recovery codes, takes a current code: a session left open isn't enough.
    async fn mfa_reauth(&self, viewer: &Viewer, method: &str, code: &str) -> BResult<user::Model> {
        let u = self.logged_in(viewer).await?;
        let method = match method {
            "totp" => mfa::Method::Totp,
            "email" => mfa::Method::Email,
            "recovery" => mfa::Method::Recovery,
            _ => return Err(BackendError::new(400, "Unknown kind of code.")),
        };
        if !mfa::verify(&self.db, &self.settings, &u, method, code.trim()).await? {
            return Err(BackendError::new(400, "That code doesn't match."));
        }
        Ok(u)
    }

    /// `/_sf/mfa_disable`: turns off `step` (`totp` or `email`), given a current code of kind `method`.
    pub async fn mfa_disable(&self, viewer: &Viewer, step: String, method: String, code: String) -> BResult<MfaState> {
        let u = self.mfa_reauth(viewer, &method, &code).await?;
        match step.as_str() {
            "totp" => mfa::disable_totp(&self.db, u.id).await?,
            "email" => mfa::disable_email(&self.db, u.id).await?,
            _ => return Err(BackendError::new(400, "Unknown step.")),
        }
        self.mfa_settings(viewer).await
    }

    /// `/_sf/mfa_regenerate_recovery`: replaces the recovery codes, given a current code.
    pub async fn mfa_regenerate_recovery(&self, viewer: &Viewer, method: String, code: String) -> BResult<Vec<String>> {
        let u = self.mfa_reauth(viewer, &method, &code).await?;
        Ok(mfa::regenerate_recovery(&self.db, u.id).await?)
    }

    /// `/_sf/admin/reset_mfa`: turns two-step login off for user `id`. Staff only.
    pub async fn admin_reset_mfa(&self, viewer: &Viewer, id: i64) -> BResult<()> {
        let (_, actor) = self.actor(viewer).await?;
        Ok(admin::reset_mfa(&self.db, &actor, id).await?)
    }

    fn providers(&self) -> Vec<Provider> {
        oauth::providers(&self.settings)
            .into_iter()
            .map(|p| Provider { id: p.id.into(), name: p.name, icon: p.icon.into(), cls: p.cls.into() })
            .collect()
    }

    /// Makes `id` the active config and records the version it now runs with, in one transaction.
    pub async fn select_config(&self, viewer: &Viewer, id: i64, version: Option<String>) -> BResult<Config> {
        let u = self.logged_in(viewer).await?;
        let txn = self.db.begin().await.map_err(CoreError::from)?;
        let c = match version {
            Some(v) => {
                let input = ConfigInput { last_used_with_version: Some(Some(v)), ..Default::default() };
                configs::update(&txn, u.id, id, input, None).await?
            }
            None => configs::get(&txn, u.id, id).await?,
        };
        if u.active_config_id != Some(id) {
            users::update_profile(&txn, u, ProfileUpdate { active_config: Some(Some(id)), ..Default::default() })
                .await?;
        }
        txn.commit().await.map_err(CoreError::from)?;
        Ok(public_config(c))
    }

    /// `/_sf/create_config`: a new, empty config for the viewer.
    pub async fn create_config(&self, viewer: &Viewer, version: Option<String>) -> BResult<Config> {
        let u = self.logged_in(viewer).await?;
        let input = ConfigInput { last_used_with_version: Some(version), ..Default::default() };
        Ok(public_config(configs::create(&self.db, u.id, input).await?))
    }

    /// Copies name, version and content server-side, so content never passes through the page (§4.3).
    pub async fn duplicate_config(&self, viewer: &Viewer, id: i64) -> BResult<Config> {
        let u = self.logged_in(viewer).await?;
        let src = configs::get(&self.db, u.id, id).await?;
        let input = ConfigInput {
            name: Some(format!("{} (copy)", src.name).chars().take(NAME_MAX).collect()),
            content: Some(src.content),
            last_used_with_version: Some(src.last_used_with_version),
        };
        Ok(public_config(configs::create(&self.db, u.id, input).await?))
    }

    /// `/_sf/delete_config`: deletes one of the viewer's configs.
    pub async fn delete_config(&self, viewer: &Viewer, id: i64) -> BResult<()> {
        let u = self.logged_in(viewer).await?;
        Ok(configs::delete(&self.db, u.id, id).await?)
    }

    /// Writes only the custom gateway pair (B5: the sync token is not writable here).
    pub async fn update_user(&self, viewer: &Viewer, update: UserUpdate) -> BResult<User> {
        let u = self.logged_in(viewer).await?;
        let update = ProfileUpdate {
            active_config: None,
            custom_connection_gateway: Some(update.custom_connection_gateway),
            custom_connection_gateway_token: Some(update.custom_connection_gateway_token),
        };
        let u = users::update_profile(&self.db, u, update).await?;
        self.public_user(u).await
    }

    /// `/_sf/regenerate_token`: a new sync token, returned only here; the old one stops working.
    pub async fn regenerate_token(&self, viewer: &Viewer) -> BResult<String> {
        let u = self.logged_in(viewer).await?;
        Ok(users::regenerate_sync_token(&self.db, u).await?.1)
    }

    /// Removes one of the viewer's own logins; never the last, unless a local password remains (B15).
    pub async fn disconnect_social(&self, viewer: &Viewer, id: i64) -> BResult<Vec<OwnLink>> {
        let u = self.logged_in(viewer).await?;
        let id = i32::try_from(id).map_err(|_| BackendError::not_found())?;
        users::unlink_own(&self.db, u.id, id, self.settings.local_login).await?;
        Ok(users::own_links(&self.db, u.id)
            .await?
            .into_iter()
            .map(|l| OwnLink { id: l.id.into(), provider: l.provider, label: l.label })
            .collect())
    }

    // ----- admin zone -----

    /// The staff member behind an admin call, or 403.
    pub async fn admin_me(&self, viewer: &Viewer) -> BResult<AdminUser> {
        let (u, _) = self.actor(viewer).await?;
        Ok(admin_user(admin::get_user(&self.db, u.id).await?.summary))
    }

    /// `/_sf/admin/users`: [`PAGE_SIZE`] users matching `q`, by id; `page` starts at 1. Staff only.
    pub async fn admin_users(&self, viewer: &Viewer, q: String, page: u32) -> BResult<Page<AdminUser>> {
        self.actor(viewer).await?;
        let q = Some(q.trim().to_owned()).filter(|q| !q.is_empty());
        let filter = admin::UserFilter { q, ..Default::default() };
        let p = admin::list_users(&self.db, &filter, admin::PageRequest::new(page.into(), PAGE_SIZE)).await?;
        Ok(page_of(p, admin_user))
    }

    /// `/_sf/admin/user`: one user in full. Staff only.
    pub async fn admin_user(&self, viewer: &Viewer, id: i64) -> BResult<AdminUserDetail> {
        self.actor(viewer).await?;
        let d = admin::get_user(&self.db, id).await?;
        let model = user::Entity::find_by_id(id).one(&self.db).await.map_err(CoreError::from)?;
        let resolution = roles::resolve(&self.db, model.as_ref()).await?;
        Ok(AdminUserDetail {
            user: admin_user(d.summary),
            has_password: model.as_ref().is_some_and(|m| tabby_core::passwords::is_usable(&m.password)),
            local_login: self.settings.local_login,
            mfa_totp: d.mfa.totp,
            mfa_email: d.mfa.email,
            custom_connection_gateway: d.custom_connection_gateway,
            has_gateway_token: d.has_custom_gateway_token,
            social: d
                .social
                .into_iter()
                .map(|s| SocialLink { id: s.id.into(), provider: s.provider, uid: s.uid, groups_refreshed_at: None })
                .collect(),
            configs: d
                .configs
                .into_iter()
                .map(|c| AdminConfig {
                    id: c.id,
                    name: c.name,
                    size: c.size,
                    last_used_with_version: c.last_used_with_version,
                    created_at: drf_datetime(&c.created_at),
                    modified_at: drf_datetime(&c.modified_at),
                })
                .collect(),
            roles: resolution
                .roles
                .into_iter()
                .map(|r| EffectiveRole {
                    role_id: r.role.id,
                    name: r.role.name,
                    max_connections: limit_of(r.role.max_connections),
                    source: r.reasons.iter().map(reason_text).collect::<Vec<_>>().join(", "),
                })
                .collect(),
            connection_limit: resolution.connection_limit,
        })
    }

    /// `/_sf/admin/update_user`: staff only; changing staff or superuser flags takes a superuser.
    pub async fn admin_update_user(&self, viewer: &Viewer, id: i64, patch: AdminUserPatch) -> BResult<AdminUser> {
        let (_, actor) = self.actor(viewer).await?;
        let patch = admin::UserPatch {
            is_active: patch.is_active,
            is_staff: patch.is_staff,
            is_superuser: patch.is_superuser,
            force_pro: patch.force_pro,
            custom_connection_gateway: patch.custom_connection_gateway,
            custom_connection_gateway_token: patch.custom_connection_gateway_token,
        };
        Ok(admin_user(admin::update_user(&self.db, &actor, id, patch).await?))
    }

    /// `/_sf/admin/local_login`: whether local login is on. Staff only.
    pub async fn admin_local_login(&self, viewer: &Viewer) -> BResult<bool> {
        self.actor(viewer).await?;
        Ok(self.settings.local_login)
    }

    /// The admin zone manages passwords only while they can be used; the CLI can prepare them beforehand.
    fn local_login_on(&self) -> BResult<()> {
        if self.settings.local_login { Ok(()) } else { Err(BackendError::new(400, "Local login is turned off.")) }
    }

    /// `/_sf/admin/create_user`: a local account without a password. Staff only, with local login on.
    pub async fn admin_create_user(&self, viewer: &Viewer, username: String, email: String) -> BResult<AdminUser> {
        self.local_login_on()?;
        let (_, actor) = self.actor(viewer).await?;
        Ok(admin_user(admin::create_local_user(&self.db, &actor, &username, &email).await?))
    }

    /// `/_sf/admin/set_password`: staff only, with local login on.
    pub async fn admin_set_password(&self, viewer: &Viewer, id: i64, password: String) -> BResult<()> {
        self.local_login_on()?;
        let (_, actor) = self.actor(viewer).await?;
        Ok(admin::set_password(&self.db, &actor, id, &password).await?)
    }

    /// `/_sf/admin/clear_password`: leaves the user only provider logins. Staff only.
    pub async fn admin_clear_password(&self, viewer: &Viewer, id: i64) -> BResult<()> {
        let (_, actor) = self.actor(viewer).await?;
        Ok(admin::clear_password(&self.db, &actor, id).await?)
    }

    /// `/_sf/admin/regenerate_token`: a new sync token for user `id`, returned only here. Staff only.
    pub async fn admin_regenerate_token(&self, viewer: &Viewer, id: i64) -> BResult<String> {
        let (_, actor) = self.actor(viewer).await?;
        Ok(admin::regenerate_token(&self.db, &actor, id).await?)
    }

    /// `confirm` must equal the username.
    pub async fn admin_delete_user(&self, viewer: &Viewer, id: i64, confirm: String) -> BResult<()> {
        let (_, actor) = self.actor(viewer).await?;
        let target = user::Entity::find_by_id(id)
            .one(&self.db)
            .await
            .map_err(CoreError::from)?
            .ok_or_else(BackendError::not_found)?;
        if target.username != confirm {
            return Err(BackendError::new(400, "Type the username to confirm."));
        }
        Ok(admin::delete_user(&self.db, &actor, id).await?)
    }

    /// Refused when it's the user's last way to log in (a local password counts while `LOCAL_LOGIN` is on).
    pub async fn admin_delete_social(&self, viewer: &Viewer, user_id: i64, social_id: i64) -> BResult<()> {
        let (_, actor) = self.actor(viewer).await?;
        let social_id = i32::try_from(social_id).map_err(|_| BackendError::not_found())?;
        Ok(admin::unlink_social(&self.db, &actor, user_id, social_id, self.settings.local_login).await?)
    }

    /// `/_sf/admin/delete_config`: deletes anyone's config. Staff only.
    pub async fn admin_delete_config(&self, viewer: &Viewer, id: i64) -> BResult<()> {
        let (_, actor) = self.actor(viewer).await?;
        Ok(admin::delete_config(&self.db, &actor, id).await?)
    }

    /// `/_sf/admin/roles`: every role with its rules and grants. Staff only.
    pub async fn admin_roles(&self, viewer: &Viewer) -> BResult<Vec<Role>> {
        self.actor(viewer).await?;
        let infos = roles::list(&self.db).await?;
        let grants = roles::grant::Entity::find().all(&self.db).await.map_err(CoreError::from)?;
        let ids: Vec<i64> = grants.iter().map(|g| g.user_id).collect();
        let names: BTreeMap<i64, String> = user::Entity::find()
            .filter(user::Column::Id.is_in(ids))
            .all(&self.db)
            .await
            .map_err(CoreError::from)?
            .into_iter()
            .map(|u| (u.id, u.username))
            .collect();
        Ok(infos
            .into_iter()
            .map(|info| {
                let grants = grants
                    .iter()
                    .filter(|g| g.role_id == info.role.id)
                    .map(|g| RoleGrant {
                        user_id: g.user_id,
                        username: names.get(&g.user_id).cloned().unwrap_or_default(),
                        granted_by: Some(g.granted_by.clone()).filter(|b| !b.is_empty()),
                        granted_at: drf_datetime(&g.granted_at),
                    })
                    .collect();
                role_of(info.role, info.rules.into_iter().map(role_rule).collect(), grants)
            })
            .collect())
    }

    async fn role(&self, viewer: &Viewer, id: i64) -> BResult<Role> {
        self.admin_roles(viewer).await?.into_iter().find(|r| r.id == id).ok_or_else(BackendError::not_found)
    }

    /// Superuser only; exactly one default.
    pub async fn admin_save_role(&self, viewer: &Viewer, input: RoleInput) -> BResult<Role> {
        let (_, actor) = self.superuser(viewer).await?;
        let fields = RoleFields {
            name: input.name,
            description: input.description,
            max_connections: input.max_connections,
            upgrade_text: input.upgrade_text,
            upgrade_url: input.upgrade_url.unwrap_or_default(),
            is_default: input.is_default,
        };
        let model = match input.id {
            Some(id) => admin::edit_role(&self.db, &actor, id, fields).await?,
            None => admin::add_role(&self.db, &actor, fields).await?,
        };
        self.role(viewer, model.id).await
    }

    /// `/_sf/admin/delete_role`: superuser only.
    pub async fn admin_delete_role(&self, viewer: &Viewer, id: i64) -> BResult<()> {
        let (_, actor) = self.superuser(viewer).await?;
        admin::remove_role(&self.db, &actor, id).await?;
        Ok(())
    }

    /// `params` is JSON as typed in the form.
    pub async fn admin_add_rule(
        &self,
        viewer: &Viewer,
        role_id: i64,
        kind: String,
        params: String,
    ) -> BResult<RoleRule> {
        let (_, actor) = self.superuser(viewer).await?;
        let kind = rule_kind(&kind, &params)?;
        Ok(role_rule(admin::add_role_rule(&self.db, &actor, role_id, kind).await?))
    }

    /// `/_sf/admin/remove_rule`: superuser only.
    pub async fn admin_remove_rule(&self, viewer: &Viewer, rule_id: i64) -> BResult<()> {
        let (_, actor) = self.superuser(viewer).await?;
        admin::remove_role_rule(&self.db, &actor, rule_id).await?;
        Ok(())
    }

    /// Usernames the rule would match, before saving it.
    pub async fn admin_preview_rule(&self, viewer: &Viewer, kind: String, params: String) -> BResult<Vec<String>> {
        self.actor(viewer).await?;
        let kind = rule_kind(&kind, &params)?;
        let users = roles::preview(&self.db, sponsors::Sponsors::shared(), &kind).await?;
        Ok(users.into_iter().map(|u| u.username).collect())
    }

    /// `/_sf/admin/grant`: gives `username` a role by hand; 400 if already held that way. Staff only.
    pub async fn admin_grant(&self, viewer: &Viewer, role_id: i64, username: String) -> BResult<RoleGrant> {
        // Staff may grant, as they could set force_pro; defining roles stays with superusers
        let (me, actor) = self.actor(viewer).await?;
        let target = admin::find_user(&self.db, username.trim()).await?;
        if !admin::grant_role(&self.db, &actor, target.id, role_id).await? {
            return Err(BackendError::new(400, format!("{} already has this role by hand.", target.username)));
        }
        Ok(RoleGrant {
            user_id: target.id,
            username: target.username,
            granted_by: Some(me.username),
            granted_at: drf_datetime(&tabby_core::util::now()),
        })
    }

    /// `/_sf/admin/revoke`: removes a manual grant, 404 if there is none. Staff only.
    pub async fn admin_revoke(&self, viewer: &Viewer, role_id: i64, user_id: i64) -> BResult<()> {
        let (_, actor) = self.actor(viewer).await?;
        if !admin::revoke_role(&self.db, &actor, user_id, role_id).await? {
            return Err(BackendError::not_found());
        }
        Ok(())
    }

    /// `/_sf/admin/profiles`: every shared profile. Staff only.
    pub async fn admin_profiles(&self, viewer: &Viewer) -> BResult<Vec<SharedProfile>> {
        self.actor(viewer).await?;
        Ok(admin::list_profiles(&self.db).await?.into_iter().map(shared_profile).collect())
    }

    /// `/_sf/admin/save_profile`: creates (no `id`) or replaces a shared profile. Superuser only.
    pub async fn admin_save_profile(&self, viewer: &Viewer, input: SharedProfileInput) -> BResult<SharedProfile> {
        let (_, actor) = self.superuser(viewer).await?;
        let fields = shared_profiles::ProfileFields {
            name: input.name,
            kind: input.kind,
            options: input.options,
            roles: input.roles.into_iter().collect(),
        };
        let saved = match input.id {
            Some(id) => admin::edit_profile(&self.db, &actor, id, fields).await?,
            None => admin::add_profile(&self.db, &actor, fields).await?,
        };
        Ok(shared_profile(saved))
    }

    /// `/_sf/admin/delete_profile`: superuser only.
    pub async fn admin_delete_profile(&self, viewer: &Viewer, id: i64) -> BResult<()> {
        let (_, actor) = self.superuser(viewer).await?;
        admin::remove_profile(&self.db, &actor, id).await?;
        Ok(())
    }

    /// `/_sf/admin/duplicates`: candidate duplicate accounts. Staff only.
    pub async fn admin_duplicates(&self, viewer: &Viewer) -> BResult<Vec<DuplicatePair>> {
        self.actor(viewer).await?;
        Ok(admin::find_duplicates(&self.db)
            .await?
            .into_iter()
            .map(|p| DuplicatePair {
                reason: p
                    .reasons
                    .iter()
                    .map(|r| match r {
                        admin::DuplicateReason::SameEmail { email } => format!("same email {email}"),
                        admin::DuplicateReason::SameNameSameProvider { name, provider } => {
                            format!("same name \"{name}\" on {provider}")
                        }
                    })
                    .collect::<Vec<_>>()
                    .join("; "),
                a: admin_user(p.a),
                b: admin_user(p.b),
            })
            .collect())
    }

    /// `/_sf/admin/merge`: moves `loser`'s configs and links to `survivor` and deletes `loser`. Staff only.
    pub async fn admin_merge(&self, viewer: &Viewer, loser: i64, survivor: i64) -> BResult<MergeResult> {
        let (_, actor) = self.actor(viewer).await?;
        let r = admin::merge_users(&self.db, &actor, loser, survivor, false).await?;
        Ok(MergeResult {
            survivor_id: r.survivor.id,
            moved_configs: r.configs_moved.len() as u32,
            moved_social: r.social_links_moved.len() as u32,
        })
    }

    /// `/_sf/admin/gateways`: the shared gateways. Staff only.
    pub async fn admin_gateways(&self, viewer: &Viewer) -> BResult<Vec<Gateway>> {
        self.actor(viewer).await?;
        Ok(admin::list_gateways(&self.db).await?.into_iter().map(gateway_of).collect())
    }

    /// `/_sf/admin/save_gateway`: adds (no `id`) or edits a gateway. Staff only.
    pub async fn admin_save_gateway(&self, viewer: &Viewer, input: GatewayInput) -> BResult<Gateway> {
        let (_, actor) = self.actor(viewer).await?;
        let info = match input.id {
            Some(id) => {
                let patch = admin::GatewayPatch {
                    host: Some(input.host),
                    port: Some(input.port.into()),
                    admin_port: Some(input.admin_port.into()),
                    secure: Some(input.secure),
                    enabled: Some(input.enabled),
                };
                admin::edit_gateway(&self.db, &actor, id, patch).await?
            }
            None => {
                let new = admin::NewGateway {
                    host: input.host,
                    port: input.port.into(),
                    admin_port: input.admin_port.into(),
                    secure: input.secure,
                    enabled: input.enabled,
                };
                admin::add_gateway(&self.db, &actor, new).await?
            }
        };
        Ok(gateway_of(info))
    }

    /// `/_sf/admin/delete_gateway`: staff only.
    pub async fn admin_delete_gateway(&self, viewer: &Viewer, id: i64) -> BResult<()> {
        let (_, actor) = self.actor(viewer).await?;
        Ok(admin::remove_gateway(&self.db, &actor, id).await?)
    }

    /// `/_sf/admin/probe_gateway`: tries the gateway's admin port; failure is in the result. Staff only.
    pub async fn admin_probe_gateway(&self, viewer: &Viewer, id: i64) -> BResult<ProbeResult> {
        let (_, actor) = self.actor(viewer).await?;
        let r = admin::probe_gateway(&self.db, &actor, &self.settings.gateway_tls, id).await?;
        let message = if r.ok { "Reachable".to_owned() } else { r.error.unwrap_or_default() };
        Ok(ProbeResult { ok: r.ok, message, millis: r.millis })
    }

    /// Newest first. `actor` is a username or `cli`; `action` an exact name or a prefix ending in `.`.
    pub async fn admin_audit(
        &self,
        viewer: &Viewer,
        actor: String,
        action: String,
        page: u32,
    ) -> BResult<Page<AuditEntry>> {
        self.actor(viewer).await?;
        let mut filter =
            AuditFilter { action: Some(action.trim().to_owned()).filter(|a| !a.is_empty()), ..Default::default() };
        match actor.trim() {
            "" => {}
            "cli" => filter.actor_kind = Some(ActorKind::Cli),
            name => match admin::find_user(&self.db, name).await {
                Ok(u) => filter.actor_id = Some(u.id),
                Err(CoreError::NotFound) => return Ok(Page { items: vec![], page: 1, pages: 1, total: 0 }),
                Err(e) => return Err(e.into()),
            },
        }
        let p = audit::list(&self.db, &filter, admin::PageRequest::new(page.into(), PAGE_SIZE)).await?;
        Ok(page_of(p, |e| AuditEntry {
            id: e.id,
            at: drf_datetime(&e.at),
            actor: e.actor_name.or_else(|| (e.actor_kind == "cli").then(|| "cli".to_owned())),
            actor_kind: e.actor_kind,
            action: e.action,
            target_type: e.target_type,
            target_id: e.target_id.unwrap_or_default(),
            detail: e.detail,
        }))
    }
}

fn public_config(c: tabby_core::entities::config::Model) -> Config {
    Config {
        id: c.id,
        name: c.name,
        last_used_with_version: c.last_used_with_version,
        created_at: drf_datetime(&c.created_at),
        modified_at: drf_datetime(&c.modified_at),
    }
}

fn admin_user(s: admin::UserSummary) -> AdminUser {
    AdminUser {
        id: s.id,
        username: s.username,
        email: s.email,
        is_active: s.is_active,
        is_staff: s.is_staff,
        is_superuser: s.is_superuser,
        force_pro: s.force_pro,
        date_joined: drf_datetime(&s.date_joined),
        last_login: s.last_login.as_ref().map(drf_datetime),
        config_count: s.configs as u32,
    }
}

fn page_of<T, U>(p: admin::Page<T>, f: impl FnMut(T) -> U) -> Page<U> {
    let pages = p.pages().max(1) as u32;
    Page { page: p.page as u32, pages, total: p.total, items: p.items.into_iter().map(f).collect() }
}

/// Roles that would raise `current` (F13); none when it's already unlimited.
fn raising_offers(current: Option<u32>, offers: &[RoleOffer]) -> Vec<RoleOffer> {
    let Some(current) = current else {
        return Vec::new();
    };
    offers.iter().filter(|o| o.max_connections.is_none_or(|m| m > current)).cloned().collect()
}

fn limit_of(n: Option<i32>) -> Option<u32> {
    n.map(|n| u32::try_from(n).unwrap_or(0))
}

fn reason_text(r: &Reason) -> String {
    match r {
        Reason::Default => "default".into(),
        Reason::Rule(rule) => format!("{} #{}", rule.kind.name(), rule.id),
        Reason::Grant { .. } => "manual grant".into(),
    }
}

/// The rule's parameters as the form shows them: its JSON without the `kind` tag.
fn role_rule(r: roles::Rule) -> RoleRule {
    let mut params = serde_json::to_value(&r.kind).unwrap_or(Value::Null);
    if let Some(o) = params.as_object_mut() {
        o.remove("kind");
    }
    RoleRule { id: r.id, kind: r.kind.name().into(), params }
}

fn shared_profile(p: shared_profiles::SharedProfile) -> SharedProfile {
    SharedProfile {
        id: p.id,
        app_id: shared_profiles::app_id(p.id),
        name: p.name,
        kind: p.kind,
        options: p.options,
        roles: p.roles.into_iter().collect(),
    }
}

fn rule_kind(kind: &str, params: &str) -> BResult<RuleKind> {
    let mut v: Value = if params.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(params)
            .map_err(|e| BackendError::new(400, format!("Parameters aren't valid JSON: {e}")))?
    };
    let o = v.as_object_mut().ok_or_else(|| BackendError::new(400, "Parameters must be a JSON object."))?;
    o.insert("kind".into(), Value::String(kind.trim().to_owned()));
    serde_json::from_value(v).map_err(|e| BackendError::new(400, format!("Parameters don't fit {kind}: {e}")))
}

fn role_of(r: roles::role::Model, rules: Vec<RoleRule>, grants: Vec<RoleGrant>) -> Role {
    Role {
        id: r.id,
        name: r.name,
        description: r.description,
        max_connections: limit_of(r.max_connections),
        upgrade_text: r.upgrade_text,
        upgrade_url: Some(r.upgrade_url).filter(|u| !u.trim().is_empty()),
        is_default: r.is_default,
        rules,
        grants,
    }
}

fn gateway_of(g: admin::GatewayInfo) -> Gateway {
    Gateway {
        id: g.id,
        host: g.host,
        port: u16::try_from(g.port).unwrap_or(0),
        admin_port: u16::try_from(g.admin_port).unwrap_or(0),
        enabled: g.enabled,
        secure: g.secure,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rule_kind_takes_form_json() {
        let k = rule_kind("github_sponsor", r#"{"accounts":["Eugeny"],"min_monthly_usd":5}"#).unwrap();
        assert_eq!(k, RuleKind::GithubSponsor { accounts: vec!["Eugeny".into()], min_monthly_usd: 5 });
        assert_eq!(rule_kind("staff", "").unwrap(), RuleKind::Staff);
        assert_eq!(rule_kind("staff", "[]").unwrap_err().status, 400);
        assert_eq!(rule_kind("oidc_group", "{}").unwrap_err().status, 400);
    }

    #[test]
    fn f13_offers_only_roles_that_raise_the_limit() {
        let offer = |n: &str, m| RoleOffer {
            name: n.into(),
            max_connections: m,
            upgrade_text: String::new(),
            upgrade_url: None,
        };
        let offers = [offer("same", Some(3)), offer("more", Some(10)), offer("unlimited", None)];
        let names: Vec<_> = raising_offers(Some(3), &offers).into_iter().map(|o| o.name).collect();
        assert_eq!(names, ["more", "unlimited"]);
        assert!(raising_offers(None, &offers).is_empty());
    }

    #[test]
    fn role_rule_drops_the_tag() {
        let r = role_rule(roles::Rule {
            id: 3,
            role_id: 1,
            kind: RuleKind::OidcGroup { provider: "oidc".into(), group: "ops".into() },
        });
        assert_eq!(r.kind, "oidc_group");
        assert_eq!(r.params, json!({"provider": "oidc", "group": "ops"}));
    }

    #[test]
    fn core_errors_keep_their_status_and_hide_internals() {
        assert_eq!(BackendError::from(CoreError::NotFound).status, 404);
        assert_eq!(BackendError::from(CoreError::Forbidden).status, 403);
        let e = BackendError::from(CoreError::field("social", "This is your last way to log in."));
        assert_eq!((e.status, e.message.as_str()), (400, "This is your last way to log in."));
        let e = BackendError::from(CoreError::Other(anyhow::anyhow!("db password=hunter2")));
        assert_eq!(e.status, 500);
        assert!(!e.message.contains("hunter2"));
    }
}
