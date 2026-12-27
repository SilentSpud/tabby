//! The HTTP service: Django's routes and middleware rebuilt on axum (plan §3).
pub mod api;
pub mod assets;
pub mod auth;
pub mod cli;
pub mod cookies;
pub mod csrf;
pub mod error;
pub mod forward_auth;
pub mod health;
pub mod login_limits;
pub mod origin;
pub mod router;
pub mod security;
pub mod serve;
pub mod session;
pub mod state;
pub mod ui;
pub mod web;

pub use router::build as build_router;
pub use state::AppState;
