//! Where stream output goes: normally a pair of Tauri [`Channel`]s (CONTRACTS 2.1).

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Arc;
use tauri::ipc::{Channel, InvokeResponseBody};

/// A stream event, serialized as `{ event, data?, position }`:
/// `{event:"exit", data:{code?, signal?}}`, `{event:"error", data:{message}}`, `{event:"end"}`
/// (the remote side half-closed), `{event:"closed"}` and kind-specific events such as
/// `{event:"cwd", data:{path}}`.
///
/// `position` is the number of output bytes sent on the stream's data channel (to its current
/// sink) before this event. Data and events travel on two IPC channels with no ordering between
/// them, so the frontend holds an event back until it has received `position` bytes. The pump
/// fills it in (whatever a producer sets is overwritten), and equality ignores it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StreamEvent {
    pub event: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
    #[serde(default)]
    pub position: u64,
}

impl PartialEq for StreamEvent {
    fn eq(&self, other: &Self) -> bool {
        self.event == other.event && self.data == other.data
    }
}

impl StreamEvent {
    /// An event of any kind; the pump fills in `position`.
    pub fn new(event: impl Into<String>, data: Option<Value>) -> Self {
        Self {
            event: event.into(),
            data,
            position: 0,
        }
    }

    /// The remote side will send no more output (TCP FIN, SSH EOF); the stream may stay
    /// writable.
    pub fn end() -> Self {
        Self::new("end", None)
    }

    /// The process / remote side exited.
    pub fn exit(code: Option<i32>, signal: Option<String>) -> Self {
        let mut data = serde_json::Map::new();
        if let Some(code) = code {
            data.insert("code".into(), code.into());
        }
        if let Some(signal) = signal {
            data.insert("signal".into(), signal.into());
        }
        Self::new("exit", Some(Value::Object(data)))
    }

    /// `{event:"error", data:{message}}`.
    pub fn error(message: impl Into<String>) -> Self {
        Self::new(
            "error",
            Some(serde_json::json!({ "message": message.into() })),
        )
    }

    /// The stream is gone; always the last event of a stream.
    pub fn closed() -> Self {
        Self::new("closed", None)
    }

    /// Whether this is the final `closed` event.
    pub fn is_closed(&self) -> bool {
        self.event == "closed"
    }
}

/// Destination for a stream's output and events. The default implementation is
/// [`ChannelSink`]; tests and in-process consumers can implement their own.
pub trait StreamSink: Send + Sync + 'static {
    /// Deliver a chunk of output (at most [`crate::MAX_CHUNK`] bytes).
    fn send_data(&self, data: Vec<u8>) -> Result<(), String>;
    /// Deliver an event.
    fn send_event(&self, event: &StreamEvent) -> Result<(), String>;
}

/// Sends output as raw binary (`InvokeResponseBody::Raw`, an `ArrayBuffer` in JS) on `on_data`
/// and events as JSON on `on_event`.
#[derive(Clone)]
pub struct ChannelSink {
    pub on_data: Channel<InvokeResponseBody>,
    pub on_event: Channel<StreamEvent>,
}

impl ChannelSink {
    /// Wraps the two channels the frontend passed to a command.
    pub fn new(on_data: Channel<InvokeResponseBody>, on_event: Channel<StreamEvent>) -> Self {
        Self { on_data, on_event }
    }

    /// As a trait object, the form the registry takes.
    pub fn boxed(self) -> Arc<dyn StreamSink> {
        Arc::new(self)
    }
}

impl StreamSink for ChannelSink {
    fn send_data(&self, data: Vec<u8>) -> Result<(), String> {
        self.on_data
            .send(InvokeResponseBody::Raw(data))
            .map_err(|e| e.to_string())
    }

    fn send_event(&self, event: &StreamEvent) -> Result<(), String> {
        self.on_event.send(event.clone()).map_err(|e| e.to_string())
    }
}

/// A sink that discards everything (e.g. while a stream has no consumer).
pub struct NullSink;

impl StreamSink for NullSink {
    fn send_data(&self, _data: Vec<u8>) -> Result<(), String> {
        Ok(())
    }
    fn send_event(&self, _event: &StreamEvent) -> Result<(), String> {
        Ok(())
    }
}

/// Collects everything in memory; handy for tests in this and other crates.
#[derive(Default, Clone)]
pub struct MemorySink {
    inner: Arc<parking_lot::Mutex<MemorySinkInner>>,
    notify: Arc<tokio::sync::Notify>,
}

#[derive(Default)]
struct MemorySinkInner {
    chunks: Vec<Vec<u8>>,
    events: Vec<StreamEvent>,
}

impl MemorySink {
    /// An empty sink.
    pub fn new() -> Self {
        Self::default()
    }

    /// All data chunks received so far.
    pub fn chunks(&self) -> Vec<Vec<u8>> {
        self.inner.lock().chunks.clone()
    }

    /// All data received so far, concatenated.
    pub fn data(&self) -> Vec<u8> {
        self.inner.lock().chunks.concat()
    }

    /// All events received so far.
    pub fn events(&self) -> Vec<StreamEvent> {
        self.inner.lock().events.clone()
    }

    /// Wait until `pred` holds, re-checking whenever something arrives. Panics after `timeout`.
    pub async fn wait_for(
        &self,
        timeout: std::time::Duration,
        pred: impl Fn(&MemorySink) -> bool,
    ) {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            let notified = self.notify.notified();
            if pred(self) {
                return;
            }
            if tokio::time::timeout_at(deadline, notified).await.is_err() {
                assert!(pred(self), "MemorySink::wait_for timed out");
                return;
            }
        }
    }

    /// Wait for the `closed` event.
    pub async fn wait_closed(&self, timeout: std::time::Duration) {
        self.wait_for(timeout, |s| s.events().iter().any(|e| e.is_closed()))
            .await
    }
}

impl StreamSink for MemorySink {
    fn send_data(&self, data: Vec<u8>) -> Result<(), String> {
        self.inner.lock().chunks.push(data);
        self.notify.notify_waiters();
        Ok(())
    }

    fn send_event(&self, event: &StreamEvent) -> Result<(), String> {
        self.inner.lock().events.push(event.clone());
        self.notify.notify_waiters();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn event_shapes_match_contract() {
        assert_eq!(
            serde_json::to_value(StreamEvent::exit(Some(1), None)).unwrap(),
            json!({"event": "exit", "data": {"code": 1}, "position": 0})
        );
        assert_eq!(
            serde_json::to_value(StreamEvent::exit(None, Some("SIGTERM".into()))).unwrap(),
            json!({"event": "exit", "data": {"signal": "SIGTERM"}, "position": 0})
        );
        let mut closed = StreamEvent::closed();
        closed.position = 42;
        assert_eq!(
            serde_json::to_value(&closed).unwrap(),
            json!({"event": "closed", "position": 42})
        );
        assert_eq!(closed, StreamEvent::closed(), "equality ignores position");
        assert_eq!(
            serde_json::to_value(StreamEvent::error("boom")).unwrap(),
            json!({"event": "error", "data": {"message": "boom"}, "position": 0})
        );
        assert_eq!(
            serde_json::to_value(StreamEvent::end()).unwrap(),
            json!({"event": "end", "position": 0})
        );
    }

    #[test]
    fn channel_sink_sends_raw_bytes() {
        let got = Arc::new(parking_lot::Mutex::new(Vec::new()));
        let got2 = got.clone();
        let data = Channel::new(move |body| {
            match body {
                InvokeResponseBody::Raw(b) => got2.lock().push(b),
                InvokeResponseBody::Json(_) => panic!("expected raw body"),
            }
            Ok(())
        });
        let events: Channel<StreamEvent> = Channel::new(|body| {
            assert!(matches!(body, InvokeResponseBody::Json(_)));
            Ok(())
        });
        let sink = ChannelSink::new(data, events);
        sink.send_data(vec![1, 2, 3]).unwrap();
        sink.send_event(&StreamEvent::closed()).unwrap();
        assert_eq!(*got.lock(), vec![vec![1, 2, 3]]);
    }
}
