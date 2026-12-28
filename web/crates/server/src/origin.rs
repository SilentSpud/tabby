//! The scheme and host the browser used, shared by the CSRF check and the OAuth callback so they agree behind a
//! proxy. The forwarded headers are trusted as Django's `USE_X_FORWARDED_HOST` and `SECURE_PROXY_SSL_HEADER` did,
//! unless `TRUSTED_PROXIES` narrows that to its peers ([`drop_untrusted_forwarding`]).
use std::net::{IpAddr, Ipv6Addr, SocketAddr};

use axum::extract::{ConnectInfo, Request, State};
use axum::middleware::Next;
use axum::response::Response;
use http::{HeaderMap, HeaderName, header};
use tabby_core::config::IpNet;
use tabby_core::util;

use crate::AppState;
use crate::cookies;

const FORWARDED_HOST_PROTO: [HeaderName; 2] =
    [HeaderName::from_static("x-forwarded-host"), HeaderName::from_static("x-forwarded-proto")];

/// Outermost layer: with `TRUSTED_PROXIES` set, another peer's `X-Forwarded-Host` and `X-Forwarded-Proto` are
/// removed, so every reader (CSRF, OAuth callback, HSTS, cookies, the app origin split) falls back to `Host`
/// and plain HTTP. Unset, nothing changes: deployments behind a proxy relied on reading them from anyone.
pub async fn drop_untrusted_forwarding(State(state): State<AppState>, mut req: Request, next: Next) -> Response {
    strip_untrusted(&state.settings.trusted_proxies, &mut req);
    next.run(req).await
}

fn strip_untrusted(trusted: &[IpNet], req: &mut Request) {
    if trusted.is_empty() {
        return;
    }
    let peer = req.extensions().get::<ConnectInfo<SocketAddr>>().map(|ConnectInfo(p)| p.ip());
    if peer.is_some_and(|ip| trusted.iter().any(|net| net.contains(ip))) {
        return;
    }
    for name in FORWARDED_HOST_PROTO {
        req.headers_mut().remove(name);
    }
}

/// [`tabby_core::util::request_host`] from the request's headers.
pub fn request_host(headers: &HeaderMap) -> Option<&str> {
    let get = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    util::request_host(get("x-forwarded-host"), get(header::HOST.as_str()))
}

/// Scheme and host as the browser sees them; `localhost` without a host header.
pub fn request_origin(headers: &HeaderMap) -> (&'static str, String) {
    let scheme = if cookies::forwarded_https(headers) { "https" } else { "http" };
    (scheme, request_host(headers).unwrap_or("localhost").to_owned())
}

/// A proxy's own address is no use as a key. With `TRUSTED_PROXIES` set, the rightmost `X-Forwarded-For` hop that
/// isn't one of them counts, and only a trusted peer's header is read. Without it, behind a loopback or private
/// peer the last hop counts: the address that proxy saw. A direct client can't spoof it either way.
pub fn client_ip(trusted: &[IpNet], headers: &HeaderMap, peer: Option<SocketAddr>) -> IpAddr {
    let peer = peer.map(|p| p.ip().to_canonical());
    let hops = || {
        headers
            .get_all("x-forwarded-for")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|v| v.split(','))
            .map(|hop| hop.trim().parse::<IpAddr>().ok().map(|ip| ip.to_canonical()))
            .collect::<Vec<_>>()
    };
    let unspecified = IpAddr::V6(Ipv6Addr::UNSPECIFIED);
    if !trusted.is_empty() {
        let is_trusted = |ip: IpAddr| trusted.iter().any(|net| net.contains(ip));
        let Some(mut client) = peer else { return unspecified };
        for hop in hops().into_iter().rev() {
            if !is_trusted(client) {
                break;
            }
            // A hop that isn't an address ends the chain at the proxy that wrote it
            let Some(hop) = hop else { break };
            client = hop;
        }
        return client;
    }
    let behind_proxy = peer.is_none_or(|ip| match ip {
        IpAddr::V4(v4) => v4.is_loopback() || v4.is_private(),
        IpAddr::V6(v6) => v6.is_loopback() || v6.is_unique_local(),
    });
    let forwarded = || {
        let value = headers.get_all("x-forwarded-for").iter().next_back()?.to_str().ok()?;
        value.rsplit(',').next()?.trim().parse::<IpAddr>().ok().map(|ip| ip.to_canonical())
    };
    behind_proxy.then(forwarded).flatten().or(peer).unwrap_or(unspecified)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn forwarded_request(peer: Option<&str>) -> Request {
        let mut req = Request::builder()
            .header(header::HOST, "backend:8080")
            .header("x-forwarded-host", "tabby.example.com")
            .header("x-forwarded-proto", "https")
            .body(axum::body::Body::empty())
            .unwrap();
        if let Some(p) = peer {
            req.extensions_mut().insert(ConnectInfo(p.parse::<SocketAddr>().unwrap()));
        }
        req
    }

    #[test]
    fn forwarded_host_and_proto_only_from_trusted_peers() {
        let trusted = [IpNet::parse("10.0.0.0/8").unwrap()];
        let mut req = forwarded_request(Some("10.0.0.2:5000"));
        strip_untrusted(&trusted, &mut req);
        assert_eq!(request_origin(req.headers()), ("https", "tabby.example.com".to_owned()));
        for peer in [Some("192.168.0.9:5000"), None] {
            let mut req = forwarded_request(peer);
            strip_untrusted(&trusted, &mut req);
            assert_eq!(request_origin(req.headers()), ("http", "backend:8080".to_owned()));
        }
        // Unset: anyone's headers are read, as before
        let mut req = forwarded_request(Some("192.0.2.1:5000"));
        strip_untrusted(&[], &mut req);
        assert_eq!(request_origin(req.headers()), ("https", "tabby.example.com".to_owned()));
    }

    #[test]
    fn client_ip_trusts_forwarded_only_from_a_proxy() {
        let mut h = HeaderMap::new();
        h.insert("x-forwarded-for", "198.51.100.7, 203.0.113.9".parse().unwrap());
        let proxy: SocketAddr = "10.0.0.2:5000".parse().unwrap();
        let direct: SocketAddr = "192.0.2.1:5000".parse().unwrap();
        assert_eq!(client_ip(&[], &h, Some(proxy)), "203.0.113.9".parse::<IpAddr>().unwrap());
        assert_eq!(client_ip(&[], &h, Some(direct)), "192.0.2.1".parse::<IpAddr>().unwrap());
        assert_eq!(client_ip(&[], &HeaderMap::new(), Some(proxy)), "10.0.0.2".parse::<IpAddr>().unwrap());
        assert_eq!(client_ip(&[], &h, None), "203.0.113.9".parse::<IpAddr>().unwrap());
    }

    #[test]
    fn client_ip_with_trusted_proxies() {
        let ip = |s: &str| s.parse::<IpAddr>().unwrap();
        let trusted = [IpNet::parse("10.0.0.0/8").unwrap(), IpNet::parse("203.0.113.9").unwrap()];
        let mut h = HeaderMap::new();
        h.insert("x-forwarded-for", "6.6.6.6, 198.51.100.7, 203.0.113.9".parse().unwrap());
        let proxy: SocketAddr = "10.0.0.2:5000".parse().unwrap();
        // Two trusted hops are skipped; the spoofed first entry is never reached
        assert_eq!(client_ip(&trusted, &h, Some(proxy)), ip("198.51.100.7"));
        // A private peer outside the list is the client, header or not
        assert_eq!(client_ip(&trusted, &h, Some("192.168.0.9:1".parse().unwrap())), ip("192.168.0.9"));
        assert_eq!(client_ip(&trusted, &HeaderMap::new(), Some(proxy)), ip("10.0.0.2"));
        h.insert("x-forwarded-for", "junk, 10.1.1.1".parse().unwrap());
        assert_eq!(client_ip(&trusted, &h, Some(proxy)), ip("10.1.1.1"));
    }
}
