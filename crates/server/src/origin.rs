//! The scheme and host the browser used, shared by the CSRF check and the OAuth callback so they agree behind a
//! proxy. The forwarded headers are trusted as Django's `USE_X_FORWARDED_HOST` and `SECURE_PROXY_SSL_HEADER` did.
use std::net::{IpAddr, Ipv6Addr, SocketAddr};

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

/// A proxy's own address is no use as a key, so behind one (a loopback or private peer) the last
/// `X-Forwarded-For` hop counts: the address that proxy saw. A direct client can't spoof it that way.
pub fn client_ip(headers: &HeaderMap, peer: Option<SocketAddr>) -> IpAddr {
    let peer = peer.map(|p| p.ip().to_canonical());
    let behind_proxy = peer.is_none_or(|ip| match ip {
        IpAddr::V4(v4) => v4.is_loopback() || v4.is_private(),
        IpAddr::V6(v6) => v6.is_loopback() || v6.is_unique_local(),
    });
    let forwarded = || {
        let value = headers.get_all("x-forwarded-for").iter().next_back()?.to_str().ok()?;
        value.rsplit(',').next()?.trim().parse::<IpAddr>().ok().map(|ip| ip.to_canonical())
    };
    behind_proxy.then(forwarded).flatten().or(peer).unwrap_or(IpAddr::V6(Ipv6Addr::UNSPECIFIED))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn client_ip_trusts_forwarded_only_from_a_proxy() {
        let mut h = HeaderMap::new();
        h.insert("x-forwarded-for", "198.51.100.7, 203.0.113.9".parse().unwrap());
        let proxy: SocketAddr = "10.0.0.2:5000".parse().unwrap();
        let direct: SocketAddr = "192.0.2.1:5000".parse().unwrap();
        assert_eq!(client_ip(&h, Some(proxy)), "203.0.113.9".parse::<IpAddr>().unwrap());
        assert_eq!(client_ip(&h, Some(direct)), "192.0.2.1".parse::<IpAddr>().unwrap());
        assert_eq!(client_ip(&HeaderMap::new(), Some(proxy)), "10.0.0.2".parse::<IpAddr>().unwrap());
        assert_eq!(client_ip(&h, None), "203.0.113.9".parse::<IpAddr>().unwrap());
    }
}
