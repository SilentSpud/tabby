use super::*;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt, duplex};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};

#[derive(Debug, PartialEq)]
pub enum Out {
    Data(Vec<u8>),
    Event(StreamEvent),
}

pub struct TestSink(UnboundedSender<Out>);

impl StreamSink for TestSink {
    fn data(&self, bytes: Vec<u8>) -> bool {
        self.0.send(Out::Data(bytes)).is_ok()
    }
    fn event(&self, event: StreamEvent) -> bool {
        self.0.send(Out::Event(event)).is_ok()
    }
}

fn sink() -> (Arc<TestSink>, UnboundedReceiver<Out>) {
    let (tx, rx) = unbounded_channel();
    (Arc::new(TestSink(tx)), rx)
}

async fn next(rx: &mut UnboundedReceiver<Out>) -> Out {
    tokio::time::timeout(Duration::from_secs(5), rx.recv()).await.expect("timed out").expect("sink closed")
}

/// Reads data messages until `n` bytes have arrived.
async fn collect(rx: &mut UnboundedReceiver<Out>, n: usize) -> Vec<u8> {
    let mut out = Vec::new();
    while out.len() < n {
        match next(rx).await {
            Out::Data(d) => out.extend(d),
            Out::Event(e) => panic!("unexpected event {e:?}"),
        }
    }
    out
}

#[tokio::test]
async fn round_trip() {
    let registry = StreamRegistry::default();
    let (local, mut remote) = duplex(1024);
    let (rd, wr) = tokio::io::split(local);
    let (sink, mut rx) = sink();
    let id = registry.spawn(rd, wr, sink);

    registry.write(id, b"hello".to_vec()).await.unwrap();
    let mut buf = [0u8; 5];
    remote.read_exact(&mut buf).await.unwrap();
    assert_eq!(&buf, b"hello");

    remote.write_all(b"world").await.unwrap();
    assert_eq!(collect(&mut rx, 5).await, b"world");

    registry.close(id).unwrap();
    assert!(matches!(next(&mut rx).await, Out::Event(StreamEvent::Closed { .. })));
    assert!(registry.is_empty());
    assert!(matches!(registry.write(id, vec![1]).await, Err(StreamError::NotFound(_))));
}

#[tokio::test]
async fn backpressure_pauses_and_resumes() {
    let registry = StreamRegistry::new(FlowConfig { max_unacked: 10, low_water: 4 });
    let (local, mut remote) = duplex(4096);
    let (rd, wr) = tokio::io::split(local);
    let (sink, mut rx) = sink();
    let id = registry.spawn(rd, wr, sink);

    // First chunk is read (credit is available), then the reader pauses.
    remote.write_all(&[1u8; 20]).await.unwrap();
    let first = collect(&mut rx, 1).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    remote.write_all(&[2u8; 20]).await.unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    let mut received = first.len();
    while let Ok(Out::Data(d)) = rx.try_recv() {
        received += d.len();
    }
    assert!(received <= 20, "reader should pause after exceeding the credit, got {received}");
    assert!(registry.unacked(id).unwrap() > 10);

    // Acknowledging below the low-water mark resumes it.
    registry.ack(id, received).unwrap();
    let rest = collect(&mut rx, 40 - received).await;
    assert_eq!(received + rest.len(), 40);
    registry.close(id).unwrap();
}

#[tokio::test]
async fn half_close_both_ways() {
    let registry = StreamRegistry::default();
    let (local, mut remote) = duplex(1024);
    let (rd, wr) = tokio::io::split(local);
    let (sink, mut rx) = sink();
    let id = registry.spawn(rd, wr, sink);

    // Remote sends and half-closes: we see the data, then `end`, and may still write.
    remote.write_all(b"bye").await.unwrap();
    remote.shutdown().await.unwrap();
    assert_eq!(collect(&mut rx, 3).await, b"bye");
    assert_eq!(next(&mut rx).await, Out::Event(StreamEvent::End { bytes: 3 }));
    registry.write(id, b"still here".to_vec()).await.unwrap();
    let mut buf = [0u8; 10];
    remote.read_exact(&mut buf).await.unwrap();
    assert_eq!(&buf, b"still here");

    // Our end completes the close.
    registry.end(id).await.unwrap();
    assert_eq!(remote.read(&mut buf).await.unwrap(), 0);
    assert_eq!(next(&mut rx).await, Out::Event(StreamEvent::Closed { bytes: 3 }));
    assert!(!registry.contains(id));
}

#[tokio::test]
async fn write_after_end_fails() {
    let registry = StreamRegistry::default();
    let (local, _remote) = duplex(1024);
    let (rd, wr) = tokio::io::split(local);
    let (sink, _rx) = sink();
    let id = registry.spawn(rd, wr, sink);
    registry.end(id).await.unwrap();
    assert!(registry.write(id, vec![1]).await.is_err());
    registry.close(id).unwrap();
}

#[tokio::test]
async fn large_output_is_chunked() {
    let registry = StreamRegistry::default();
    let (local, mut remote) = duplex(1 << 20);
    let (rd, wr) = tokio::io::split(local);
    let (sink, mut rx) = sink();
    let _id = registry.spawn(rd, wr, sink);
    let payload: Vec<u8> = (0..300_000u32).map(|i| i as u8).collect();
    remote.write_all(&payload).await.unwrap();
    let mut out = Vec::new();
    while out.len() < payload.len() {
        match next(&mut rx).await {
            Out::Data(d) => {
                assert!(d.len() <= MAX_CHUNK);
                out.extend(d);
            }
            Out::Event(e) => panic!("{e:?}"),
        }
    }
    assert_eq!(out, payload);
}

#[test]
fn event_json_shape() {
    assert_eq!(serde_json::to_string(&StreamEvent::Closed { bytes: 5 }).unwrap(), r#"{"event":"closed","data":{"bytes":5}}"#);
    assert_eq!(serde_json::to_string(&StreamEvent::End { bytes: 0 }).unwrap(), r#"{"event":"end","data":{"bytes":0}}"#);
    assert_eq!(
        serde_json::to_string(&StreamEvent::Error { message: "x".into() }).unwrap(),
        r#"{"event":"error","data":{"message":"x"}}"#
    );
    assert_eq!(
        serde_json::to_string(&StreamError::NotFound(3)).unwrap(),
        r#"{"kind":"notFound","message":"no stream with id 3"}"#
    );
}

#[tokio::test]
async fn on_close_runs_after_io_is_dropped_and_before_closed() {
    use std::sync::atomic::AtomicBool;
    let registry = StreamRegistry::default();
    let (local, mut remote) = duplex(1024);
    let (rd, wr) = tokio::io::split(local);
    let (sink, mut rx) = sink();
    let called = Arc::new(AtomicBool::new(false));
    let called2 = called.clone();
    let id = registry.spawn_with(
        rd,
        wr,
        sink,
        StreamOptions {
            on_close: Some(Box::new(move |closed_id| {
                assert_eq!(closed_id, 1);
                called2.store(true, Ordering::SeqCst);
            })),
            ..Default::default()
        },
    );
    assert_eq!(id, 1);
    registry.close(id).unwrap();
    assert!(matches!(next(&mut rx).await, Out::Event(StreamEvent::Closed { .. })));
    assert!(called.load(Ordering::SeqCst), "on_close runs before closed is reported");
    // Both halves are dropped by then: the peer sees EOF.
    let mut buf = [0u8; 1];
    assert_eq!(remote.read(&mut buf).await.unwrap(), 0);
}
