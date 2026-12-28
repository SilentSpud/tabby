//! # tabby-ws
//!
//! WebSocket client connections for tabby-websocket's profiles (`ws_connect`). Opened here rather
//! than in the webview so they can send handshake headers (ttyd's Basic auth, bearer tokens), use
//! the OS trust store or an opt-in for self-signed certificates, and send pings, none of which a
//! page's `WebSocket` can do.
//!
//! A connection is an ordinary app stream (`stream_write`, `stream_ack`, `stream_close`, ...).
//! Streams carry bytes and WebSockets carry messages, so both directions are framed as
//! `[kind: u8][length: u32 BE][payload]`:
//!
//! | kind | frontend → socket | socket → frontend |
//! | --- | --- | --- |
//! | [`KIND_BINARY`] | a binary message | a binary message |
//! | [`KIND_TEXT`] | a text message (UTF-8) | a text message |
//! | [`KIND_CLOSE`] | close with `code: u16 BE` + reason | the peer's close frame, same layout (empty without one) |
//! | [`KIND_ERROR`] | - | the connection failed: a UTF-8 message |
//!
//! After a close or an error the stream ends (`end` event); the frontend then closes it.

use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use tabby_stream::{IoOptions, StreamRegistry, StreamSink};
use tauri::Runtime;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::http::{HeaderName, HeaderValue, header};
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::{Message, client::IntoClientRequest};
use tokio_tungstenite::{Connector, connect_async_tls_with_config};

pub mod commands;
mod tls;

#[cfg(test)]
mod tests;

/// Frame kind: a binary message.
pub const KIND_BINARY: u8 = 0;
/// Frame kind: a text message.
pub const KIND_TEXT: u8 = 1;
/// Frame kind: a close frame.
pub const KIND_CLOSE: u8 = 2;
/// Frame kind: a connection failure, socket to frontend only.
pub const KIND_ERROR: u8 = 3;

/// Largest frame the frontend may send; a WebSocket message is never near this in a terminal.
const MAX_FRAME: usize = 16 * 1024 * 1024;
/// Room for the in-flight frames between the socket and the stream's credit-gated reader.
const PIPE_CAPACITY: usize = 64 * 1024;
/// How long a closing connection waits for the peer's close frame.
const CLOSE_GRACE: Duration = Duration::from_secs(5);
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(30);

/// Headers the handshake sets itself; overriding them would break it.
const RESERVED_HEADERS: &[&str] = &[
    "host",
    "connection",
    "upgrade",
    "sec-websocket-key",
    "sec-websocket-version",
    "sec-websocket-extensions",
    "sec-websocket-protocol",
];

/// The crate's Tauri commands, for the app's router.
pub fn command_set<R: Runtime>() -> tabby_stream::CommandSet<R> {
    tabby_stream::command_set!(crate::commands; ws_connect)
}

/// Failures of `ws_connect`; reaches the frontend with [`WsError::kind`] as its code.
#[derive(Debug, thiserror::Error)]
pub enum WsError {
    #[error("{0}")]
    InvalidArgs(String),
    #[error("connection timed out")]
    Timeout,
    #[error("{0}")]
    Connect(String),
    #[error("{0}")]
    Tls(String),
    #[error(transparent)]
    Stream(#[from] tabby_stream::Error),
}

impl WsError {
    /// Stable error code the frontend can match on, unlike the message.
    pub fn kind(&self) -> &str {
        match self {
            WsError::InvalidArgs(_) => "invalidArgument",
            WsError::Timeout => "timeout",
            WsError::Connect(_) => "io",
            WsError::Tls(_) => "tls",
            WsError::Stream(e) => &e.kind,
        }
    }
}

tabby_stream::impl_ipc_error_serialize!(WsError);

/// What to connect to and how.
#[derive(Debug, Default, Clone)]
pub struct ConnectOptions {
    pub url: String,
    pub protocols: Vec<String>,
    pub headers: Vec<(String, String)>,
    pub accept_invalid_certs: bool,
    pub timeout: Option<Duration>,
    /// Protocol-level pings while connected; `None` sends none.
    pub ping_interval: Option<Duration>,
}

/// Result of `ws_connect`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Connected {
    pub id: u32,
    /// The subprotocol the server chose, `""` for none.
    pub protocol: String,
}

/// Connects and registers the connection as a framed stream.
pub async fn connect(
    registry: &StreamRegistry,
    options: ConnectOptions,
    sink: Arc<dyn StreamSink>,
) -> Result<Connected, WsError> {
    let secure = match options
        .url
        .split_once("://")
        .map(|(s, _)| s.to_ascii_lowercase())
    {
        Some(s) if s == "wss" => true,
        Some(s) if s == "ws" => false,
        _ => {
            return Err(WsError::InvalidArgs(
                "the URL must start with ws:// or wss://".into(),
            ));
        }
    };
    let mut request = options
        .url
        .as_str()
        .into_client_request()
        .map_err(|e| WsError::InvalidArgs(e.to_string()))?;
    let headers = request.headers_mut();
    if !options.protocols.is_empty() {
        let value = HeaderValue::from_str(&options.protocols.join(", "))
            .map_err(|_| WsError::InvalidArgs("invalid subprotocol".into()))?;
        headers.insert(header::SEC_WEBSOCKET_PROTOCOL, value);
    }
    for (name, value) in &options.headers {
        let name = HeaderName::from_bytes(name.trim().as_bytes())
            .map_err(|_| WsError::InvalidArgs(format!("invalid header name {name:?}")))?;
        if RESERVED_HEADERS.contains(&name.as_str()) {
            return Err(WsError::InvalidArgs(format!(
                "the {name} header can't be set"
            )));
        }
        let value = HeaderValue::from_str(value.trim())
            .map_err(|_| WsError::InvalidArgs(format!("invalid value for header {name}")))?;
        headers.append(name, value);
    }

    let connector = if secure {
        Connector::Rustls(
            tls::client_config(options.accept_invalid_certs)
                .map_err(|e| WsError::Tls(e.to_string()))?,
        )
    } else {
        Connector::Plain
    };
    let handshake = connect_async_tls_with_config(request, None, true, Some(connector));
    let (ws, response) =
        tokio::time::timeout(options.timeout.unwrap_or(DEFAULT_TIMEOUT), handshake)
            .await
            .map_err(|_| WsError::Timeout)?
            .map_err(|e| WsError::Connect(describe_error(e)))?;
    let protocol = response
        .headers()
        .get(header::SEC_WEBSOCKET_PROTOCOL)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();

    let (app, stream_side) = tokio::io::duplex(PIPE_CAPACITY);
    let (rd, wr) = tokio::io::split(stream_side);
    let (id, _) = registry.spawn_io(rd, wr, sink, IoOptions::new("websocket"))?;
    spawn(pump(ws, app, options.ping_interval));
    Ok(Connected { id, protocol })
}

fn describe_error(error: tokio_tungstenite::tungstenite::Error) -> String {
    use tokio_tungstenite::tungstenite::Error;
    match error {
        Error::Http(response) => {
            let status = response.status();
            format!(
                "the server answered HTTP {} {}",
                status.as_u16(),
                status.canonical_reason().unwrap_or("")
            )
            .trim_end()
            .to_string()
        }
        other => other.to_string(),
    }
}

fn spawn<F>(future: F)
where
    F: std::future::Future<Output = ()> + Send + 'static,
{
    match tokio::runtime::Handle::try_current() {
        Ok(handle) => drop(handle.spawn(future)),
        Err(_) => drop(tauri::async_runtime::spawn(future)),
    }
}

/// Writes one `[kind][length u32 BE][payload]` frame.
pub async fn write_frame<W: AsyncWrite + Unpin>(
    out: &mut W,
    kind: u8,
    payload: &[u8],
) -> std::io::Result<()> {
    let len = u32::try_from(payload.len()).map_err(|_| std::io::Error::other("frame too large"))?;
    let mut header = [kind, 0, 0, 0, 0];
    header[1..].copy_from_slice(&len.to_be_bytes());
    out.write_all(&header).await?;
    out.write_all(payload).await
}

/// `Ok(None)` at a clean end of input.
pub async fn read_frame<R: AsyncRead + Unpin>(
    input: &mut R,
) -> std::io::Result<Option<(u8, Vec<u8>)>> {
    let kind = match input.read_u8().await {
        Ok(k) => k,
        Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e),
    };
    let len = input.read_u32().await? as usize;
    if len > MAX_FRAME {
        return Err(std::io::Error::other("frame too large"));
    }
    let mut payload = vec![0; len];
    input.read_exact(&mut payload).await?;
    Ok(Some((kind, payload)))
}

fn close_payload(frame: Option<&CloseFrame>) -> Vec<u8> {
    let Some(frame) = frame else {
        return Vec::new();
    };
    let mut payload = u16::from(frame.code).to_be_bytes().to_vec();
    payload.extend_from_slice(frame.reason.as_bytes());
    payload
}

fn to_message(kind: u8, payload: Vec<u8>) -> Option<Message> {
    match kind {
        KIND_BINARY => Some(Message::Binary(payload.into())),
        KIND_TEXT => String::from_utf8(payload)
            .ok()
            .map(|s| Message::Text(s.into())),
        KIND_CLOSE if payload.len() >= 2 => Some(Message::Close(Some(CloseFrame {
            code: u16::from_be_bytes([payload[0], payload[1]]).into(),
            reason: String::from_utf8_lossy(&payload[2..]).into_owned().into(),
        }))),
        KIND_CLOSE => Some(Message::Close(None)),
        _ => None,
    }
}

/// Moves messages between the socket and the stream's end of the pipe until either side is done.
async fn pump<S, P>(ws: S, app: P, ping_interval: Option<Duration>)
where
    S: futures_util::Stream<Item = Result<Message, tokio_tungstenite::tungstenite::Error>>
        + futures_util::Sink<Message, Error = tokio_tungstenite::tungstenite::Error>
        + Send
        + 'static,
    P: AsyncRead + AsyncWrite + Send + 'static,
{
    let (mut ws_tx, mut ws_rx) = ws.split();
    let (mut app_rd, mut app_wr) = tokio::io::split(app);
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Message>();

    // Frontend → socket. Ends when the frontend closed the stream (EOF) or asked to close.
    let mut reader = tokio::spawn(async move {
        loop {
            match read_frame(&mut app_rd).await {
                Ok(Some((kind, payload))) => {
                    let Some(message) = to_message(kind, payload) else {
                        continue;
                    };
                    let close = matches!(message, Message::Close(_));
                    if out_tx.send(message).is_err() || close {
                        return;
                    }
                }
                _ => {
                    let _ = out_tx.send(Message::Close(None));
                    return;
                }
            }
        }
    });

    let writer = tokio::spawn(async move {
        let mut ticker =
            ping_interval.map(|d| tokio::time::interval_at(tokio::time::Instant::now() + d, d));
        loop {
            let message = tokio::select! {
                m = out_rx.recv() => m,
                _ = async { ticker.as_mut().unwrap().tick().await }, if ticker.is_some() => {
                    Some(Message::Ping(Vec::new().into()))
                }
            };
            let Some(message) = message else { return };
            let close = matches!(message, Message::Close(_));
            if ws_tx.send(message).await.is_err() || close {
                return;
            }
        }
    });

    let mut closing = false;
    loop {
        let next = if closing {
            match tokio::time::timeout(CLOSE_GRACE, ws_rx.next()).await {
                Ok(next) => next,
                Err(_) => break,
            }
        } else {
            tokio::select! {
                next = ws_rx.next() => next,
                _ = &mut reader => {
                    closing = true;
                    continue;
                }
            }
        };
        let written = match next {
            Some(Ok(Message::Binary(data))) => write_frame(&mut app_wr, KIND_BINARY, &data).await,
            Some(Ok(Message::Text(text))) => {
                write_frame(&mut app_wr, KIND_TEXT, text.as_bytes()).await
            }
            Some(Ok(Message::Close(frame))) => {
                // The library answers the close; the next read ends the stream
                write_frame(&mut app_wr, KIND_CLOSE, &close_payload(frame.as_ref())).await
            }
            Some(Ok(_)) => Ok(()),
            Some(Err(e)) => {
                let _ = write_frame(&mut app_wr, KIND_ERROR, describe_error(e).as_bytes()).await;
                break;
            }
            None => break,
        };
        if written.is_err() {
            // The frontend is gone; still let the server see a close
            closing = true;
        }
    }
    reader.abort();
    writer.abort();
    let _ = app_wr.shutdown().await;
}
