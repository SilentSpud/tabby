//! `http_request`: HTTP(S) requests made from Rust, so they are not subject to the web view's
//! CORS rules. Electron's renderer could reach any host (a config sync server, the GitHub
//! release notes); WebKit and WebView2 send a CORS preflight that those servers reject.
//!
//! Text bodies only (UTF-8, lossy on the way back): every caller exchanges JSON.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::OnceLock;
use std::time::Duration;
use tabby_stream::{Error, Result};

const DEFAULT_TIMEOUT: Duration = Duration::from_secs(30);
/// Largest response body accepted: callers exchange JSON documents, and the body is held in
/// memory twice (bytes, then a string) on its way to the web view.
pub const MAX_RESPONSE_BYTES: usize = 32 * 1024 * 1024;
const MAX_REDIRECTS: usize = 10;

/// An `http_request` call.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpRequest {
    #[serde(default = "default_method")]
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    pub body: Option<String>,
    pub timeout_ms: Option<u64>,
}

fn default_method() -> String {
    "GET".into()
}

/// The whole response, body read as text.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HttpResponse {
    pub status: u16,
    pub status_text: String,
    /// Lower-case names; repeated headers are joined with `, `
    pub headers: BTreeMap<String, String>,
    pub body: String,
}

/// Whether to follow a redirect to `next` after `previous` (the request's URL first). Never from
/// HTTPS down to plain HTTP: config sync insists on HTTPS because the downloaded config can
/// define commands that run locally, and a redirect must not undo that.
pub fn redirect_allowed(previous: &[reqwest::Url], next: &reqwest::Url) -> bool {
    previous.len() <= MAX_REDIRECTS
        && !(next.scheme() == "http" && previous.iter().any(|u| u.scheme() == "https"))
}

/// Client settings shared by the app's client and the tests.
pub fn client_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .user_agent(concat!("Tabby/", env!("CARGO_PKG_VERSION")))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if redirect_allowed(attempt.previous(), attempt.url()) {
                attempt.follow()
            } else {
                attempt.error("redirect refused (too many, or from HTTPS to HTTP)")
            }
        }))
}

/// The shared client (system proxy settings, rustls with the platform's roots).
pub fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| client_builder().build().expect("HTTP client"))
}

/// Sends `request` with `client`. Non-2xx statuses are not errors: they come back in `status`.
pub async fn perform(client: &reqwest::Client, request: HttpRequest) -> Result<HttpResponse> {
    perform_limited(client, request, MAX_RESPONSE_BYTES).await
}

async fn perform_limited(
    client: &reqwest::Client,
    request: HttpRequest,
    max_body: usize,
) -> Result<HttpResponse> {
    let url = reqwest::Url::parse(&request.url)
        .map_err(|e| Error::new("invalidArgument", format!("Invalid URL {}: {e}", request.url)))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(Error::new(
            "invalidArgument",
            format!("Unsupported URL scheme: {}", url.scheme()),
        ));
    }
    let method = reqwest::Method::from_bytes(request.method.to_ascii_uppercase().as_bytes())
        .map_err(|_| Error::new("invalidArgument", format!("Invalid method {}", request.method)))?;

    let mut builder = client.request(method, url).timeout(
        request
            .timeout_ms
            .map(Duration::from_millis)
            .unwrap_or(DEFAULT_TIMEOUT),
    );
    for (name, value) in &request.headers {
        builder = builder.header(name.as_str(), value.as_str());
    }
    if let Some(body) = request.body {
        builder = builder.body(body);
    }

    let mut response = builder.send().await.map_err(network_error)?;
    let status = response.status();
    let mut headers = BTreeMap::<String, String>::new();
    for (name, value) in response.headers() {
        let value = String::from_utf8_lossy(value.as_bytes()).into_owned();
        headers
            .entry(name.as_str().to_owned())
            .and_modify(|v| {
                v.push_str(", ");
                v.push_str(&value);
            })
            .or_insert(value);
    }
    let too_large = || Error::new("tooLarge", format!("response body larger than {max_body} bytes"));
    if response.content_length().is_some_and(|n| n > max_body as u64) {
        return Err(too_large());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(network_error)? {
        if bytes.len() + chunk.len() > max_body {
            return Err(too_large());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(HttpResponse {
        status: status.as_u16(),
        status_text: status.canonical_reason().unwrap_or("").to_owned(),
        headers,
        body: String::from_utf8_lossy(&bytes).into_owned(),
    })
}

fn network_error(e: reqwest::Error) -> Error {
    let kind = if e.is_timeout() { "timeout" } else { "network" };
    // reqwest's Display hides the cause ("error sending request"); include the chain.
    let mut message = e.to_string();
    let mut source = std::error::Error::source(&e);
    while let Some(s) = source {
        message.push_str(": ");
        message.push_str(&s.to_string());
        source = s.source();
    }
    Error::new(kind, message)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    /// One-connection-per-request HTTP/1.1 server that echoes the request back as JSON.
    async fn echo_server() -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else { return };
                tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let mut chunk = [0u8; 4096];
                    let (head, body) = loop {
                        let n = socket.read(&mut chunk).await.unwrap();
                        buf.extend_from_slice(&chunk[..n]);
                        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            let head = String::from_utf8_lossy(&buf[..pos]).into_owned();
                            let len: usize = head
                                .lines()
                                .find_map(|l| {
                                    l.to_ascii_lowercase()
                                        .strip_prefix("content-length:")
                                        .map(|v| v.trim().parse().unwrap())
                                })
                                .unwrap_or(0);
                            while buf.len() < pos + 4 + len {
                                let n = socket.read(&mut chunk).await.unwrap();
                                buf.extend_from_slice(&chunk[..n]);
                            }
                            break (head, String::from_utf8_lossy(&buf[pos + 4..]).into_owned());
                        }
                        if n == 0 {
                            return;
                        }
                    };
                    let mut lines = head.lines();
                    let request_line = lines.next().unwrap().to_owned();
                    let auth = lines
                        .find_map(|l| l.strip_prefix("authorization: ").or(l.strip_prefix("Authorization: ")))
                        .unwrap_or("")
                        .to_owned();
                    let (status, payload) = if request_line.contains("/missing") {
                        ("404 Not Found", String::new())
                    } else if request_line.starts_with("DELETE") {
                        ("204 No Content", String::new())
                    } else {
                        (
                            "200 OK",
                            serde_json::json!({ "line": request_line, "auth": auth, "body": body })
                                .to_string(),
                        )
                    };
                    let response = format!(
                        "HTTP/1.1 {status}\r\ncontent-type: application/json\r\nx-multi: a\r\nx-multi: b\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{payload}",
                        payload.len()
                    );
                    let _ = socket.write_all(response.as_bytes()).await;
                });
            }
        });
        port
    }

    fn test_client() -> reqwest::Client {
        client_builder().no_proxy().build().unwrap()
    }

    #[tokio::test]
    async fn refuses_oversized_bodies() {
        let port = echo_server().await;
        let url = format!("http://127.0.0.1:{port}/x");
        let ok = perform_limited(&test_client(), request("GET", url.clone(), None), 4096).await.unwrap();
        assert_eq!(ok.status, 200);
        let err = perform_limited(&test_client(), request("GET", url, None), 16).await.unwrap_err();
        assert_eq!(err.kind, "tooLarge");
    }

    #[test]
    fn never_redirects_from_https_to_http() {
        let u = |s: &str| reqwest::Url::parse(s).unwrap();
        assert!(redirect_allowed(&[u("https://a.example/")], &u("https://b.example/")));
        assert!(redirect_allowed(&[u("http://127.0.0.1/")], &u("http://127.0.0.1/x")));
        assert!(!redirect_allowed(&[u("https://a.example/")], &u("http://a.example/")));
        assert!(!redirect_allowed(&[u("https://a.example/"), u("https://b.example/")], &u("http://c.example/")));
        let many: Vec<_> = (0..=MAX_REDIRECTS).map(|i| u(&format!("https://a.example/{i}"))).collect();
        assert!(!redirect_allowed(&many, &u("https://a.example/next")));
    }

    fn request(method: &str, url: String, body: Option<&str>) -> HttpRequest {
        HttpRequest {
            method: method.into(),
            url,
            headers: BTreeMap::from([("Authorization".into(), "Bearer t0k".into())]),
            body: body.map(Into::into),
            timeout_ms: Some(5000),
        }
    }

    #[tokio::test]
    async fn sends_method_headers_and_body() {
        let port = echo_server().await;
        let response = perform(
            &test_client(),
            request("patch", format!("http://127.0.0.1:{port}/api/1/configs/3"), Some(r#"{"a":1}"#)),
        )
        .await
        .unwrap();
        assert_eq!(response.status, 200);
        assert_eq!(response.status_text, "OK");
        assert_eq!(response.headers["content-type"], "application/json");
        assert_eq!(response.headers["x-multi"], "a, b");
        let echoed: serde_json::Value = serde_json::from_str(&response.body).unwrap();
        assert_eq!(echoed["line"], "PATCH /api/1/configs/3 HTTP/1.1");
        assert_eq!(echoed["auth"], "Bearer t0k");
        assert_eq!(echoed["body"], r#"{"a":1}"#);
    }

    #[tokio::test]
    async fn error_statuses_and_empty_bodies_are_responses() {
        let port = echo_server().await;
        let missing = perform(&test_client(), request("GET", format!("http://127.0.0.1:{port}/missing"), None))
            .await
            .unwrap();
        assert_eq!((missing.status, missing.status_text.as_str()), (404, "Not Found"));
        let deleted = perform(&test_client(), request("DELETE", format!("http://127.0.0.1:{port}/x"), None))
            .await
            .unwrap();
        assert_eq!(deleted.status, 204);
        assert_eq!(deleted.body, "");
    }

    #[tokio::test]
    async fn rejects_bad_input_and_reports_network_errors() {
        let c = test_client();
        assert_eq!(perform(&c, request("GET", "file:///etc/passwd".into(), None)).await.unwrap_err().kind, "invalidArgument");
        assert_eq!(perform(&c, request("GET", "not a url".into(), None)).await.unwrap_err().kind, "invalidArgument");
        assert_eq!(perform(&c, request("BAD METHOD", "http://127.0.0.1:1/".into(), None)).await.unwrap_err().kind, "invalidArgument");
        // Nothing listens on a just-closed port.
        let port = {
            let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
            l.local_addr().unwrap().port()
        };
        let err = perform(&c, request("GET", format!("http://127.0.0.1:{port}/"), None)).await.unwrap_err();
        assert_eq!(err.kind, "network");
    }

    #[tokio::test]
    async fn times_out() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (_socket, _) = listener.accept().await.unwrap();
            tokio::time::sleep(Duration::from_secs(10)).await;
        });
        let mut req = request("GET", format!("http://127.0.0.1:{port}/"), None);
        req.timeout_ms = Some(200);
        assert_eq!(perform(&test_client(), req).await.unwrap_err().kind, "timeout");
    }
}
