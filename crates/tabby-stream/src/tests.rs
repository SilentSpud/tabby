use crate::*;
use std::sync::Arc;
use std::time::Duration;

const T: Duration = Duration::from_secs(5);

struct Echo {
    out: StreamOutput,
    closed: parking_lot::Mutex<bool>,
}

impl StreamBackend for Echo {
    fn kind(&self) -> &'static str {
        "echo"
    }
    fn write(&self, data: &[u8]) -> Result<()> {
        self.out.try_push(data.to_vec());
        Ok(())
    }
    fn close(&self) -> Result<()> {
        *self.closed.lock() = true;
        self.out.finish(Some(StreamEvent::exit(Some(0), None)));
        Ok(())
    }
    fn as_any(self: Arc<Self>) -> Arc<dyn std::any::Any + Send + Sync> {
        self
    }
}

fn open_echo(registry: &StreamRegistry, sink: &MemorySink, options: StreamOptions) -> u32 {
    registry
        .open(Arc::new(sink.clone()), options, |out| {
            Ok(Arc::new(Echo {
                out,
                closed: Default::default(),
            }))
        })
        .unwrap()
        .0
}

#[tokio::test]
async fn write_echo_and_close() {
    let registry = StreamRegistry::new();
    let sink = MemorySink::new();
    let id = open_echo(&registry, &sink, StreamOptions::default());
    assert!(registry.contains(id));
    registry.write(id, b"hello ").unwrap();
    registry.write(id, b"world").unwrap();
    sink.wait_for(T, |s| s.data() == b"hello world").await;

    registry.close(id).unwrap();
    sink.wait_closed(T).await;
    assert_eq!(
        sink.events(),
        vec![StreamEvent::exit(Some(0), None), StreamEvent::closed()]
    );
    // Removed from the registry once finished.
    for _ in 0..100 {
        if !registry.contains(id) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(!registry.contains(id));
    assert_eq!(registry.write(id, b"x").unwrap_err().kind, "notFound");
}

#[tokio::test]
async fn output_after_a_quiet_period_is_sent_at_once() {
    let registry = StreamRegistry::new();
    let sink = MemorySink::new();
    let options = StreamOptions {
        flush_interval: Duration::from_millis(500),
        ..StreamOptions::default()
    };
    let id = open_echo(&registry, &sink, options);
    for (i, key) in [b"a", b"b", b"c"].iter().enumerate() {
        let start = std::time::Instant::now();
        registry.write(id, *key).unwrap();
        sink.wait_for(T, |s| s.chunks().len() == i + 1).await;
        // Not held back for the flush interval
        assert!(start.elapsed() < Duration::from_millis(250), "{:?}", start.elapsed());
        tokio::time::sleep(Duration::from_millis(600)).await;
    }
    assert_eq!(sink.data(), b"abc");
}

#[tokio::test]
async fn sustained_output_is_coalesced() {
    let registry = StreamRegistry::new();
    let sink = MemorySink::new();
    let options = StreamOptions {
        flush_interval: Duration::from_millis(200),
        ..StreamOptions::default()
    };
    let id = open_echo(&registry, &sink, options);
    registry.write(id, b"first").unwrap();
    sink.wait_for(T, |s| s.chunks().len() == 1).await;
    // Within the interval after that message: batched into one more message
    for _ in 0..20 {
        registry.write(id, b".").unwrap();
        tokio::time::sleep(Duration::from_millis(2)).await;
    }
    sink.wait_for(T, |s| s.data().len() == 25).await;
    assert_eq!(sink.chunks().len(), 2, "{:?}", sink.chunks());
}

#[tokio::test]
async fn chunks_are_capped() {
    let registry = StreamRegistry::new();
    let sink = MemorySink::new();
    let id = open_echo(&registry, &sink, StreamOptions::default());
    let big = vec![b'a'; MAX_CHUNK * 3 + 17];
    registry.write(id, &big).unwrap();
    sink.wait_for(T, |s| s.data().len() == big.len()).await;
    let chunks = sink.chunks();
    assert!(chunks.iter().all(|c| c.len() <= MAX_CHUNK));
    assert_eq!(chunks.len(), 4);
}

/// Odd-sized like PTY reads, so the pieces never add up to a message exactly.
fn piece_len() -> usize {
    60 * 1024 + 7
}

/// Messages a burst of `total` bytes, pushed in PTY-read-sized pieces, takes with `options`.
async fn messages_for_burst(options: StreamOptions, total: usize) -> Vec<Vec<u8>> {
    let registry = StreamRegistry::new();
    let sink = MemorySink::new();
    let (_id, echo) = registry
        .open(Arc::new(sink.clone()), options, |out| {
            Ok(Arc::new(Echo {
                out,
                closed: Default::default(),
            }))
        })
        .unwrap();
    let piece = vec![b'x'; piece_len()];
    let mut pushed = 0;
    while pushed < total {
        let n = piece.len().min(total - pushed);
        echo.out.try_push(piece[..n].to_vec());
        pushed += n;
    }
    sink.wait_for(T, |s| s.data().len() == total).await;
    sink.chunks()
}

#[tokio::test]
async fn terminal_bulk_output_takes_fewer_messages() {
    const TOTAL: usize = 16 * 1024 * 1024;
    let mib = (TOTAL / (1024 * 1024)) as f64;
    let before = messages_for_burst(StreamOptions::default(), TOTAL).await;
    let after = messages_for_burst(StreamOptions::terminal(), TOTAL).await;
    println!(
        "messages per MiB: {:.1} at {} KiB, {:.1} at {} KiB",
        before.len() as f64 / mib,
        MAX_CHUNK / 1024,
        after.len() as f64 / mib,
        TERMINAL_MAX_CHUNK / 1024,
    );
    assert!(after.iter().all(|c| c.len() <= TERMINAL_MAX_CHUNK));
    // A piece that doesn't fit goes in the next message whole instead of being split off
    let full = &after[..after.len() - 1];
    let lens: Vec<usize> = after.iter().map(|c| c.len()).collect();
    assert!(full.iter().all(|c| c.len() % piece_len() == 0), "{lens:?}");
    assert!(
        after.len() * 6 < before.len(),
        "{} vs {}",
        after.len(),
        before.len()
    );
}

#[tokio::test]
async fn terminal_echo_is_sent_at_once() {
    let registry = StreamRegistry::new();
    let sink = MemorySink::new();
    let options = StreamOptions {
        flush_interval: Duration::from_millis(500),
        ..StreamOptions::terminal()
    };
    let id = open_echo(&registry, &sink, options);
    registry.write(id, b"bulk").unwrap();
    sink.wait_for(T, |s| s.chunks().len() == 1).await;
    tokio::time::sleep(Duration::from_millis(600)).await;
    let start = std::time::Instant::now();
    registry.write(id, b"k").unwrap();
    sink.wait_for(T, |s| s.chunks().len() == 2).await;
    let elapsed = start.elapsed();
    assert!(elapsed < Duration::from_millis(250), "{elapsed:?}");
}

#[tokio::test]
async fn terminal_chunks_are_capped() {
    let registry = StreamRegistry::new();
    let sink = MemorySink::new();
    let id = open_echo(&registry, &sink, StreamOptions::terminal());
    let big = vec![b'a'; TERMINAL_MAX_CHUNK * 2 + 17];
    registry.write(id, &big).unwrap();
    sink.wait_for(T, |s| s.data().len() == big.len()).await;
    let lens: Vec<usize> = sink.chunks().iter().map(|c| c.len()).collect();
    assert_eq!(lens, vec![TERMINAL_MAX_CHUNK, TERMINAL_MAX_CHUNK, 17]);
}

#[tokio::test]
async fn max_chunk_can_grow_once_open() {
    let registry = StreamRegistry::new();
    let sink = MemorySink::new();
    let (id, echo) = registry
        .open(Arc::new(sink.clone()), StreamOptions::default(), |out| {
            Ok(Arc::new(Echo {
                out,
                closed: Default::default(),
            }))
        })
        .unwrap();
    let big = vec![b'a'; MAX_CHUNK * 2];
    registry.write(id, &big).unwrap();
    sink.wait_for(T, |s| s.data().len() == big.len()).await;
    assert_eq!(sink.chunks().len(), 2);

    echo.out.set_max_chunk(TERMINAL_MAX_CHUNK);
    assert_eq!(echo.out.max_chunk(), TERMINAL_MAX_CHUNK);
    registry.write(id, &big).unwrap();
    sink.wait_for(T, |s| s.data().len() == big.len() * 2).await;
    let lens: Vec<usize> = sink.chunks().iter().map(|c| c.len()).collect();
    assert_eq!(lens, vec![MAX_CHUNK, MAX_CHUNK, MAX_CHUNK * 2]);
}

#[tokio::test]
async fn events_are_ordered_after_data() {
    let registry = StreamRegistry::new();
    let sink = MemorySink::new();
    let (_id, echo) = registry
        .open(Arc::new(sink.clone()), StreamOptions::default(), |out| {
            Ok(Arc::new(Echo {
                out,
                closed: Default::default(),
            }))
        })
        .unwrap();
    echo.out.try_push(b"before".to_vec());
    echo.out
        .event(StreamEvent::new("cwd", Some(serde_json::json!({"path": "/tmp"}))));
    echo.out.try_push(b"after".to_vec());
    echo.out.finish(None);
    sink.wait_closed(T).await;
    assert_eq!(sink.chunks(), vec![b"before".to_vec(), b"after".to_vec()]);
    assert_eq!(sink.events()[0].event, "cwd");
    assert_eq!(sink.events().len(), 2);
}

#[tokio::test]
async fn utf8_split_never_breaks_characters() {
    let registry = StreamRegistry::new();
    let sink = MemorySink::new();
    let (_id, echo) = registry
        .open(Arc::new(sink.clone()), StreamOptions::terminal(), |out| {
            Ok(Arc::new(Echo {
                out,
                closed: Default::default(),
            }))
        })
        .unwrap();
    let text = "😀".repeat(MAX_CHUNK / 3);
    let bytes = text.as_bytes();
    // Push in odd-sized pieces with pauses so several messages are produced.
    for piece in bytes.chunks(4099) {
        echo.out.try_push(piece.to_vec());
        tokio::time::sleep(Duration::from_millis(1)).await;
    }
    sink.wait_for(T, |s| s.data().len() == bytes.len()).await;
    for chunk in sink.chunks() {
        assert!(std::str::from_utf8(&chunk).is_ok());
    }
    assert_eq!(sink.data(), bytes);
}

#[tokio::test]
async fn incomplete_utf8_tail_is_flushed_after_a_delay() {
    let registry = StreamRegistry::new();
    let sink = MemorySink::new();
    let (_id, echo) = registry
        .open(Arc::new(sink.clone()), StreamOptions::terminal(), |out| {
            Ok(Arc::new(Echo {
                out,
                closed: Default::default(),
            }))
        })
        .unwrap();
    echo.out.try_push(vec![b'a', 0xE2]);
    sink.wait_for(T, |s| s.data() == b"a").await;
    sink.wait_for(T, |s| s.data() == vec![b'a', 0xE2]).await;
}

#[test]
fn backpressure_blocks_producer_until_acked() {
    let rt = tokio::runtime::Runtime::new().unwrap();
    let _guard = rt.enter();
    let registry = StreamRegistry::new();
    let sink = MemorySink::new();
    let options = StreamOptions {
        flow: FlowConfig {
            enabled: true,
            max_unacked: 1000,
            low_water: 200,
        },
        ..StreamOptions::default()
    };
    let (id, echo) = registry
        .open(Arc::new(sink.clone()), options, |out| {
            Ok(Arc::new(Echo {
                out,
                closed: Default::default(),
            }))
        })
        .unwrap();

    let out = echo.out.clone();
    let producer = std::thread::spawn(move || {
        let mut pushed = 0;
        for _ in 0..30 {
            if !out.push_blocking(vec![0u8; 100]) {
                break;
            }
            pushed += 100;
        }
        pushed
    });

    // The producer stops after exceeding 1000 unacked bytes.
    std::thread::sleep(Duration::from_millis(200));
    assert!(!producer.is_finished());
    assert!(echo.out.flow().is_paused());
    assert_eq!(echo.out.flow().unacked(), 1100);

    // Ack until it can finish.
    let mut acked = 0;
    while !producer.is_finished() {
        let received = sink.data().len();
        if received > acked {
            registry.ack(id, received - acked);
            acked = received;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(producer.join().unwrap(), 3000);
}

#[test]
fn finish_releases_blocked_producer() {
    let rt = tokio::runtime::Runtime::new().unwrap();
    let _guard = rt.enter();
    let registry = StreamRegistry::new();
    let sink = MemorySink::new();
    let options = StreamOptions {
        flow: FlowConfig {
            enabled: true,
            max_unacked: 10,
            low_water: 0,
        },
        ..StreamOptions::default()
    };
    let (id, echo) = registry
        .open(Arc::new(sink.clone()), options, |out| {
            Ok(Arc::new(Echo {
                out,
                closed: Default::default(),
            }))
        })
        .unwrap();
    let out = echo.out.clone();
    let producer = std::thread::spawn(move || {
        out.push_blocking(vec![0; 20]);
        out.push_blocking(vec![0; 20])
    });
    std::thread::sleep(Duration::from_millis(50));
    registry.close(id).unwrap();
    assert!(!producer.join().unwrap());
}

#[tokio::test]
async fn failed_open_registers_nothing() {
    let registry = StreamRegistry::new();
    let sink = MemorySink::new();
    let r = registry.open::<Echo, _>(Arc::new(sink.clone()), StreamOptions::default(), |_| {
        Err(Error::other("spawn failed"))
    });
    assert_eq!(r.err().unwrap().message, "spawn failed");
    assert!(registry.is_empty());
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(sink.events().is_empty());
}

#[tokio::test]
async fn attach_redirects_output() {
    let registry = StreamRegistry::new();
    let first = MemorySink::new();
    let id = open_echo(&registry, &first, StreamOptions::default());
    registry.write(id, b"one").unwrap();
    first.wait_for(T, |s| s.data() == b"one").await;
    let second = MemorySink::new();
    registry.attach(id, Arc::new(second.clone())).unwrap();
    registry.write(id, b"two").unwrap();
    second.wait_for(T, |s| s.data() == b"two").await;
    assert_eq!(first.data(), b"one");
}

#[tokio::test]
async fn hold_replays_into_the_next_consumer() {
    let registry = StreamRegistry::new();
    let first = MemorySink::new();
    let id = open_echo(&registry, &first, StreamOptions::default());
    registry.write(id, b"one").unwrap();
    first.wait_for(T, |s| s.data() == b"one").await;
    assert_eq!(registry.hold(id).unwrap(), 3);
    registry.write(id, b"two").unwrap();
    registry.output(id).unwrap().event(StreamEvent::new("cwd", None));
    registry.write(id, b"three").unwrap();
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(first.data(), b"one", "held output must not reach the old consumer");
    assert!(first.events().is_empty());

    let second = MemorySink::new();
    registry.attach(id, Arc::new(second.clone())).unwrap();
    registry.write(id, b"four").unwrap();
    second.wait_for(T, |s| s.data() == b"twothreefour").await;
    let events = second.events();
    assert_eq!(events, vec![StreamEvent::new("cwd", None)]);
    assert_eq!(events[0].position, 3, "positions count the replayed output");
}

#[tokio::test]
async fn hold_keeps_a_stream_that_ends_until_attached() {
    let registry = StreamRegistry::new();
    let first = MemorySink::new();
    let id = open_echo(&registry, &first, StreamOptions::default());
    registry.hold(id).unwrap();
    registry.write(id, b"bye").unwrap();
    registry.close(id).unwrap();
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(registry.contains(id), "the end is still owed to the next consumer");
    assert!(first.events().is_empty());

    let second = MemorySink::new();
    registry.attach(id, Arc::new(second.clone())).unwrap();
    second.wait_closed(T).await;
    assert_eq!(second.data(), b"bye");
    assert_eq!(
        second.events(),
        vec![StreamEvent::exit(Some(0), None), StreamEvent::closed()]
    );
    assert!(!registry.contains(id));
}

/// Records whether the stream was still registered when `closed` arrived
#[derive(Clone)]
struct ClosedProbe {
    registry: StreamRegistry,
    id: Arc<std::sync::Mutex<Option<u32>>>,
    registered_at_close: Arc<std::sync::Mutex<Option<bool>>>,
}

impl ClosedProbe {
    fn new(registry: &StreamRegistry) -> Self {
        Self {
            registry: registry.clone(),
            id: Arc::default(),
            registered_at_close: Arc::default(),
        }
    }

    async fn registered_at_close(&self) -> bool {
        let deadline = tokio::time::Instant::now() + T;
        loop {
            if let Some(v) = *self.registered_at_close.lock().unwrap() {
                return v;
            }
            assert!(tokio::time::Instant::now() < deadline, "no closed event");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }
}

impl StreamSink for ClosedProbe {
    fn send_data(&self, _: Vec<u8>) -> Result<(), String> {
        Ok(())
    }
    fn send_event(&self, event: &StreamEvent) -> Result<(), String> {
        if event.is_closed() {
            let id = self
                .id
                .lock()
                .unwrap()
                .expect("id is set before the stream ends");
            *self.registered_at_close.lock().unwrap() = Some(self.registry.contains(id));
        }
        Ok(())
    }
}

#[tokio::test]
async fn closed_arrives_after_the_stream_left_the_registry() {
    let registry = StreamRegistry::new();
    let first = MemorySink::new();
    let probe = ClosedProbe::new(&registry);
    let id = open_echo(&registry, &first, StreamOptions::default());
    *probe.id.lock().unwrap() = Some(id);
    registry.attach(id, Arc::new(probe.clone())).unwrap();
    registry.close(id).unwrap();
    assert!(!probe.registered_at_close().await);

    // The same when the end was held for the next consumer
    let probe = ClosedProbe::new(&registry);
    let id = open_echo(&registry, &first, StreamOptions::default());
    *probe.id.lock().unwrap() = Some(id);
    registry.hold(id).unwrap();
    registry.close(id).unwrap();
    tokio::time::sleep(Duration::from_millis(50)).await;
    registry.attach(id, Arc::new(probe.clone())).unwrap();
    assert!(!probe.registered_at_close().await);
}

#[tokio::test]
async fn held_output_keeps_no_spare_room() {
    let registry = StreamRegistry::new();
    let first = MemorySink::new();
    let options = StreamOptions {
        flush_interval: Duration::from_millis(500),
        ..StreamOptions::terminal()
    };
    let id = open_echo(&registry, &first, options);
    registry.hold(id).unwrap();
    let output = registry.output(id).unwrap();
    output.try_push(b"start".to_vec());
    for _ in 0..200 {
        if output.held_ends_with(b"start") {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    // One batch within the flush interval: a full message, then the rest in a buffer grown
    // for another full one
    let piece = 40 * 1024;
    let pieces = TERMINAL_MAX_CHUNK / piece + 3;
    let total = pieces * piece;
    for _ in 0..pieces {
        output.try_push(vec![b'x'; piece]);
    }
    output.try_push(b"end".to_vec());
    for _ in 0..400 {
        if output.held_ends_with(b"end") {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let sizes = output.held_sizes();
    assert_eq!(sizes.iter().map(|s| s.0).sum::<usize>(), 5 + total + 3);
    assert!(sizes.iter().all(|&(len, cap)| cap <= len * 2), "{sizes:?}");
}

#[tokio::test]
async fn hold_caps_its_buffer() {
    let registry = StreamRegistry::new();
    let first = MemorySink::new();
    let id = open_echo(&registry, &first, StreamOptions::default());
    registry.hold(id).unwrap();
    let chunk = vec![b'x'; 1024 * 1024];
    for _ in 0..(HOLD_LIMIT / chunk.len() + 4) {
        registry.output(id).unwrap().try_push(chunk.clone());
    }
    registry.write(id, b"end").unwrap();
    let output = registry.output(id).unwrap();
    for _ in 0..200 {
        if output.held_ends_with(b"end") {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let second = MemorySink::new();
    registry.attach(id, Arc::new(second.clone())).unwrap();
    second.wait_for(T, |s| s.data().ends_with(b"end")).await;
    assert!(second.data().len() <= HOLD_LIMIT);
}

#[tokio::test]
async fn get_as_downcasts() {
    let registry = StreamRegistry::new();
    let sink = MemorySink::new();
    let id = open_echo(&registry, &sink, StreamOptions::default());
    assert!(registry.get_as::<Echo>(id).is_ok());
    struct Other;
    impl StreamBackend for Other {
        fn kind(&self) -> &'static str {
            "other"
        }
        fn write(&self, _: &[u8]) -> Result<()> {
            Ok(())
        }
        fn close(&self) -> Result<()> {
            Ok(())
        }
        fn as_any(self: Arc<Self>) -> Arc<dyn std::any::Any + Send + Sync> {
            self
        }
    }
    assert_eq!(registry.get_as::<Other>(id).err().unwrap().kind, "invalidArgument");
}

mod ipc {
    use super::*;
    use tauri::ipc::{CallbackFn, InvokeBody};
    use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY};
    use tauri::webview::InvokeRequest;
    use tauri::WebviewWindowBuilder;

    fn request(cmd: &str, body: InvokeBody, headers: &[(&str, &str)]) -> InvokeRequest {
        let mut map = tauri::http::HeaderMap::new();
        for (k, v) in headers {
            map.insert(
                tauri::http::HeaderName::from_bytes(k.as_bytes()).unwrap(),
                v.parse().unwrap(),
            );
        }
        InvokeRequest {
            cmd: cmd.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: "tauri://localhost".parse().unwrap(),
            body,
            headers: map,
            invoke_key: INVOKE_KEY.to_string(),
        }
    }

    #[test]
    fn router_dispatches_stream_commands() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let _guard = rt.enter();
        let registry = StreamRegistry::new();
        let router = CommandRouter::new().with(command_set());
        assert!(router.contains("stream_write"));
        assert!(router.contains("stream_attach"));
        let app = mock_builder()
            .manage(registry.clone())
            .invoke_handler(router.into_handler())
            .build(mock_context(noop_assets()))
            .unwrap();
        let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();

        let sink = MemorySink::new();
        let id = open_echo(&registry, &sink, StreamOptions::default());

        // Raw body + header.
        get_ipc_response(
            &webview,
            request(
                "stream_write",
                InvokeBody::Raw(b"raw ".to_vec()),
                &[("x-stream-id", &id.to_string())],
            ),
        )
        .unwrap();
        // JSON fallback.
        get_ipc_response(
            &webview,
            request(
                "stream_write",
                InvokeBody::Json(serde_json::json!({"id": id, "data": [106, 115, 111, 110]})),
                &[],
            ),
        )
        .unwrap();
        rt.block_on(sink.wait_for(T, |s| s.data() == b"raw json"));

        let exists = get_ipc_response(
            &webview,
            request("stream_exists", InvokeBody::Json(serde_json::json!({"id": id})), &[]),
        )
        .unwrap();
        assert!(exists.deserialize::<bool>().unwrap());

        // Errors come back as { kind, message }.
        let err = get_ipc_response(
            &webview,
            request(
                "stream_resize",
                InvokeBody::Json(serde_json::json!({"id": 9999, "cols": 80, "rows": 24})),
                &[],
            ),
        )
        .unwrap_err();
        assert_eq!(err["kind"], "notFound");

        get_ipc_response(
            &webview,
            request("stream_close", InvokeBody::Json(serde_json::json!({"id": id})), &[]),
        )
        .unwrap();
        rt.block_on(sink.wait_closed(T));
    }

    #[test]
    #[should_panic(expected = "registered twice")]
    fn duplicate_commands_panic() {
        let _ = CommandRouter::<tauri::test::MockRuntime>::new()
            .with(command_set())
            .with(command_set());
    }
}
