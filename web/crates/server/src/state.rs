//! What every handler shares.

use std::sync::Arc;

use sea_orm::DatabaseConnection;
use tabby_core::config::Settings;
use tabby_core::gateways::limits::Limits;
use tabby_core::gateways::relay::Tickets;
use tabby_core::oauth::OAuth;

use crate::login_limits::LoginLimits;
use crate::web::WebAssets;

/// Shared by every handler. Area work adds its own fields (caches, clients) here.
#[derive(Clone)]
pub struct AppState {
    pub settings: Arc<Settings>,
    pub db: DatabaseConnection,
    pub web: Arc<WebAssets>,
    /// Replaceable in tests to point the providers at a mock.
    pub oauth: Arc<OAuth>,
    /// Per-caller open connections and request rates for the gateway relay, for this process.
    pub gateway_limits: Arc<Limits>,
    /// Relay tickets `gateways/choose` handed out that no connection has used yet.
    pub gateway_tickets: Arc<Tickets>,
    /// Failed local logins per account and address, for this process.
    pub login_limits: Arc<LoginLimits>,
}

impl AppState {
    /// Loads the built web app from `settings.site_root`; limits and tickets start empty.
    pub fn new(settings: Settings, db: DatabaseConnection) -> Self {
        let web = Arc::new(WebAssets::load(&settings.site_root));
        let settings = Arc::new(settings);
        let oauth = Arc::new(OAuth::new(settings.clone()));
        AppState {
            settings,
            db,
            web,
            oauth,
            gateway_limits: Arc::default(),
            gateway_tickets: Arc::default(),
            login_limits: Arc::default(),
        }
    }
}
