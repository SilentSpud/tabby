//! Domain logic shared by the REST API, the server functions and the CLI. No web or UI dependencies.
pub mod config;
pub mod db;
pub mod entities;
pub mod error;
pub mod util;

// One module per area of Phase 1, each filled in on its own branch (plan §6)
pub mod admin;
pub mod audit;
pub mod configs;
pub mod gateways;
pub mod mail;
pub mod mfa;
pub mod oauth;
pub mod passwords;
pub mod roles;
pub mod setting_changes;
pub mod shared_profiles;
pub mod sponsors;
pub mod users;
pub mod versions;

pub use error::{CoreError, CoreResult};
