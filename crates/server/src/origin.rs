//! The scheme and host the browser used, shared by the CSRF check and the OAuth callback so they agree behind a
//! proxy. The forwarded headers are trusted as Django's `USE_X_FORWARDED_HOST` and `SECURE_PROXY_SSL_HEADER` did.
use http::{HeaderMap, header};
use tabby_core::util;

use crate::cookies;

pub fn request_host(headers: &HeaderMap) -> Option<&str> {
    let get = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    util::request_host(get("x-forwarded-host"), get(header::HOST.as_str()))
}

pub fn request_origin(headers: &HeaderMap) -> (&'static str, String) {
    let scheme = if cookies::forwarded_https(headers) { "https" } else { "http" };
    (scheme, request_host(headers).unwrap_or("localhost").to_owned())
}
