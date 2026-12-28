//! `tabby gateway serve`: the WebSocket to TCP gateway, a port of `Eugeny/tabby-connection-gateway` (MIT) that
//! speaks the same protocol, so either end can be swapped. A client says `hello` with a token, gets `ready`, asks to
//! `connect`, gets `connected`, and from then on binary frames are the TCP stream. The admin port, behind mTLS,
//! takes one-time client tokens (`authorize-client`).
use std::future::Future;
use std::io;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::Context;
use futures::{SinkExt, StreamExt};
use rustls::RootCertStore;
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer};
use rustls::server::WebPkiClientVerifier;
use serde_json::{Value, json};
use subtle::ConstantTimeEq;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::{MissedTickBehavior, interval_at, timeout};
use tokio_rustls::TlsAcceptor;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;

use super::{Io, provider};
use crate::config::IpNet;

/// The relay's frame limit too (`api/gateways.rs`).
const MAX_FRAME: usize = 16 << 20;
const READ_BUFFER: usize = 32 << 10;

type Socket = WebSocketStream<Box<dyn Io>>;

/// What `private` stands for in [`Targets::parse`].
const PRIVATE: &[&str] = &[
    "0.0.0.0/8",
    "10.0.0.0/8",
    "100.64.0.0/10",
    "127.0.0.0/8",
    "169.254.0.0/16",
    "172.16.0.0/12",
    "192.168.0.0/16",
    "::1",
    "fc00::/7",
    "fe80::/10",
];

/// Which addresses clients may connect to; everything by default.
#[derive(Clone, Debug, Default)]
pub struct Targets {
    allow: Vec<IpNet>,
    block: Vec<IpNet>,
}

impl Targets {
    /// Addresses, CIDR blocks, or `private` for loopback, link-local and private networks.
    pub fn parse(allow: &[String], block: &[String]) -> anyhow::Result<Self> {
        let nets = |list: &[String]| -> anyhow::Result<Vec<IpNet>> {
            let mut out = vec![];
            for item in list.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
                if item == "private" {
                    out.extend(PRIVATE.iter().filter_map(|n| IpNet::parse(n)));
                } else {
                    out.push(IpNet::parse(item).with_context(|| format!("{item} is not an address or CIDR block"))?);
                }
            }
            Ok(out)
        };
        Ok(Targets { allow: nets(allow)?, block: nets(block)? })
    }

    /// Whether `ip` passes both lists; the unspecified address is judged as loopback.
    pub fn permits(&self, ip: IpAddr) -> bool {
        // Connecting to the unspecified address reaches this machine
        let ip = match ip.to_canonical() {
            IpAddr::V4(v4) if v4.is_unspecified() => Ipv4Addr::LOCALHOST.into(),
            IpAddr::V6(v6) if v6.is_unspecified() => Ipv6Addr::LOCALHOST.into(),
            ip => ip,
        };
        let within = |nets: &[IpNet]| nets.iter().any(|n| n.contains(ip));
        (self.allow.is_empty() || within(&self.allow)) && !within(&self.block)
    }
}

/// The gateway's timeouts.
#[derive(Clone, Debug)]
pub struct Timings {
    /// From accepting a connection to its `connect` request.
    pub handshake: Duration,
    /// Per address of the target.
    pub connect: Duration,
    pub ping: Duration,
    /// Without a frame for this long, not even a pong, the client is gone.
    pub silence: Duration,
    /// How long a one-time token waits for its client; Python kept them until a restart.
    pub token: Duration,
}

impl Default for Timings {
    fn default() -> Self {
        Timings {
            handshake: Duration::from_secs(30),
            connect: Duration::from_secs(30),
            ping: Duration::from_secs(20),
            silence: Duration::from_secs(60),
            token: Duration::from_secs(120),
        }
    }
}

/// The connection gateway run by `tabby gateway serve`.
pub struct GatewayServer {
    /// `--no-auth`: anyone who reaches the port may connect.
    open: bool,
    permanent_token: Option<String>,
    one_time: Mutex<Vec<(String, Instant)>>,
    targets: Targets,
    timings: Timings,
}

/// PEM files for a listener. With `client_ca`, clients must present a certificate it signed.
pub fn tls_acceptor(cert: &Path, key: &Path, client_ca: Option<&Path>) -> anyhow::Result<TlsAcceptor> {
    let read = |path: &Path| -> anyhow::Result<Vec<CertificateDer<'static>>> {
        let certs = CertificateDer::pem_file_iter(path)
            .and_then(Iterator::collect::<Result<Vec<_>, _>>)
            .with_context(|| format!("reading certificates from {}", path.display()))?;
        anyhow::ensure!(!certs.is_empty(), "{} holds no certificate", path.display());
        Ok(certs)
    };
    let builder = rustls::ServerConfig::builder_with_provider(provider()).with_safe_default_protocol_versions()?;
    let builder = match client_ca {
        Some(ca) => {
            let mut roots = RootCertStore::empty();
            for cert in read(ca)? {
                roots.add(cert).with_context(|| format!("using {} as a CA", ca.display()))?;
            }
            builder.with_client_cert_verifier(
                WebPkiClientVerifier::builder_with_provider(Arc::new(roots), provider()).build()?,
            )
        }
        None => builder.with_no_client_auth(),
    };
    let key_der =
        PrivateKeyDer::from_pem_file(key).with_context(|| format!("reading a private key from {}", key.display()))?;
    let config = builder
        .with_single_cert(read(cert)?, key_der)
        .with_context(|| format!("using {} with {}", cert.display(), key.display()))?;
    Ok(TlsAcceptor::from(Arc::new(config)))
}

impl GatewayServer {
    /// `permanent_token` works any number of times, next to the one-time tokens from the admin port.
    pub fn new(permanent_token: Option<String>, targets: Targets) -> Self {
        GatewayServer { open: false, permanent_token, one_time: Mutex::default(), targets, timings: Timings::default() }
    }

    /// Accepts every client that can reach the port (`--no-auth`).
    pub fn without_auth(targets: Targets) -> Self {
        GatewayServer { open: true, ..Self::new(None, targets) }
    }

    /// Replaces the default timeouts.
    pub fn with_timings(mut self, timings: Timings) -> Self {
        self.timings = timings;
        self
    }

    /// Serves clients on `listener` forever, over TLS when `tls` is given; connection errors are only logged.
    pub async fn run_clients(self: Arc<Self>, listener: TcpListener, tls: Option<TlsAcceptor>) {
        accept(listener, move |tcp, peer| {
            let (server, tls) = (self.clone(), tls.clone());
            async move {
                match server.client(tcp, tls).await {
                    Ok(()) => tracing::debug!(%peer, "gateway: connection closed"),
                    Err(e) => tracing::info!(%peer, "gateway: {e:#}"),
                }
            }
        })
        .await;
    }

    /// The admin port has no other check than its TLS, so it takes an acceptor that requires client certificates.
    pub async fn run_admin(self: Arc<Self>, listener: TcpListener, tls: TlsAcceptor) {
        accept(listener, move |tcp, peer| {
            let (server, tls) = (self.clone(), tls.clone());
            async move {
                match timeout(server.timings.handshake, server.admin(tcp, tls)).await {
                    Ok(Ok(())) => {}
                    Ok(Err(e)) => tracing::info!(%peer, "gateway admin: {e:#}"),
                    Err(_) => tracing::info!(%peer, "gateway admin: no request in time"),
                }
            }
        })
        .await;
    }

    fn authorize(&self, token: String) {
        let now = Instant::now();
        let mut tokens = self.one_time.lock().unwrap();
        tokens.retain(|(_, expires)| *expires > now);
        tokens.push((token, now + self.timings.token));
    }

    /// Uses up a one-time token.
    fn accepts(&self, token: &str) -> bool {
        let same = |t: &str| bool::from(t.as_bytes().ct_eq(token.as_bytes()));
        if self.permanent_token.as_deref().is_some_and(same) {
            return true;
        }
        let now = Instant::now();
        let mut tokens = self.one_time.lock().unwrap();
        tokens.retain(|(_, expires)| *expires > now);
        let found = tokens.iter().position(|(t, _)| same(t));
        found.map(|i| tokens.swap_remove(i)).is_some()
    }

    async fn client(&self, tcp: TcpStream, tls: Option<TlsAcceptor>) -> anyhow::Result<()> {
        let (mut ws, host, port) = match timeout(self.timings.handshake, self.handshake(tcp, tls)).await {
            Ok(Ok(Some(ready))) => ready,
            Ok(Ok(None)) => return Ok(()),
            Ok(Err(e)) => return Err(e),
            Err(_) => anyhow::bail!("no connection request in time"),
        };
        let target = match self.dial(&host, port).await {
            Ok(target) => target,
            Err(e) => {
                refuse(&mut ws, "connection-failed", &e.to_string()).await;
                return Err(e.context(format!("connecting to {host}:{port}")));
            }
        };
        tracing::debug!(host, port, "gateway: connected");
        send(&mut ws, json!({ "_": "connected" })).await?;
        self.pump(ws, target).await;
        Ok(())
    }

    /// Up to the client's `connect`; `None` once it was told why not, or left.
    async fn handshake(
        &self,
        tcp: TcpStream,
        tls: Option<TlsAcceptor>,
    ) -> anyhow::Result<Option<(Socket, String, u16)>> {
        let mut ws = open(tcp, tls).await?;
        send(&mut ws, json!({ "_": "hello", "version": 1, "auth_required": !self.open })).await?;
        let Some(hello) = receive(&mut ws).await? else { return Ok(None) };
        if hello["_"] != "hello" {
            refuse(&mut ws, "expected-hello", "The gateway expected a hello message.").await;
            return Ok(None);
        }
        if !self.open {
            match hello["auth_token"].as_str().filter(|t| !t.is_empty()) {
                None => {
                    refuse(&mut ws, "expected-auth-token", "This gateway needs an auth token.").await;
                    anyhow::bail!("no auth token");
                }
                Some(token) if !self.accepts(token) => {
                    refuse(&mut ws, "incorrect-auth-token", "The gateway didn't accept the auth token.").await;
                    anyhow::bail!("incorrect auth token");
                }
                Some(_) => {}
            }
        }
        send(&mut ws, json!({ "_": "ready" })).await?;
        let Some(request) = receive(&mut ws).await? else { return Ok(None) };
        let port = &request["port"];
        // Python took the port as a string too
        let port = port.as_u64().and_then(|p| u16::try_from(p).ok()).or_else(|| port.as_str()?.parse().ok());
        match (request["_"] == "connect", request["host"].as_str().filter(|h| !h.is_empty()), port) {
            (true, Some(host), Some(port)) => {
                let host = host.to_owned();
                Ok(Some((ws, host, port)))
            }
            _ => {
                refuse(&mut ws, "expected-connect", "The gateway expected a host and port to connect to.").await;
                Ok(None)
            }
        }
    }

    /// Checks the resolved addresses, not the name, and connects to those same addresses.
    async fn dial(&self, host: &str, port: u16) -> anyhow::Result<TcpStream> {
        let host = host.trim_start_matches('[').trim_end_matches(']');
        let resolved = timeout(self.timings.connect, tokio::net::lookup_host((host, port)))
            .await
            .map_err(|_| anyhow::anyhow!("Looking up {host} timed out"))??;
        let mut failure = None;
        let mut refused = false;
        for addr in resolved {
            if !self.targets.permits(addr.ip()) {
                refused = true;
                continue;
            }
            match timeout(self.timings.connect, TcpStream::connect(addr)).await {
                Ok(Ok(tcp)) => {
                    let _ = tcp.set_nodelay(true);
                    return Ok(tcp);
                }
                Ok(Err(e)) => failure = Some(e.into()),
                Err(_) => failure = Some(anyhow::anyhow!("Connecting to {host} timed out")),
            }
        }
        Err(failure.unwrap_or_else(|| {
            if refused {
                anyhow::anyhow!("This gateway doesn't allow connections to {host}")
            } else {
                anyhow::anyhow!("No address found for {host}")
            }
        }))
    }

    /// Copies both ways until either side ends, then closes both.
    async fn pump(&self, ws: Socket, target: TcpStream) {
        let (mut to_client, mut from_client) = ws.split();
        let (mut from_target, mut to_target) = target.into_split();
        let down = async {
            let mut buf = vec![0; READ_BUFFER];
            let mut ping = interval_at(tokio::time::Instant::now() + self.timings.ping, self.timings.ping);
            ping.set_missed_tick_behavior(MissedTickBehavior::Delay);
            loop {
                let msg = tokio::select! {
                    read = from_target.read(&mut buf) => match read {
                        Ok(0) | Err(_) => return,
                        Ok(n) => Message::binary(buf[..n].to_vec()),
                    },
                    _ = ping.tick() => Message::Ping(Default::default()),
                };
                if to_client.send(msg).await.is_err() {
                    return;
                }
            }
        };
        let up = async {
            // The clock runs only while reading: a target slow to take data doesn't make the client look gone
            while let Ok(Some(Ok(msg))) = timeout(self.timings.silence, from_client.next()).await {
                match msg {
                    Message::Binary(data) => {
                        if to_target.write_all(&data).await.is_err() {
                            return;
                        }
                    }
                    Message::Ping(_) | Message::Pong(_) => {}
                    _ => return,
                }
            }
        };
        tokio::select! {
            () = down => {}
            () = up => {}
        }
        drop((from_target, to_target));
        // Reading to the end keeps a reset from overtaking the last of the target's output
        let _ = timeout(Duration::from_secs(1), async {
            let _ = to_client.close().await;
            while let Some(Ok(_)) = from_client.next().await {}
        })
        .await;
    }

    async fn admin(&self, tcp: TcpStream, tls: TlsAcceptor) -> anyhow::Result<()> {
        let mut ws = open(tcp, Some(tls)).await?;
        send(&mut ws, json!({ "_": "hello", "version": 1 })).await?;
        // A probe leaves without asking for anything
        let Some(msg) = receive(&mut ws).await? else { return Ok(()) };
        if msg["_"] != "authorize-client" {
            refuse(&mut ws, "unexpected-command", "Unknown admin command.").await;
            anyhow::bail!("unexpected command");
        }
        let Some(token) = msg["token"].as_str().filter(|t| !t.is_empty()) else {
            refuse(&mut ws, "expected-token", "A client token is missing.").await;
            anyhow::bail!("no client token");
        };
        self.authorize(token.to_owned());
        tracing::debug!("gateway admin: added a client token");
        let _ = ws.close(None).await;
        Ok(())
    }
}

async fn accept<F: Future<Output = ()> + Send + 'static>(
    listener: TcpListener,
    handle: impl Fn(TcpStream, SocketAddr) -> F,
) {
    loop {
        match listener.accept().await {
            Ok((tcp, peer)) => {
                let _ = tcp.set_nodelay(true);
                tokio::spawn(handle(tcp, peer));
            }
            Err(e) => {
                // Usually EMFILE: back off instead of spinning
                tracing::warn!("gateway: accept failed: {e}");
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        }
    }
}

async fn open(tcp: TcpStream, tls: Option<TlsAcceptor>) -> anyhow::Result<Socket> {
    let io: Box<dyn Io> = match tls {
        Some(tls) => Box::new(tls.accept(tcp).await.context("TLS handshake")?),
        None => Box::new(tcp),
    };
    let config = WebSocketConfig::default().max_message_size(Some(MAX_FRAME)).max_frame_size(Some(MAX_FRAME));
    tokio_tungstenite::accept_async_with_config(io, Some(config)).await.context("WebSocket handshake")
}

async fn send(ws: &mut Socket, msg: Value) -> anyhow::Result<()> {
    Ok(ws.send(Message::text(msg.to_string())).await?)
}

/// The next service message, `Null` if it isn't JSON text, `None` if the client left.
async fn receive(ws: &mut Socket) -> anyhow::Result<Option<Value>> {
    loop {
        return match ws.next().await {
            Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
            Some(Ok(Message::Text(text))) => Ok(Some(serde_json::from_str(&text).unwrap_or(Value::Null))),
            Some(Ok(Message::Close(_))) | None => Ok(None),
            Some(Ok(_)) => Ok(Some(Value::Null)),
            Some(Err(e)) => Err(e.into()),
        };
    }
}

/// `code` is the protocol's; Tabby shows `details`.
async fn refuse(ws: &mut Socket, code: &str, details: &str) {
    let _ = timeout(Duration::from_secs(1), async {
        let _ = send(ws, json!({ "_": "error", "code": code, "details": details })).await;
        let _ = ws.close(None).await;
        while let Some(Ok(_)) = ws.next().await {}
    })
    .await;
}

/// Binds `host:port`, naming the address in the error.
pub async fn bind(host: &str, port: u16) -> anyhow::Result<TcpListener> {
    let bound: io::Result<TcpListener> = TcpListener::bind((host, port)).await;
    bound.with_context(|| format!("binding {host}:{port}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn targets(allow: &[&str], block: &[&str]) -> Targets {
        let owned = |l: &[&str]| l.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        Targets::parse(&owned(allow), &owned(block)).unwrap()
    }

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    #[test]
    fn everything_is_reachable_by_default() {
        let t = Targets::default();
        assert!(t.permits(ip("127.0.0.1")) && t.permits(ip("8.8.8.8")) && t.permits(ip("::1")));
    }

    #[test]
    fn private_covers_every_way_to_this_machine_and_its_networks() {
        let t = targets(&[], &["private"]);
        for inside in [
            "127.0.0.1",
            "0.0.0.0",
            "::",
            "::1",
            "::ffff:127.0.0.1",
            "::ffff:10.1.2.3",
            "10.0.0.1",
            "172.31.0.1",
            "192.168.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "fd00::1",
            "fe80::1",
        ] {
            assert!(!t.permits(ip(inside)), "{inside}");
        }
        for outside in ["8.8.8.8", "172.32.0.1", "2001:4860:4860::8888"] {
            assert!(t.permits(ip(outside)), "{outside}");
        }
    }

    #[test]
    fn a_block_wins_over_an_allow() {
        let t = targets(&["10.0.0.0/8"], &["10.0.0.5"]);
        assert!(t.permits(ip("10.0.0.4")));
        assert!(!t.permits(ip("10.0.0.5")) && !t.permits(ip("8.8.8.8")));
        assert!(Targets::parse(&["example.org".to_owned()], &[]).is_err());
    }

    #[test]
    fn one_time_tokens_work_once_and_expire() {
        let server = GatewayServer::new(Some("permanent".into()), Targets::default());
        server.authorize("once".into());
        assert!(server.accepts("once") && !server.accepts("once"));
        assert!(server.accepts("permanent") && server.accepts("permanent"));
        assert!(!server.accepts("") && !server.accepts("perm"));

        let timings = Timings { token: Duration::ZERO, ..Default::default() };
        let server = GatewayServer::new(None, Targets::default()).with_timings(timings);
        server.authorize("late".into());
        assert!(!server.accepts("late"));
    }
}
