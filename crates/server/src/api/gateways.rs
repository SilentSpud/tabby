//! Connections through the shared gateways. `POST /api/1/gateways/choose` picks a gateway, hands it a client token,
//! and answers with a relay ticket; the browser then opens `/api/1/gateways/connect`, and this server relays the
//! connection, answering the gateway's `hello` with the token itself. The token never reaches the browser, so
//! every connection runs through the relay and the caller's connection limit counts the open ones
//! (`tabby_core::gateways::limits`). Choosing needs a signed-in caller unless `CONNECTION_GATEWAY_REQUIRE_LOGIN`
//! is off.
use std::net::{IpAddr, Ipv6Addr, SocketAddr};
use std::time::{Duration, Instant};

use axum::extract::ws::{self, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, State};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, post};
use axum::{Extension, Json, Router};
use futures::{SinkExt, StreamExt};
use http::{HeaderMap, HeaderValue, StatusCode, header};
use serde_json::{Value, json};
use tabby_core::config::IpNet;
use tabby_core::gateways::limits::{Caller, Refusal};
use tabby_core::gateways::{ClientMessage as GwMessage, ClientStream, GatewayClient};
use tabby_core::{gateways, roles};

use crate::AppState;
use crate::auth::Auth;
use crate::error::{ApiError, ApiResult};

pub const LOGIN_REQUIRED: &str = "Log in to connect through a connection gateway.";
/// Where the browser opens the relay; the bridge resolves it against the API's origin.
pub const CONNECT_PATH: &str = "/api/1/gateways/connect";
pub const TICKET_EXPIRED: &str = "This connection request expired. Try connecting again.";
pub const GATEWAY_UNAVAILABLE: &str = "The connection gateway is unavailable right now.";
/// The bridge answers the relay's `hello` at once; this only covers a slow network.
const HELLO_TIMEOUT: Duration = Duration::from_secs(15);
/// The largest frame the browser may send. The bridge writes SSH packets, which are far smaller.
const MAX_FRAME: usize = 16 << 20;

pub fn routes() -> Router<AppState> {
    Router::new().route("/api/1/gateways/choose", post(choose)).route(CONNECT_PATH, any(connect))
}

/// A proxy's own address is no use as a key. With `TRUSTED_PROXIES` set, the rightmost `X-Forwarded-For` hop that
/// isn't one of them counts, and only a trusted peer's header is read. Without it, behind a loopback or private
/// peer the last hop counts: the address that proxy saw. A direct client can't spoof it either way.
fn client_ip(trusted: &[IpNet], headers: &HeaderMap, peer: Option<SocketAddr>) -> IpAddr {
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

fn too_many(refusal: Refusal) -> Response {
    let mut res = (StatusCode::TOO_MANY_REQUESTS, Json(json!({ "detail": refusal.message() }))).into_response();
    if let Some(after) = refusal.retry_after() {
        res.headers_mut().insert(header::RETRY_AFTER, HeaderValue::from(after.as_secs().max(1)));
    }
    res
}

async fn choose(
    State(state): State<AppState>,
    auth: Auth,
    headers: HeaderMap,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
) -> ApiResult<Response> {
    let user = auth.user().cloned();
    let caller = match &user {
        Some(u) => Caller::User(u.id),
        None if state.settings.gateway_require_login => return Err(ApiError::forbidden(LOGIN_REQUIRED)),
        None => Caller::Anonymous(client_ip(
            &state.settings.trusted_proxies,
            &headers,
            peer.map(|Extension(ConnectInfo(p))| p),
        )),
    };
    let limit = roles::resolve(&state.db, user.as_ref()).await?.connection_limit;
    let now = Instant::now();
    // Tickets nobody used give their slots back first
    state.gateway_tickets.sweep(now);
    let slot = match state.gateway_limits.admit(caller, limit, now) {
        Ok(slot) => slot,
        Err(refusal) => return Ok(too_many(refusal)),
    };
    // On failure the slot drops here, and with it the count
    let chosen = gateways::choose(&state.db, &state.settings.gateway_tls).await?;
    let g = chosen.gateway.clone();
    let ticket = state.gateway_tickets.issue(chosen, slot, now);
    Ok(Json(json!({
        "id": g.id,
        "url": CONNECT_PATH,
        "auth_token": ticket,
        "host": g.host,
        "port": g.port,
        "secure": g.secure,
    }))
    .into_response())
}

/// No login or CSRF check: the ticket is the credential, and only `choose` gives one out.
async fn connect(State(state): State<AppState>, upgrade: WebSocketUpgrade) -> Response {
    upgrade.max_message_size(MAX_FRAME).max_frame_size(MAX_FRAME).on_upgrade(move |socket| relay(state, socket))
}

fn service(msg: Value) -> ws::Message {
    ws::Message::Text(msg.to_string().into())
}

fn kind(text: &str) -> Option<String> {
    serde_json::from_str::<Value>(text).ok()?.get("_")?.as_str().map(str::to_owned)
}

/// The browser's `hello`, with the ticket where the gateway token used to be.
async fn ticket_from(browser: &mut WebSocket) -> Option<String> {
    loop {
        match browser.recv().await? {
            Ok(ws::Message::Text(text)) => {
                let msg: Value = serde_json::from_str(&text).ok()?;
                return (msg.get("_")? == "hello").then(|| msg.get("auth_token")?.as_str().map(str::to_owned))?;
            }
            Ok(ws::Message::Ping(_) | ws::Message::Pong(_)) => {}
            _ => return None,
        }
    }
}

async fn relay(state: AppState, mut browser: WebSocket) {
    // The same handshake a gateway starts with, so the bridge talks to the relay as to a gateway
    if browser.send(service(json!({ "_": "hello", "version": 1 }))).await.is_err() {
        return;
    }
    let id = tokio::time::timeout(HELLO_TIMEOUT, ticket_from(&mut browser)).await.ok().flatten();
    let Some(ticket) = id.and_then(|id| state.gateway_tickets.take(&id, Instant::now())) else {
        let _ = browser.send(service(json!({ "_": "error", "details": TICKET_EXPIRED }))).await;
        let _ = browser.close().await;
        return;
    };
    let gw = &ticket.chosen.gateway;
    let upstream = match GatewayClient::new(&state.settings.gateway_tls) {
        Ok(client) => client.connect_client(gw).await,
        Err(e) => Err(e),
    };
    let upstream = match upstream {
        Ok(ws) => ws,
        Err(e) => {
            tracing::warn!(gateway = gw.id, host = %gw.host, port = gw.port, "relay: gateway unavailable: {e:#}");
            let _ = browser.send(service(json!({ "_": "error", "details": GATEWAY_UNAVAILABLE }))).await;
            let _ = browser.close().await;
            return;
        }
    };
    pump(browser, upstream, &ticket.chosen.auth_token).await;
    // The slot goes with the ticket: the connection is closed
    drop(ticket);
}

/// Copies frames both ways until either side closes. The gateway's `hello` is answered here with the token;
/// a `hello` from the browser goes no further.
async fn pump(browser: WebSocket, upstream: ClientStream, token: &str) {
    let (mut to_browser, mut from_browser) = browser.split();
    let (mut to_gw, mut from_gw) = upstream.split();
    let mut greeted = false;
    loop {
        tokio::select! {
            msg = from_gw.next() => {
                let out = match msg {
                    Some(Ok(GwMessage::Text(text))) => {
                        if !greeted && kind(&text).as_deref() == Some("hello") {
                            greeted = true;
                            let hello = json!({ "_": "hello", "version": 1, "auth_token": token }).to_string();
                            if to_gw.send(GwMessage::text(hello)).await.is_err() {
                                break;
                            }
                            continue;
                        }
                        ws::Message::Text(text.as_str().into())
                    }
                    Some(Ok(GwMessage::Binary(data))) => ws::Message::Binary(data),
                    Some(Ok(GwMessage::Ping(_) | GwMessage::Pong(_) | GwMessage::Frame(_))) => continue,
                    Some(Ok(GwMessage::Close(_)) | Err(_)) | None => break,
                };
                if to_browser.send(out).await.is_err() {
                    break;
                }
            }
            msg = from_browser.next() => {
                let out = match msg {
                    Some(Ok(ws::Message::Text(text))) => {
                        if kind(&text).as_deref() == Some("hello") {
                            continue;
                        }
                        GwMessage::text(text.as_str())
                    }
                    Some(Ok(ws::Message::Binary(data))) => GwMessage::Binary(data),
                    Some(Ok(ws::Message::Ping(_) | ws::Message::Pong(_))) => continue,
                    Some(Ok(ws::Message::Close(_)) | Err(_)) | None => break,
                };
                if to_gw.send(out).await.is_err() {
                    break;
                }
            }
        }
    }
    let _ = tokio::time::timeout(Duration::from_secs(1), async {
        let _ = to_gw.close().await;
        let _ = to_browser.close().await;
    })
    .await;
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
