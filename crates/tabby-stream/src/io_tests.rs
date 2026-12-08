//! Tests of [`crate::io`] (ported from the former `tabby-io-stream` crate) and of event
//! positions.

use crate::*;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{duplex, AsyncReadExt, AsyncWriteExt};

const T: Duration = Duration::from_secs(5);

fn spawn_duplex(
    registry: &StreamRegistry,
    sink: &MemorySink,
    options: IoOptions,
) -> (u32, tokio::io::DuplexStream) {
    let (local, remote) = duplex(1 << 20);
    let (rd, wr) = tokio::io::split(local);
    let (id, _) = registry
        .spawn_io(rd, wr, Arc::new(sink.clone()), options)
        .unwrap();
    (id, remote)
}

fn event_names(sink: &MemorySink) -> Vec<String> {
    sink.events().into_iter().map(|e| e.event).collect()
}

#[tokio::test]
async fn round_trip_and_close() {
    let registry = StreamRegistry::new();
    let sink = MemorySink::new();
    let (id, mut remote) = spawn_duplex(&registry, &sink, IoOptions::new("test"));
    assert_eq!(registry.get(id).unwrap().kind(), "test");

    registry.write_async(id, b"hello".to_vec()).await.unwrap();
    let mut buf = [0u8; 5];
    remote.read_exact(&mut buf).await.unwrap();
    assert_eq!(&buf, b"hello");

    remote.write_all(b"world").await.unwrap();
    sink.wait_for(T, |s| s.data() == b"world").await;

    registry.close(id).unwrap();
    sink.wait_closed(T).await;
    assert_eq!(event_names(&sink), ["closed"]);
    assert_eq!(sink.events()[0].position, 5);
    assert!(registry.is_empty());
    assert_eq!(
        registry.write_async(id, vec![1]).await.unwrap_err().kind,
        "notFound"
    );
    // Both halves are dropped: the peer sees EOF.
    assert_eq!(remote.read(&mut buf).await.unwrap(), 0);
}

#[tokio::test]
async fn backpressure_pauses_reading_until_acked() {
    let registry = StreamRegistry::new();
    let sink = MemorySink::new();
    let options = IoOptions::new("test").stream_options(StreamOptions {
        flow: FlowConfig {
            enabled: true,
            max_unacked: 10,
            low_water: 4,
        },
        ..StreamOptions::default()
    });
    let (id, mut remote) = spawn_duplex(&registry, &sink, options);

    // The first read exceeds the credit; the reader then stops reading.
    remote.write_all(&[1u8; 20]).await.unwrap();
    sink.wait_for(T, |s| !s.data().is_empty()).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    remote.write_all(&[2u8; 20]).await.unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    let received = sink.data().len();
    assert!(received <= 20, "reader should pause, got {received}");
    assert!(registry.output(id).unwrap().flow().is_paused());

    registry.ack(id, received);
    sink.wait_for(T, |s| s.data().len() == 40).await;
    registry.close(id).unwrap();
}

#[tokio::test]
async fn half_close_both_ways() {
    let registry = StreamRegistry::new();
    let sink = MemorySink::new();
    let (id, mut remote) = spawn_duplex(&registry, &sink, IoOptions::new("test"));

    // The peer sends and half-closes: data, then `end` at position 3; still writable.
    remote.write_all(b"bye").await.unwrap();
    remote.shutdown().await.unwrap();
    sink.wait_for(T, |s| !s.events().is_empty()).await;
    assert_eq!(sink.data(), b"bye");
    assert_eq!(sink.events(), vec![StreamEvent::end()]);
    assert_eq!(sink.events()[0].position, 3);
    registry
        .write_async(id, b"still here".to_vec())
        .await
        .unwrap();
    let mut buf = [0u8; 10];
    remote.read_exact(&mut buf).await.unwrap();
    assert_eq!(&buf, b"still here");

    // Our end completes the stream.
    registry.end(id).await.unwrap();
    assert_eq!(remote.read(&mut buf).await.unwrap(), 0);
    sink.wait_closed(T).await;
    assert_eq!(event_names(&sink), ["end", "closed"]);
    assert!(!registry.contains(id));
}

#[tokio::test]
async fn write_after_end_fails() {
    let registry = StreamRegistry::new();
    let sink = MemorySink::new();
    let (id, _remote) = spawn_duplex(&registry, &sink, IoOptions::new("test"));
    registry.end(id).await.unwrap();
    assert_eq!(
        registry.write_async(id, vec![1]).await.unwrap_err().kind,
        "closed"
    );
    registry.close(id).unwrap();
    sink.wait_closed(T).await;
}

#[tokio::test]
async fn large_output_is_chunked_and_complete() {
    let registry = StreamRegistry::new();
    let sink = MemorySink::new();
    let (id, mut remote) = spawn_duplex(&registry, &sink, IoOptions::new("test"));
    let payload: Vec<u8> = (0..300_000u32).map(|i| i as u8).collect();
    remote.write_all(&payload).await.unwrap();
    drop(remote);
    sink.wait_for(T, |s| !s.events().is_empty()).await;
    assert!(sink.chunks().iter().all(|c| c.len() <= MAX_CHUNK));
    assert_eq!(sink.data(), payload);
    assert_eq!(sink.events()[0].position, payload.len() as u64);
    registry.close(id).unwrap();
}

#[tokio::test]
async fn on_close_runs_after_io_is_dropped_and_before_closed() {
    let registry = StreamRegistry::new();
    let sink = MemorySink::new();
    let called = Arc::new(AtomicBool::new(false));
    let called2 = called.clone();
    let sink2 = sink.clone();
    let options = IoOptions::new("test").on_close(move |_| {
        assert!(
            !sink2.events().iter().any(|e| e.is_closed()),
            "on_close runs before closed is sent"
        );
        called2.store(true, Ordering::SeqCst);
    });
    let (id, mut remote) = spawn_duplex(&registry, &sink, options);
    registry.close(id).unwrap();
    sink.wait_closed(T).await;
    assert!(called.load(Ordering::SeqCst));
    let mut buf = [0u8; 1];
    assert_eq!(remote.read(&mut buf).await.unwrap(), 0);
}

#[tokio::test]
async fn resize_hook_is_called() {
    let registry = StreamRegistry::new();
    let sink = MemorySink::new();
    let got = Arc::new(parking_lot::Mutex::new(None));
    let got2 = got.clone();
    let options = IoOptions::new("test").on_resize(move |c, r| {
        *got2.lock() = Some((c, r));
        Ok(())
    });
    let (id, _remote) = spawn_duplex(&registry, &sink, options);
    registry.resize(id, 80, 24).unwrap();
    assert_eq!(*got.lock(), Some((80, 24)));
    registry.close(id).unwrap();
}

#[tokio::test]
async fn read_error_is_reported_before_closed() {
    struct Failing;
    impl tokio::io::AsyncRead for Failing {
        fn poll_read(
            self: std::pin::Pin<&mut Self>,
            _: &mut std::task::Context<'_>,
            _: &mut tokio::io::ReadBuf<'_>,
        ) -> std::task::Poll<std::io::Result<()>> {
            std::task::Poll::Ready(Err(std::io::Error::other("device gone")))
        }
    }
    let registry = StreamRegistry::new();
    let sink = MemorySink::new();
    registry
        .spawn_io(
            Failing,
            tokio::io::sink(),
            Arc::new(sink.clone()),
            IoOptions::new("test"),
        )
        .unwrap();
    sink.wait_closed(T).await;
    assert_eq!(
        sink.events(),
        vec![StreamEvent::error("device gone"), StreamEvent::closed()]
    );
}

#[tokio::test]
async fn tcp_echo_round_trip() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let (mut s, _) = listener.accept().await.unwrap();
        let (mut r, mut w) = s.split();
        tokio::io::copy(&mut r, &mut w).await.unwrap();
    });
    let socket = tokio::net::TcpStream::connect(addr).await.unwrap();
    let (rd, wr) = socket.into_split();
    let registry = StreamRegistry::new();
    let sink = MemorySink::new();
    let (id, _) = registry
        .spawn_io(rd, wr, Arc::new(sink.clone()), IoOptions::new("tcp"))
        .unwrap();
    let payload: Vec<u8> = (0..1_000_000u32).map(|i| (i % 251) as u8).collect();
    for chunk in payload.chunks(100_000) {
        registry.write_async(id, chunk.to_vec()).await.unwrap();
    }
    registry.end(id).await.unwrap();
    sink.wait_closed(T).await;
    assert_eq!(sink.data(), payload);
    assert_eq!(event_names(&sink), ["end", "closed"]);
    assert!(sink.events().iter().all(|e| e.position == payload.len() as u64));
}

// ---- positions on non-io streams -------------------------------------------------------

struct Producer(StreamOutput);

impl StreamBackend for Producer {
    fn kind(&self) -> &'static str {
        "producer"
    }
    fn write(&self, data: &[u8]) -> Result<()> {
        self.0.try_push(data.to_vec());
        Ok(())
    }
    fn close(&self) -> Result<()> {
        self.0.finish(None);
        Ok(())
    }
    fn as_any(self: Arc<Self>) -> Arc<dyn std::any::Any + Send + Sync> {
        self
    }
}

#[tokio::test]
async fn events_carry_bytes_sent_before_them_and_restart_on_attach() {
    let registry = StreamRegistry::new();
    let first = MemorySink::new();
    let (id, p) = registry
        .open(Arc::new(first.clone()), StreamOptions::default(), |out| {
            Ok(Arc::new(Producer(out)))
        })
        .unwrap();
    p.0.try_push(vec![0; 100]);
    p.0.event(StreamEvent::new("a", None));
    p.0.try_push(vec![0; 50]);
    p.0.event(StreamEvent::new("b", None));
    first.wait_for(T, |s| s.events().len() == 2).await;
    let positions: Vec<u64> = first.events().iter().map(|e| e.position).collect();
    assert_eq!(positions, [100, 150]);

    let second = MemorySink::new();
    registry.attach(id, Arc::new(second.clone())).unwrap();
    p.0.try_push(vec![0; 7]);
    registry.close(id).unwrap();
    second.wait_closed(T).await;
    assert_eq!(second.events()[0].position, 7);
}

#[tokio::test]
async fn pty_like_streams_refuse_end() {
    let registry = StreamRegistry::new();
    let sink = MemorySink::new();
    let (id, _) = registry
        .open(Arc::new(sink.clone()), StreamOptions::default(), |out| {
            Ok(Arc::new(Producer(out)))
        })
        .unwrap();
    assert_eq!(registry.end(id).await.unwrap_err().kind, "unsupported");
    // write_async falls back to write.
    registry.write_async(id, b"x".to_vec()).await.unwrap();
    sink.wait_for(T, |s| s.data() == b"x").await;
    registry.close(id).unwrap();
}
