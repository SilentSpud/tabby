//! The UI: the HTML shell of every page, which `webapp/src/page` fills in, and the `/_sf/` calls it makes.
pub mod backend;
mod calls;
pub mod locale;
pub mod types;

use std::sync::Arc;

use axum::extract::{Request, State};
use axum::middleware::{Next, from_fn, from_fn_with_state};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Extension, Router};
use http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use tower_http::limit::RequestBodyLimitLayer;

use crate::AppState;
use crate::auth::Auth;
use crate::session::Session;
use crate::web::{found, not_found};
use crate::{csrf, security};
use backend::{Backend, Viewer};

/// The largest `/_sf/` body: anyone can reach them, and the pages' calls are tiny.
pub const BODY_LIMIT: usize = 256 * 1024;

const PAGE: &str = include_str!("page.html");

/// `/`, `/app`, `/login`, `/admin/*` and `POST /_sf/*` (behind the origin check). Mounted as the server's fallback, so
/// the API and the other server routes always win.
pub fn routes(state: &AppState) -> Router {
    let backend = Arc::new(Backend::new(state.db.clone(), state.settings.clone(), state.web.app.clone()));
    let trusted = Arc::new(state.settings.csrf_trusted_origins());
    let calls =
        calls::routes().layer(RequestBodyLimitLayer::new(BODY_LIMIT)).layer(from_fn_with_state(trusted, guard_calls));
    let admin = Router::new()
        .route("/admin", get(admin))
        .route("/admin/users", get(admin))
        .route("/admin/users/{id}", get(admin))
        .route("/admin/roles", get(admin))
        .route("/admin/profiles", get(admin))
        .route("/admin/duplicates", get(admin))
        .route("/admin/gateways", get(admin))
        .route("/admin/audit", get(admin));
    Router::new()
        .route("/", get(page))
        .route("/app", get(|| async { found("/") }))
        .route("/login", get(login))
        .merge(admin)
        .layer(from_fn(vary_on_language))
        .nest("/_sf", calls)
        .fallback(|| async { not_found() })
        .layer(from_fn_with_state(state.clone(), viewer))
        .with_state(backend)
}

/// The UI trusts the session only: a sync token must never drive it or the admin zone (plan §4.3).
async fn viewer(State(state): State<AppState>, mut req: Request, next: Next) -> Response {
    let user_id = match req.extensions().get::<Auth>() {
        Some(Auth::Session(u)) => Some(u.id),
        _ => None,
    };
    let mfa_pending = req.extensions().get::<Session>().and_then(Session::pending_mfa).map(|p| p.user_id);
    req.extensions_mut().insert(Viewer { user_id, mfa_pending });
    // The login form posts to the REST API, so its page needs the cookie too
    let login_form = (state.settings.local_login || mfa_pending.is_some()) && req.uri().path() == "/login";
    let page = req.method() == Method::GET && (user_id.is_some() || login_form);
    let headers = page.then(|| req.headers().clone());
    let mut res = next.run(req).await;
    let html = res.headers().get(header::CONTENT_TYPE).is_some_and(|v| v.as_bytes().starts_with(b"text/html"));
    if html {
        let csp = HeaderValue::from_str(&security::page_csp(&state.settings)).expect("ASCII policy");
        res.headers_mut().insert(header::CONTENT_SECURITY_POLICY, csp);
    }
    // Logout is still REST and CSRF-checked: the page must leave the cookie it reads the token from
    if let Some(headers) = headers {
        csrf::ensure(&state.settings, &headers, &mut res);
    }
    res
}

async fn vary_on_language(req: Request, next: Next) -> Response {
    let mut res = next.run(req).await;
    res.headers_mut().append(header::VARY, HeaderValue::from_static("Accept-Language, Cookie"));
    res
}

fn shell(backend: &Backend, headers: &HeaderMap) -> Response {
    // The bridge loads the terminal from here (bridge/README.md); absent, from this origin
    let app_origin = backend
        .app_origin()
        .map(|origin| format!("\n        <meta name=\"tabby-app-origin\" content=\"{origin}\" />"))
        .unwrap_or_default();
    let body = PAGE.replace("{lang}", locale::of_request(headers)).replace("{app_origin}", &app_origin);
    ([(header::CONTENT_TYPE, "text/html; charset=utf-8")], body).into_response()
}

async fn page(State(backend): State<Arc<Backend>>, headers: HeaderMap) -> Response {
    shell(&backend, &headers)
}

async fn login(
    State(backend): State<Arc<Backend>>,
    Extension(viewer): Extension<Viewer>,
    headers: HeaderMap,
) -> Response {
    // F15: nothing to do here once signed in
    if backend.is_logged_in(&viewer).await.unwrap_or(false) { found("/") } else { shell(&backend, &headers) }
}

/// The page asks the same question itself and shows the refusal; the status is for everyone else.
async fn admin(
    State(backend): State<Arc<Backend>>,
    Extension(viewer): Extension<Viewer>,
    headers: HeaderMap,
) -> Response {
    let refused = backend.admin_me(&viewer).await.err().map(|e| e.status());
    let mut res = shell(&backend, &headers);
    if let Some(status) = refused {
        *res.status_mut() = status;
    }
    res
}

async fn guard_calls(State(trusted): State<Arc<Vec<String>>>, req: Request, next: Next) -> Response {
    if !same_origin(req.headers(), &trusted) {
        return (StatusCode::FORBIDDEN, "Cross-origin call refused").into_response();
    }
    next.run(req).await
}

/// CSRF for `/_sf/` (plan §4.3), which anonymous pages call without the `X-XSRF-TOKEN` cookie: proof that the call came
/// from our own page. `Sec-Fetch-Site` when the browser sends it, else an `Origin` matching the request's host
/// (`X-Forwarded-Host` first, as the API's CSRF check) or a trusted origin; requests with neither are refused,
/// since only browsers have any business here.
pub fn same_origin(headers: &HeaderMap, trusted: &[String]) -> bool {
    let get = |name| headers.get(name).and_then(|v| v.to_str().ok());
    if let Some(site) = get("sec-fetch-site") {
        return site == "same-origin";
    }
    let Some(origin) = get(header::ORIGIN.as_str()) else {
        return false;
    };
    if trusted.iter().any(|t| t.trim_end_matches('/') == origin) {
        return true;
    }
    tabby_core::util::request_host(get("x-forwarded-host"), get(header::HOST.as_str()))
        .is_some_and(|host| tabby_core::util::origin_names_host(origin, host))
}

#[cfg(test)]
mod tests {
    use http::HeaderValue;

    use super::*;

    fn headers(pairs: &[(&'static str, &'static str)]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for (k, v) in pairs {
            h.insert(*k, HeaderValue::from_static(v));
        }
        h
    }

    #[test]
    fn sec_fetch_site_decides_when_present() {
        assert!(same_origin(&headers(&[("sec-fetch-site", "same-origin")]), &[]));
        assert!(!same_origin(
            &headers(&[("sec-fetch-site", "same-site"), ("origin", "https://a"), ("host", "a")]),
            &[]
        ));
        assert!(!same_origin(&headers(&[("sec-fetch-site", "cross-site")]), &[]));
    }

    #[test]
    fn origin_must_match_host_or_trusted() {
        assert!(same_origin(&headers(&[("origin", "https://tabby.lan:9090"), ("host", "tabby.lan:9090")]), &[]));
        assert!(!same_origin(&headers(&[("origin", "https://evil.example"), ("host", "tabby.lan")]), &[]));
        assert!(!same_origin(&headers(&[("origin", "null"), ("host", "tabby.lan")]), &[]));
        let trusted = ["https://tabby.example.com/".to_owned()];
        assert!(same_origin(&headers(&[("origin", "https://tabby.example.com"), ("host", "backend:80")]), &trusted));
        let proxied = [
            ("origin", "https://tabby.example.com"),
            ("host", "backend:80"),
            ("x-forwarded-host", "tabby.example.com"),
        ];
        assert!(same_origin(&headers(&proxied), &[]));
    }

    #[test]
    fn neither_header_is_refused() {
        assert!(!same_origin(&headers(&[("host", "tabby.lan")]), &[]));
    }
}
