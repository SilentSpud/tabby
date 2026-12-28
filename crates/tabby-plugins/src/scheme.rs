//! The `tabby-plugin://<package>/<path>` URI scheme, serving files of user-installed plugins.
//!
//! Accepted URL forms (the webview decides which one it sends):
//! * `tabby-plugin://<package>/<path>`: package as the host.
//! * `tabby-plugin://localhost/<package>/<path>`: what macOS and Linux webviews use for custom
//!   schemes.
//! * `http://tabby-plugin.localhost/<package>/<path>`: what Windows (WebView2) uses.
//!
//! Every path segment is percent-decoded and must be a plain name (no `.`, `..`, separators, NUL
//! or `:`), and the resolved file, after following symlinks, must lie inside the package folder.

use std::path::{Path, PathBuf};

use percent_encoding::percent_decode_str;
use tauri::http::{Method, Request, Response, StatusCode, Uri, header};

use crate::validate_package_name;

/// URI scheme name to register with the webview.
pub const SCHEME: &str = "tabby-plugin";

fn decode_segment(raw: &str) -> Result<String, StatusCode> {
    let s = percent_decode_str(raw).decode_utf8().map_err(|_| StatusCode::BAD_REQUEST)?;
    if s == "." || s == ".." || s.contains(['/', '\\', '\0', ':']) {
        return Err(StatusCode::FORBIDDEN);
    }
    Ok(s.into_owned())
}

/// Maps a request URI to a file inside `<modules_dir>/<package>`, or an error status.
pub fn resolve(modules_dir: &Path, uri: &Uri) -> Result<PathBuf, StatusCode> {
    let mut segments: Vec<String> = Vec::new();
    for raw in uri.path().split('/').filter(|s| !s.is_empty()) {
        segments.push(decode_segment(raw)?);
    }
    let package = match uri.host() {
        None | Some("localhost") | Some("tabby-plugin.localhost") => {
            if segments.is_empty() {
                return Err(StatusCode::NOT_FOUND);
            }
            segments.remove(0)
        }
        Some(host) => decode_segment(host)?,
    };
    validate_package_name(&package).map_err(|_| StatusCode::FORBIDDEN)?;
    if segments.is_empty() {
        return Err(StatusCode::NOT_FOUND);
    }

    let base = modules_dir.join(&package).canonicalize().map_err(|_| StatusCode::NOT_FOUND)?;
    let mut candidate = base.clone();
    candidate.extend(&segments);
    let resolved = candidate.canonicalize().map_err(|_| StatusCode::NOT_FOUND)?;
    if !resolved.starts_with(&base) {
        return Err(StatusCode::FORBIDDEN);
    }
    if !resolved.is_file() {
        return Err(StatusCode::NOT_FOUND);
    }
    Ok(resolved)
}

/// MIME type for a served file; module scripts must be served as JavaScript.
pub fn mime_for(path: &Path) -> String {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_ascii_lowercase();
    match ext.as_str() {
        "js" | "mjs" | "cjs" => "text/javascript; charset=utf-8".into(),
        "css" => "text/css; charset=utf-8".into(),
        "json" | "map" => "application/json; charset=utf-8".into(),
        "html" | "htm" => "text/html; charset=utf-8".into(),
        "svg" => "image/svg+xml".into(),
        "wasm" => "application/wasm".into(),
        "txt" | "md" => "text/plain; charset=utf-8".into(),
        _ => mime_guess::from_path(path).first_or_octet_stream().essence_str().to_string(),
    }
}

fn base_response(status: StatusCode) -> tauri::http::response::Builder {
    Response::builder()
        .status(status)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CACHE_CONTROL, "no-cache")
}

fn error_response(status: StatusCode) -> Response<Vec<u8>> {
    base_response(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(status.canonical_reason().unwrap_or("error").as_bytes().to_vec())
        .unwrap()
}

/// Handles one scheme request. Blocking (reads the file).
pub fn respond(modules_dir: &Path, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let method = request.method();
    if method == Method::OPTIONS {
        return base_response(StatusCode::NO_CONTENT)
            .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
            .body(Vec::new())
            .unwrap();
    }
    if method != Method::GET && method != Method::HEAD {
        return error_response(StatusCode::METHOD_NOT_ALLOWED);
    }
    let path = match resolve(modules_dir, request.uri()) {
        Ok(p) => p,
        Err(status) => return error_response(status),
    };
    match std::fs::read(&path) {
        Ok(data) => {
            let len = data.len();
            base_response(StatusCode::OK)
                .header(header::CONTENT_TYPE, mime_for(&path))
                .header(header::CONTENT_LENGTH, len)
                .body(if method == Method::HEAD { Vec::new() } else { data })
                .unwrap()
        }
        Err(_) => error_response(StatusCode::NOT_FOUND),
    }
}
