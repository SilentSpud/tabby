//! Minimal byte-stream abstraction (CONTRACTS 2.1), local to tabby-ssh until
//! `crates/tabby-stream` (rust-core) lands.
//!
//! It is shaped after the contract so that it can be swapped for tabby-stream's
//! trait and registry with mechanical edits:
//! - [`ByteStream`] is the per-stream object (`write`, `resize`, `eof`, `close`, `ack`);
//! - [`StreamOutput`] is the producer side: raw output to an `onData` sink, JSON
//!   [`StreamEvent`]s to an `onEvent` sink, credit-based backpressure;
//! - the `ssh_stream_*` commands in `commands.rs` map 1:1 onto `stream_*`.
//!
//! Sinks are plain closures so the core is testable without a webview; `commands.rs`
//! adapts `tauri::ipc::Channel`s into them.
//!
//! One addition to the contract: every event carries `position`, the number of
//! output bytes sent on `onData` before it. `onData` and `onEvent` are two IPC
//! channels with no ordering between them, so without it the frontend could see
//! `eof`/`closed` before the last output chunk. The TS shim holds an event back
//! until it has received `position` bytes.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};

use async_trait::async_trait;
use bytes::Bytes;
use serde::Serialize;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

use crate::error::{Error, Result};

/// Pause output once this much is unacknowledged by the frontend ...
pub const MAX_UNACKED: usize = 4 * 1024 * 1024;
/// ... and resume once it drops below this.
pub const LOW_WATER: usize = 1024 * 1024;
/// Largest single output message (coalescing limit).
pub const MAX_CHUNK: usize = 64 * 1024;

/// Receives raw output bytes (`InvokeResponseBody::Raw` in the app).
pub type DataSink = Arc<dyn Fn(Vec<u8>) + Send + Sync>;
/// Receives JSON events.
pub type EventSink<E> = Arc<dyn Fn(E) + Send + Sync>;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "event", content = "data", rename_all = "camelCase")]
pub enum StreamEvent {
    /// Remote process exited (`exit-status` / `exit-signal` on SSH channels).
    #[serde(rename_all = "camelCase")]
    Exit {
        code: Option<u32>,
        signal: Option<String>,
        core_dumped: Option<bool>,
        error_message: Option<String>,
    },
    Error { message: String },
    /// The remote side sent EOF (no more output will follow).
    Eof,
    /// Stderr and other extended data streams; `data` is base64.
    ExtendedData { ext: u32, data: String },
    /// Terminal event: the stream is gone.
    Closed,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct StreamEventEnvelope {
    #[serde(flatten)]
    pub event: StreamEvent,
    /// Output bytes sent before this event.
    pub position: u64,
}

/// A registered byte stream.
#[async_trait]
pub trait ByteStream: Send + Sync {
    async fn write(&self, data: Bytes) -> Result<()>;
    async fn resize(&self, _cols: u32, _rows: u32) -> Result<()> {
        Ok(())
    }
    /// Half-close: no more input will be written.
    async fn eof(&self) -> Result<()> {
        Ok(())
    }
    async fn close(&self) -> Result<()>;
    /// The frontend has consumed `bytes` of output.
    fn ack(&self, bytes: usize);
}

/// Credit-based backpressure, the semantics of `app/lib/pty.ts`: the producer
/// pauses once more than `max` bytes are unacknowledged and resumes below `low`.
#[derive(Debug)]
pub struct Credit {
    unacked: AtomicUsize,
    notify: Notify,
    max: usize,
    low: usize,
}

impl Default for Credit {
    fn default() -> Self {
        Self::new(MAX_UNACKED, LOW_WATER)
    }
}

impl Credit {
    pub fn new(max: usize, low: usize) -> Self {
        Self {
            unacked: AtomicUsize::new(0),
            notify: Notify::new(),
            max,
            low,
        }
    }

    pub fn unacked(&self) -> usize {
        self.unacked.load(Ordering::SeqCst)
    }

    pub fn ack(&self, bytes: usize) {
        let _ = self
            .unacked
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |v| {
                Some(v.saturating_sub(bytes))
            });
        if self.unacked() <= self.low {
            self.notify.notify_waiters();
        }
    }

    /// Account for `bytes` sent; waits while over the limit. Returns early when
    /// `cancel` fires.
    pub async fn consume(&self, bytes: usize, cancel: &CancellationToken) {
        let now = self.unacked.fetch_add(bytes, Ordering::SeqCst) + bytes;
        if now <= self.max {
            return;
        }
        loop {
            let notified = self.notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if self.unacked() <= self.low {
                return;
            }
            tokio::select! {
                _ = notified => {}
                _ = cancel.cancelled() => return,
            }
        }
    }
}

/// Producer side of a stream: output, events, backpressure.
pub struct StreamOutput {
    data: DataSink,
    events: EventSink<StreamEventEnvelope>,
    position: AtomicU64,
    closed: AtomicBool,
    pub credit: Credit,
    /// Fires when the stream is closed from either side; pumps stop on it.
    pub cancel: CancellationToken,
}

impl StreamOutput {
    pub fn new(data: DataSink, events: EventSink<StreamEventEnvelope>) -> Arc<Self> {
        Arc::new(Self {
            data,
            events,
            position: AtomicU64::new(0),
            closed: AtomicBool::new(false),
            credit: Credit::default(),
            cancel: CancellationToken::new(),
        })
    }

    /// Send output and wait for credit.
    pub async fn data(&self, bytes: Vec<u8>) {
        if bytes.is_empty() || self.is_closed() {
            return;
        }
        let len = bytes.len();
        self.position.fetch_add(len as u64, Ordering::SeqCst);
        (self.data)(bytes);
        self.credit.consume(len, &self.cancel).await;
    }

    pub fn event(&self, event: StreamEvent) {
        if self.is_closed() {
            return;
        }
        let is_close = event == StreamEvent::Closed;
        if is_close && self.closed.swap(true, Ordering::SeqCst) {
            return;
        }
        (self.events)(StreamEventEnvelope {
            event,
            position: self.position.load(Ordering::SeqCst),
        });
        if is_close {
            self.cancel.cancel();
        }
    }

    /// Emit `closed` once (no-op if already closed).
    pub fn close(&self) {
        self.event(StreamEvent::Closed);
    }

    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }
}

/// A [`ByteStream`] over any duplex IO object (agent sockets, pipes).
pub struct IoStream {
    writer: tokio::sync::Mutex<Option<Box<dyn AsyncWrite + Send + Unpin>>>,
    output: Arc<StreamOutput>,
}

impl IoStream {
    /// Starts pumping `io`'s output; `on_end` runs once the stream is closed.
    pub fn spawn<T>(io: T, output: Arc<StreamOutput>, on_end: impl FnOnce() + Send + 'static) -> Arc<Self>
    where
        T: AsyncRead + AsyncWrite + Send + 'static,
    {
        let (mut reader, writer) = tokio::io::split(io);
        let this = Arc::new(Self {
            writer: tokio::sync::Mutex::new(Some(Box::new(writer))),
            output: output.clone(),
        });
        tokio::spawn(async move {
            let mut buf = vec![0u8; MAX_CHUNK];
            loop {
                let n = tokio::select! {
                    r = reader.read(&mut buf) => r,
                    _ = output.cancel.cancelled() => break,
                };
                match n {
                    Ok(0) => {
                        output.event(StreamEvent::Eof);
                        break;
                    }
                    Ok(n) => output.data(buf[..n].to_vec()).await,
                    Err(e) => {
                        output.event(StreamEvent::Error {
                            message: e.to_string(),
                        });
                        break;
                    }
                }
            }
            output.close();
            on_end();
        });
        this
    }
}

#[async_trait]
impl ByteStream for IoStream {
    async fn write(&self, data: Bytes) -> Result<()> {
        let mut w = self.writer.lock().await;
        let w = w
            .as_mut()
            .ok_or_else(|| Error::new("closed", "stream is closed for writing"))?;
        w.write_all(&data).await?;
        w.flush().await?;
        Ok(())
    }

    async fn eof(&self) -> Result<()> {
        if let Some(mut w) = self.writer.lock().await.take() {
            w.shutdown().await?;
        }
        Ok(())
    }

    async fn close(&self) -> Result<()> {
        if let Some(mut w) = self.writer.lock().await.take() {
            let _ = w.shutdown().await;
        }
        self.output.close();
        Ok(())
    }

    fn ack(&self, bytes: usize) {
        self.output.credit.ack(bytes);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;
    use std::time::Duration;

    #[test]
    fn event_serialization_matches_contract() {
        let ev = |event| {
            serde_json::to_value(StreamEventEnvelope { event, position: 7 }).unwrap()
        };
        assert_eq!(
            ev(StreamEvent::Closed),
            serde_json::json!({"event": "closed", "position": 7})
        );
        assert_eq!(
            ev(StreamEvent::Exit {
                code: Some(3),
                signal: None,
                core_dumped: None,
                error_message: None
            }),
            serde_json::json!({"event": "exit", "data": {"code": 3, "signal": null, "coreDumped": null, "errorMessage": null}, "position": 7})
        );
        assert_eq!(
            ev(StreamEvent::ExtendedData {
                ext: 1,
                data: "aGk=".into()
            }),
            serde_json::json!({"event": "extendedData", "data": {"ext": 1, "data": "aGk="}, "position": 7})
        );
    }

    #[tokio::test]
    async fn credit_pauses_and_resumes() {
        let credit = Arc::new(Credit::new(10, 4));
        let cancel = CancellationToken::new();
        credit.consume(8, &cancel).await; // under the limit: no wait
        let c2 = credit.clone();
        let cancel2 = cancel.clone();
        let blocked = tokio::spawn(async move { c2.consume(8, &cancel2).await });
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!blocked.is_finished(), "producer must pause above max");
        credit.ack(10); // 16 -> 6, still above low water
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!blocked.is_finished(), "producer must wait for low water");
        credit.ack(3); // 3 <= 4
        tokio::time::timeout(Duration::from_secs(1), blocked)
            .await
            .unwrap()
            .unwrap();
    }

    #[tokio::test]
    async fn credit_wait_is_cancellable() {
        let credit = Credit::new(1, 0);
        let cancel = CancellationToken::new();
        cancel.cancel();
        tokio::time::timeout(Duration::from_secs(1), credit.consume(100, &cancel))
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn output_positions_and_single_close() {
        let events = Arc::new(Mutex::new(Vec::new()));
        let data = Arc::new(Mutex::new(Vec::new()));
        let (e2, d2) = (events.clone(), data.clone());
        let out = StreamOutput::new(
            Arc::new(move |b| d2.lock().unwrap().push(b)),
            Arc::new(move |e| e2.lock().unwrap().push(e)),
        );
        out.data(b"hello".to_vec()).await;
        out.event(StreamEvent::Eof);
        out.close();
        out.close();
        out.data(b"late".to_vec()).await;
        let events = events.lock().unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].position, 5);
        assert_eq!(events[1].event, StreamEvent::Closed);
        assert_eq!(data.lock().unwrap().len(), 1);
        assert!(out.cancel.is_cancelled());
    }

    #[tokio::test]
    async fn io_stream_round_trip() {
        let (a, mut b) = tokio::io::duplex(1024);
        let got = Arc::new(Mutex::new(Vec::new()));
        let events = Arc::new(Mutex::new(Vec::new()));
        let (g2, e2) = (got.clone(), events.clone());
        let out = StreamOutput::new(
            Arc::new(move |d| g2.lock().unwrap().extend(d)),
            Arc::new(move |e: StreamEventEnvelope| e2.lock().unwrap().push(e.event)),
        );
        let (tx, rx) = tokio::sync::oneshot::channel();
        let s = IoStream::spawn(a, out, move || {
            let _ = tx.send(());
        });
        s.write(Bytes::from_static(b"ping")).await.unwrap();
        let mut buf = [0u8; 4];
        b.read_exact(&mut buf).await.unwrap();
        assert_eq!(&buf, b"ping");
        b.write_all(b"pong").await.unwrap();
        drop(b);
        tokio::time::timeout(Duration::from_secs(2), rx).await.unwrap().unwrap();
        assert_eq!(&*got.lock().unwrap(), b"pong");
        assert_eq!(
            *events.lock().unwrap(),
            vec![StreamEvent::Eof, StreamEvent::Closed]
        );
    }
}
