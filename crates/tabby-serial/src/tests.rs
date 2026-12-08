use super::*;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::Duration;
use tabby_io_stream::StreamEvent;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};

#[derive(Debug, PartialEq)]
enum Out {
    Data(Vec<u8>),
    Event(StreamEvent),
}

struct TestSink(UnboundedSender<Out>);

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

async fn collect(rx: &mut UnboundedReceiver<Out>, n: usize) -> Vec<u8> {
    let mut out = Vec::new();
    while out.len() < n {
        match tokio::time::timeout(Duration::from_secs(5), rx.recv()).await.expect("timed out").expect("closed") {
            Out::Data(d) => out.extend(d),
            Out::Event(e) => panic!("unexpected event {e:?}"),
        }
    }
    out
}

fn options(path: &str) -> SerialOptions {
    SerialOptions {
        path: path.into(),
        baud_rate: 115200,
        data_bits: Some(8),
        stop_bits: Some(1.0),
        parity: Some("none".into()),
        rtscts: false,
        xon: false,
        xoff: false,
        xany: false,
    }
}

#[test]
fn options_from_json_with_node_defaults() {
    let o: SerialOptions = serde_json::from_str(r#"{"path":"/dev/ttyS0","baudRate":9600}"#).unwrap();
    let s = o.settings().unwrap();
    assert_eq!(s.baud_rate, 9600);
    assert_eq!(s.data_bits, DataBits::Eight);
    assert_eq!(s.stop_bits, StopBits::One);
    assert_eq!(s.parity, Parity::None);
    assert_eq!(s.flow_control, FlowControl::None);
}

#[test]
fn options_mapping() {
    let mut o = options("/dev/x");
    o.data_bits = Some(7);
    o.stop_bits = Some(2.0);
    o.parity = Some("even".into());
    o.xon = true;
    let s = o.settings().unwrap();
    assert_eq!((s.data_bits, s.stop_bits, s.parity, s.flow_control), (DataBits::Seven, StopBits::Two, Parity::Even, FlowControl::Software));
    o.rtscts = true;
    assert_eq!(o.settings().unwrap().flow_control, FlowControl::Hardware);

    let mut bad = options("/dev/x");
    bad.stop_bits = Some(1.5);
    assert_eq!(bad.settings().unwrap_err().kind(), "unsupported");
    let mut bad = options("/dev/x");
    bad.parity = Some("mark".into());
    assert_eq!(bad.settings().unwrap_err().kind(), "unsupported");
    let mut bad = options("/dev/x");
    bad.data_bits = Some(9);
    assert_eq!(bad.settings().unwrap_err().kind(), "invalidArgs");
    let mut bad = options("/dev/x");
    bad.parity = Some("weird".into());
    assert_eq!(bad.settings().unwrap_err().kind(), "invalidArgs");
    assert_eq!(options("").settings().unwrap_err().kind(), "invalidArgs");
}

#[test]
fn list_does_not_fail() {
    // Contents depend on the machine; this only checks enumeration works and serializes.
    let ports = list().unwrap();
    let json = serde_json::to_value(&ports).unwrap();
    assert!(json.is_array());
}

#[tokio::test]
async fn open_missing_port_fails() {
    let registry = StreamRegistry::default();
    let (s, _rx) = sink();
    let err = open(&registry, &options("/dev/does-not-exist-tabby"), s).unwrap_err();
    assert_eq!(serde_json::to_value(&err).unwrap()["kind"], err.kind());
    assert!(registry.is_empty());
}

/// A connected pty pair from `socat`, killed on drop.
struct PtyPair {
    child: Child,
    dir: PathBuf,
    a: PathBuf,
    b: PathBuf,
}

impl PtyPair {
    fn new() -> Option<Self> {
        let dir = std::env::temp_dir().join(format!("tabby-serial-test-{}-{}", std::process::id(), rand_suffix()));
        std::fs::create_dir_all(&dir).unwrap();
        let (a, b) = (dir.join("a"), dir.join("b"));
        let child = Command::new("socat")
            .arg(format!("pty,raw,echo=0,link={}", a.display()))
            .arg(format!("pty,raw,echo=0,link={}", b.display()))
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        let pair = Self { child, dir, a, b };
        for _ in 0..100 {
            if Path::new(&pair.a).exists() && Path::new(&pair.b).exists() {
                return Some(pair);
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        panic!("socat did not create the pty pair");
    }
}

impl Drop for PtyPair {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn rand_suffix() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
}

#[tokio::test]
async fn socat_pty_round_trip() {
    let Some(pair) = PtyPair::new() else {
        eprintln!("socat not found; skipping");
        return;
    };
    let registry = StreamRegistry::default();
    let (sa, mut ra) = sink();
    let (sb, mut rb) = sink();
    let mut oa = options(pair.a.to_str().unwrap());
    oa.xon = true;
    oa.xoff = true;
    oa.xany = true;
    let a = open(&registry, &oa, sa).unwrap();
    let mut ob = options(pair.b.to_str().unwrap());
    ob.baud_rate = 9600;
    ob.parity = Some("odd".into());
    ob.data_bits = Some(7);
    let b = open(&registry, &ob, sb).unwrap();

    registry.write(a, b"AT\r\n".to_vec()).await.unwrap();
    assert_eq!(collect(&mut rb, 4).await, b"AT\r\n");
    registry.write(b, b"OK\r\n".to_vec()).await.unwrap();
    assert_eq!(collect(&mut ra, 4).await, b"OK\r\n");

    // A larger payload in both directions (bytes avoid XON/XOFF control characters).
    let payload: Vec<u8> = (0..20_000u32).map(|i| b'a' + (i % 26) as u8).collect();
    registry.write(b, payload.clone()).await.unwrap();
    assert_eq!(collect(&mut ra, payload.len()).await, payload);

    registry.close(a).unwrap();
    registry.close(b).unwrap();
    assert!(registry.is_empty());
}

#[tokio::test]
async fn socat_exit_closes_stream() {
    let Some(pair) = PtyPair::new() else {
        eprintln!("socat not found; skipping");
        return;
    };
    let registry = StreamRegistry::default();
    let (sa, mut ra) = sink();
    let a = open(&registry, &options(pair.a.to_str().unwrap()), sa).unwrap();
    drop(pair);
    // The device goes away: the stream reports an error or EOF and ends up closed.
    let mut saw_closed = false;
    while let Ok(Some(out)) = tokio::time::timeout(Duration::from_secs(5), ra.recv()).await {
        if matches!(out, Out::Event(StreamEvent::Closed { .. })) {
            saw_closed = true;
            break;
        }
        if matches!(out, Out::Event(StreamEvent::End { .. })) {
            // EOF without error: closing our side finishes it.
            registry.end(a).await.ok();
        }
    }
    assert!(saw_closed);
    assert!(!registry.contains(a));
}
