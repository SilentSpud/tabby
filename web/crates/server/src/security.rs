//! Response headers (Django's middleware's, the Content Security Policies, HSTS), and CORS as
//! django-cors-headers answered it.
use axum::body::Body;
use axum::extract::{Request, State};
use axum::middleware::Next;
use axum::response::Response;
use http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use tabby_core::config::Settings;

use crate::AppState;
use crate::cookies;

const ALLOW_METHODS: &str = "DELETE, GET, OPTIONS, PATCH, POST, PUT";
/// django-cors-headers' defaults, plus the config revision a sync client may send (api/configs.rs)
const ALLOW_HEADERS: &str = "accept, accept-encoding, authorization, content-type, dnt, origin, user-agent, \
     x-xsrf-token, x-requested-with, x-tabby-expected-revision";

/// For responses that set no policy of their own: API answers, redirects, the plain error pages.
const FALLBACK_CSP: &str = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

/// The UI's pages. Scripts are the site's own files (`/pages`, `/bridge`), never inline. `style-src-attr` is for the
/// menus' `style=` anchors. The bridge opens the gateway WebSockets from this page, so `connect-src` lists the gateways (`CSP_GATEWAY_SOURCES`).
pub fn page_csp(settings: &Settings) -> String {
    let frames = settings.app_origin.as_ref().map_or("'self'", |o| o.app.as_str());
    let gateways = &settings.csp_gateway_sources;
    format!(
        "default-src 'self'; script-src 'self'; style-src 'self'; \
         style-src-attr 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' {gateways}; \
         frame-src {frames}; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
    )
}

/// The Tabby app in the terminal iframe (`/terminal`, `/tabby-app/`): what its build needs, and nothing it
/// doesn't. Adjust it here; docs/DEPLOYMENT.md ("Content Security Policy") lists each source's reason.
/// Config and gateway sockets go through the bridge in the page; the app's own requests are its files and the
/// WebSocket profiles' sockets.
pub fn terminal_csp(settings: &Settings) -> String {
    let ancestors = settings.app_origin.as_ref().map_or("'self'", |o| o.site.as_str());
    // The app holds decrypted secrets, so it reaches only what the admin listed for WebSocket profiles
    let connect = match settings.csp_websocket_sources.as_str() {
        "" => "'self'".to_owned(),
        sources => format!("'self' {sources}"),
    };
    [
        ("default-src", "'self'"),
        // xterm's image addon decodes sixel with inline WebAssembly
        ("script-src", "'self' 'wasm-unsafe-eval'"),
        // index.html's inline <style>, Solid's style props and the user's custom CSS from the config
        ("style-src", "'self' 'unsafe-inline'"),
        // Icons and themes inline their images; downloads and image previews go through blob: URLs
        ("img-src", "'self' data: blob:"),
        ("font-src", "'self' data:"),
        ("media-src", "'self' data: blob:"),
        ("connect-src", connect.as_str()),
        ("object-src", "'none'"),
        ("base-uri", "'self'"),
        ("form-action", "'none'"),
        ("frame-ancestors", ancestors),
    ]
    .iter()
    .map(|(directive, sources)| format!("{directive} {sources}"))
    .collect::<Vec<_>>()
    .join("; ")
}

/// Whether the request is for the Tabby app's own origin (`APP_ORIGIN`). Either host header naming it is
/// enough: that side only ever gets the app's files, so a doubtful request goes there.
pub fn for_app_origin(settings: &Settings, headers: &HeaderMap, uri: &http::Uri) -> bool {
    let Some(origin) = &settings.app_origin else { return false };
    let app = origin.app_host();
    let first = |name: header::HeaderName| {
        headers.get(name).and_then(|v| v.to_str().ok()).and_then(|v| v.split(',').next()).map(str::trim)
    };
    [
        first(header::HOST),
        first(header::HeaderName::from_static("x-forwarded-host")),
        uri.authority().map(|a| a.as_str()),
    ]
    .into_iter()
    .flatten()
    .any(|host| host.eq_ignore_ascii_case(app))
}

/// Adds the security headers, keeping any frame or content policy a handler already set.
pub async fn headers(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let https = cookies::forwarded_https(req.headers());
    // The app origin is framed by another origin, which X-Frame-Options can't name; its CSP says who may
    let app_origin = for_app_origin(&state.settings, req.headers(), req.uri());
    let mut res = next.run(req).await;
    let h = res.headers_mut();
    if !h.contains_key(header::X_FRAME_OPTIONS) && !app_origin {
        h.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    }
    if !h.contains_key(header::CONTENT_SECURITY_POLICY) {
        h.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(FALLBACK_CSP));
    }
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert(header::REFERRER_POLICY, HeaderValue::from_static("same-origin"));
    // Only over HTTPS, as browsers ignore it otherwise and a plain-HTTP setup must stay reachable
    if https && let Some(hsts) = &state.settings.hsts {
        let value = HeaderValue::from_str(&hsts.header()).expect("digits and ASCII");
        h.insert(header::STRICT_TRANSPORT_SECURITY, value);
    }
    res
}

/// CORS for the configured origins, preflights included; other origins get no CORS headers.
pub async fn cors(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let origins = state.settings.cors_origins();
    let origin = req
        .headers()
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .filter(|o| origins.iter().any(|a| a == o))
        .map(str::to_owned);
    let Some(origin) = origin else {
        return next.run(req).await;
    };
    let origin = HeaderValue::from_str(&origin).expect("allowed origins are valid header values");
    let preflight =
        req.method() == Method::OPTIONS && req.headers().contains_key(header::ACCESS_CONTROL_REQUEST_METHOD);
    let mut res = if preflight {
        let mut res = Response::new(Body::empty());
        *res.status_mut() = StatusCode::OK;
        res.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
        let h = res.headers_mut();
        h.insert(header::ACCESS_CONTROL_ALLOW_METHODS, HeaderValue::from_static(ALLOW_METHODS));
        h.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, HeaderValue::from_static(ALLOW_HEADERS));
        h.insert(header::ACCESS_CONTROL_MAX_AGE, HeaderValue::from_static("86400"));
        res
    } else {
        next.run(req).await
    };
    let h = res.headers_mut();
    h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    h.insert(header::ACCESS_CONTROL_ALLOW_CREDENTIALS, HeaderValue::from_static("true"));
    h.append(header::VARY, HeaderValue::from_static("Origin"));
    res
}
