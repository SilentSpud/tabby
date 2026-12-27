//! The built site's static files (plan §4.5). None of them reads the session, so the router mounts them outside its
//! session and auth layers.
use std::path::{Path, PathBuf};

use axum::Router;
use axum::response::Response;
use http::{HeaderValue, StatusCode, header};
use tower::Layer;
use tower_http::services::fs::ServeFileSystemResponseBody;
use tower_http::services::{ServeDir, ServeFile};
use tower_http::set_header::{SetResponseHeader, SetResponseHeaderLayer};

/// Hashed Vite output: a changed file gets a new name.
const IMMUTABLE: &str = "public, max-age=31536000, immutable";
/// Stable names whose content changes with a deploy: revalidated (`Last-Modified`) before every reuse.
const REVALIDATE: &str = "no-cache";
/// Stable names whose content doesn't change in practice.
const DAY: &str = "public, max-age=86400";

type Files = Response<ServeFileSystemResponseBody>;

/// Only on files actually served, so a 404 for an asset a deploy hasn't finished copying isn't cached.
fn cached<S>(
    policy: &'static str,
    files: S,
) -> SetResponseHeader<S, impl FnMut(&Files) -> Option<HeaderValue> + Clone> {
    let value = HeaderValue::from_static(policy);
    let make = move |res: &Files| {
        (res.status().is_success() || res.status() == StatusCode::NOT_MODIFIED).then(|| value.clone())
    };
    SetResponseHeaderLayer::overriding(header::CACHE_CONTROL, make).layer(files)
}

/// `.br`/`.gz` siblings, written by `webapp/scripts/precompress.mjs`, go to clients that accept them.
fn dir(path: PathBuf) -> ServeDir {
    ServeDir::new(path).precompressed_br().precompressed_gzip()
}

/// The terminal's own policy (the caller's), so `/tabby-app/index.html` opened directly gets what `/terminal` does.
fn terminal_policy<S>(csp: HeaderValue, files: S) -> SetResponseHeader<S, HeaderValue> {
    SetResponseHeaderLayer::overriding(header::CONTENT_SECURITY_POLICY, csp).layer(files)
}

/// The Tabby app (webapp/) under `/tabby-app`, on the main origin or the app's own (`APP_ORIGIN`).
pub fn terminal<S: Clone + Send + Sync + 'static>(site: &Path, csp: HeaderValue) -> Router<S> {
    Router::new()
        .nest_service(
            "/tabby-app/assets",
            terminal_policy(csp.clone(), cached(IMMUTABLE, dir(site.join("tabby-app/assets")))),
        )
        .nest_service("/tabby-app", terminal_policy(csp, cached(REVALIDATE, dir(site.join("tabby-app")))))
}

/// The pages' script and styles, the bridge, fonts and icons; the Tabby app is [`terminal`].
pub fn site<S: Clone + Send + Sync + 'static>(site: &Path) -> Router<S> {
    Router::new()
        .nest_service("/pages/assets", cached(IMMUTABLE, dir(site.join("pages/assets"))))
        .nest_service("/pages", cached(REVALIDATE, dir(site.join("pages"))))
        .nest_service("/bridge", cached(REVALIDATE, dir(site.join("bridge"))))
        .nest_service("/fonts", cached(DAY, ServeDir::new(site.join("fonts"))))
        .route_service("/logo.svg", cached(DAY, ServeFile::new(site.join("logo.svg"))))
        .route_service("/favicon.png", cached(DAY, ServeFile::new(site.join("favicon.png"))))
}
