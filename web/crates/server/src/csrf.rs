//! Double-submit CSRF: cookie `XSRF-TOKEN`, header `X-XSRF-TOKEN` (Angular's names), plus an `Origin` check.
use axum::response::Response;
use http::request::Parts;
use http::{HeaderValue, header};
use tabby_core::config::Settings;
use tabby_core::util;

use crate::cookies;
use crate::error::ApiError;

/// Name of the cookie that carries the CSRF token.
pub const COOKIE: &str = "XSRF-TOKEN";
/// Request header that has to repeat the cookie.
pub const HEADER: &str = "X-XSRF-TOKEN";
/// A year, Django's `CSRF_COOKIE_AGE`.
pub const AGE: i64 = 31_449_600;

/// A `Set-Cookie` with a fresh token, readable by scripts.
pub fn new_cookie(settings: &Settings, headers: &http::HeaderMap) -> HeaderValue {
    let policy = cookies::for_request(settings.csrf_cookie(), headers);
    cookies::set(COOKIE, &util::random_string(64), AGE, false, &policy)
}

/// Issues a fresh token; logins call this, as Django's `rotate_token` did.
pub fn rotate(settings: &Settings, headers: &http::HeaderMap, res: &mut Response) {
    res.headers_mut().append(header::SET_COOKIE, new_cookie(settings, headers));
}

/// Sets the cookie unless the request already carries one.
pub fn ensure(settings: &Settings, parts_headers: &http::HeaderMap, res: &mut Response) {
    if cookies::get(parts_headers, COOKIE).is_none_or(|v| v.is_empty()) {
        rotate(settings, parts_headers, res);
    }
}

/// Enforced for session-authenticated unsafe requests only, as DRF's `SessionAuthentication` did.
pub fn check(parts: &Parts, settings: &Settings) -> Result<(), ApiError> {
    check_headers(&parts.headers, settings)
}

/// [`check`] for a request that has no session yet: the local login, which must not be forged either.
pub fn check_headers(headers: &http::HeaderMap, settings: &Settings) -> Result<(), ApiError> {
    if let Some(origin) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok())
        && !same_origin(origin, headers)
        && !settings.csrf_trusted_origins().iter().any(|o| o == origin)
    {
        return Err(ApiError::forbidden(format!(
            "CSRF Failed: Origin checking failed - {origin} does not match any trusted origins."
        )));
    }
    let cookie = cookies::get(headers, COOKIE).unwrap_or_default();
    let sent = headers.get(HEADER).and_then(|v| v.to_str().ok()).unwrap_or_default();
    if cookie.is_empty() || !util::secure_eq(&cookie, sent) {
        return Err(ApiError::forbidden("CSRF Failed: CSRF token missing or incorrect."));
    }
    Ok(())
}

fn same_origin(origin: &str, headers: &http::HeaderMap) -> bool {
    crate::origin::request_host(headers).is_some_and(|host| util::origin_names_host(origin, host))
}
