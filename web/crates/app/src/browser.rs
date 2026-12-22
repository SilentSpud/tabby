//! Small browser-only helpers; no-ops on the server. Only call them from handlers and `Effect`s.

/// `POST /api/1/auth/logout` with the CSRF header the REST API wants, then back to `/`.
pub fn logout() {
    post_then_home("/api/1/auth/logout");
}

/// Ends every session of the user, this one included, then back to `/`.
pub fn logout_everywhere() {
    post_then_home("/api/1/auth/logout-everywhere");
}

/// Full navigation once the terminal's pending saves are written.
pub fn go_after_flush(_path: &'static str) {
    #[cfg(feature = "hydrate")]
    leptos::task::spawn_local(async move {
        crate::bridge::flush().await;
        if let Some(w) = web_sys::window() {
            let _ = w.location().set_href(_path);
        }
    });
}

fn post_then_home(_path: &'static str) {
    #[cfg(feature = "hydrate")]
    leptos::task::spawn_local(async move {
        let Some(w) = web_sys::window() else { return };
        let init = web_sys::RequestInit::new();
        init.set_method("POST");
        init.set_credentials(web_sys::RequestCredentials::SameOrigin);
        let headers = js_sys::Object::new();
        if let Some(t) = cookie("XSRF-TOKEN") {
            let _ = js_sys::Reflect::set(&headers, &"X-XSRF-TOKEN".into(), &t.into());
        }
        init.set_headers(&headers);
        if let Ok(req) = web_sys::Request::new_with_str_and_init(_path, &init) {
            let _ = wasm_bindgen_futures::JsFuture::from(w.fetch_with_request(&req)).await;
        }
        let _ = w.location().set_href("/");
    });
}

/// `POST /api/1/auth/local/login` with the CSRF header; the response status, or 0 when the request failed.
pub async fn local_login(username: String, password: String) -> u16 {
    post_json("/api/1/auth/local/login", serde_json::json!({ "username": username, "password": password })).await.0
}

/// The second login step; `next` comes back on success.
pub async fn mfa_verify(method: &'static str, code: String) -> (u16, Option<String>) {
    let (status, body) =
        post_json("/api/1/auth/mfa/verify", serde_json::json!({ "method": method, "code": code })).await;
    (status, body.get("next").and_then(|n| n.as_str()).map(str::to_owned))
}

pub async fn mfa_email() -> u16 {
    post_json("/api/1/auth/mfa/email", serde_json::json!({})).await.0
}

pub async fn mfa_cancel() -> u16 {
    post_json("/api/1/auth/mfa/cancel", serde_json::json!({})).await.0
}

/// A same-origin JSON POST with the CSRF header. Status 0 when it never got an answer.
async fn post_json(_path: &str, _body: serde_json::Value) -> (u16, serde_json::Value) {
    #[cfg(feature = "hydrate")]
    {
        use wasm_bindgen::JsCast;
        use wasm_bindgen_futures::JsFuture;
        let failed = (0, serde_json::Value::Null);
        let Some(w) = web_sys::window() else { return failed };
        let init = web_sys::RequestInit::new();
        init.set_method("POST");
        init.set_credentials(web_sys::RequestCredentials::SameOrigin);
        let headers = js_sys::Object::new();
        let _ = js_sys::Reflect::set(&headers, &"Content-Type".into(), &"application/json".into());
        if let Some(t) = cookie("XSRF-TOKEN") {
            let _ = js_sys::Reflect::set(&headers, &"X-XSRF-TOKEN".into(), &t.into());
        }
        init.set_headers(&headers);
        init.set_body(&_body.to_string().into());
        let Ok(req) = web_sys::Request::new_with_str_and_init(_path, &init) else { return failed };
        let Ok(res) = JsFuture::from(w.fetch_with_request(&req)).await else { return failed };
        let Ok(res) = res.dyn_into::<web_sys::Response>() else { return failed };
        let status = res.status();
        let text = match res.text() {
            Ok(p) => JsFuture::from(p).await.ok().and_then(|t| t.as_string()).unwrap_or_default(),
            Err(_) => String::new(),
        };
        (status, serde_json::from_str(&text).unwrap_or(serde_json::Value::Null))
    }
    #[cfg(not(feature = "hydrate"))]
    (0, serde_json::Value::Null)
}

/// Full navigation, so the server renders the next page with the new session.
pub fn go(_path: &str) {
    #[cfg(feature = "hydrate")]
    if let Some(w) = web_sys::window() {
        let _ = w.location().set_href(_path);
    }
}

#[cfg(feature = "hydrate")]
fn cookie(name: &str) -> Option<String> {
    use wasm_bindgen::JsCast;
    let doc = web_sys::window()?.document()?.dyn_into::<web_sys::HtmlDocument>().ok()?;
    doc.cookie().ok()?.split(';').find_map(|kv| {
        let (k, v) = kv.trim().split_once('=')?;
        (k == name).then(|| v.to_owned())
    })
}

/// Remembers the picked UI language for a year and reloads, so the server renders the page in it.
pub fn set_language(code: &str) {
    #[cfg(feature = "hydrate")]
    {
        use wasm_bindgen::JsCast;
        let Some(code) = crate::i18n::supported(code) else { return };
        let Some(w) = web_sys::window() else { return };
        if let Some(doc) = w.document().and_then(|d| d.dyn_into::<web_sys::HtmlDocument>().ok()) {
            let _ = doc.set_cookie(&format!("{}={code}; Path=/; Max-Age=31536000; SameSite=Lax", crate::i18n::COOKIE));
        }
        let _ = w.location().reload();
    }
    #[cfg(not(feature = "hydrate"))]
    let _ = code;
}

pub fn copy_to_clipboard(text: String) {
    #[cfg(feature = "hydrate")]
    if let Some(w) = web_sys::window() {
        let _ = w.navigator().clipboard().write_text(&text);
    }
    #[cfg(not(feature = "hydrate"))]
    let _ = text;
}

#[cfg(feature = "hydrate")]
fn storage(session: bool) -> Option<web_sys::Storage> {
    let w = web_sys::window()?;
    if session { w.session_storage().ok()? } else { w.local_storage().ok()? }
}

/// Whether a storage key is set, as the old `window.localStorage['…']` checks did.
pub fn flag(session: bool, key: &str) -> bool {
    #[cfg(feature = "hydrate")]
    return storage(session).and_then(|s| s.get_item(key).ok().flatten()).is_some();
    #[cfg(not(feature = "hydrate"))]
    {
        let _ = (session, key);
        false
    }
}

pub fn set_flag(session: bool, key: &str) {
    #[cfg(feature = "hydrate")]
    if let Some(s) = storage(session) {
        let _ = s.set_item(key, "true");
    }
    #[cfg(not(feature = "hydrate"))]
    let _ = (session, key);
}

pub fn clear_flag(session: bool, key: &str) {
    #[cfg(feature = "hydrate")]
    if let Some(s) = storage(session) {
        let _ = s.remove_item(key);
    }
    #[cfg(not(feature = "hydrate"))]
    let _ = (session, key);
}
