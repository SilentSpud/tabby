use super::*;
use tabby_stream::StreamEvent;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};

#[derive(Debug, PartialEq)]
enum Out {
    Data(Vec<u8>),
    Event(StreamEvent),
}

struct TestSink(UnboundedSender<Out>);

impl StreamSink for TestSink {
    fn send_data(&self, bytes: Vec<u8>) -> Result<(), String> {
        self.0.send(Out::Data(bytes)).map_err(|e| e.to_string())
    }
    fn send_event(&self, event: &StreamEvent) -> Result<(), String> {
        self.0.send(Out::Event(event.clone())).map_err(|e| e.to_string())
    }
}

/// The registry drops a stream right after its `closed` event went out.
async fn wait_empty(net: &Net) {
    for _ in 0..100 {
        if net.streams().is_empty() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("streams left: {:?}", net.streams().ids());
}

struct TestListenerSink(UnboundedSender<ListenerEvent>);

impl ListenerSink for TestListenerSink {
    fn event(&self, event: ListenerEvent) -> bool {
        self.0.send(event).is_ok()
    }
}

fn stream_sink() -> (Arc<TestSink>, UnboundedReceiver<Out>) {
    let (tx, rx) = unbounded_channel();
    (Arc::new(TestSink(tx)), rx)
}

fn listener_sink() -> (Arc<TestListenerSink>, UnboundedReceiver<ListenerEvent>) {
    let (tx, rx) = unbounded_channel();
    (Arc::new(TestListenerSink(tx)), rx)
}

async fn recv<T>(rx: &mut UnboundedReceiver<T>) -> T {
    tokio::time::timeout(Duration::from_secs(5), rx.recv()).await.expect("timed out").expect("closed")
}

async fn collect(rx: &mut UnboundedReceiver<Out>, n: usize) -> Vec<u8> {
    let mut out = Vec::new();
    while out.len() < n {
        match recv(rx).await {
            Out::Data(d) => out.extend(d),
            Out::Event(e) => panic!("unexpected event {e:?}"),
        }
    }
    out
}

fn net() -> Net {
    Net::new(StreamRegistry::new())
}

/// An echo server on a random free port.
async fn echo_server() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        loop {
            let (mut socket, _) = listener.accept().await.unwrap();
            tokio::spawn(async move {
                let (mut rd, mut wr) = socket.split();
                let _ = tokio::io::copy(&mut rd, &mut wr).await;
            });
        }
    });
    port
}

#[tokio::test]
async fn tcp_echo() {
    let port = echo_server().await;
    let net = net();
    let (sink, mut rx) = stream_sink();
    let c = net
        .connect(ConnectTarget::Tcp { host: "127.0.0.1".into(), port }, Some(Duration::from_secs(5)), sink)
        .await
        .unwrap();
    assert_eq!(c.remote_port, Some(port));
    assert_eq!(c.remote_address.as_deref(), Some("127.0.0.1"));

    net.streams().write_async(c.id, b"ping".to_vec()).await.unwrap();
    assert_eq!(collect(&mut rx, 4).await, b"ping");

    let big: Vec<u8> = (0..200_000u32).map(|i| (i * 7) as u8).collect();
    net.streams().write_async(c.id, big.clone()).await.unwrap();
    let echoed = collect(&mut rx, big.len()).await;
    assert_eq!(echoed, big);

    // Half-close: the echo server sees EOF and closes its side, so the stream finishes.
    net.streams().end(c.id).await.unwrap();
    assert!(matches!(recv(&mut rx).await, Out::Event(e) if e == StreamEvent::end()));
    assert!(matches!(recv(&mut rx).await, Out::Event(e) if e.is_closed()));
    wait_empty(&net).await;
}

#[tokio::test]
async fn connect_refused_is_an_io_error() {
    // Bind and drop to get a port that is (almost certainly) closed.
    let port = TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap().port();
    let (sink, _rx) = stream_sink();
    let err = net()
        .connect(ConnectTarget::Tcp { host: "127.0.0.1".into(), port }, None, sink)
        .await
        .unwrap_err();
    assert_eq!(err.kind(), "io");
    let json = serde_json::to_value(&err).unwrap();
    assert_eq!(json["kind"], "io");
}

#[tokio::test]
async fn listen_accept_and_unlisten() {
    let net = net();
    let (lsink, mut lrx) = listener_sink();
    let l = net.listen("127.0.0.1", 0, ListenProtocol::Tcp, lsink).await.unwrap();
    assert_ne!(l.port, 0);

    let mut client = TcpStream::connect(("127.0.0.1", l.port)).await.unwrap();
    let ListenerEvent::Connection(conn) = recv(&mut lrx).await else { panic!() };
    assert_eq!(conn.remote_address, "127.0.0.1");
    assert_eq!(conn.remote_port, client.local_addr().unwrap().port());
    assert_eq!(conn.target_address, None);

    let (sink, mut rx) = stream_sink();
    let id = net.accept(conn.pending_id, sink).await.unwrap();
    client.write_all(b"hello").await.unwrap();
    assert_eq!(collect(&mut rx, 5).await, b"hello");
    net.streams().write_async(id, b"back".to_vec()).await.unwrap();
    let mut buf = [0u8; 4];
    client.read_exact(&mut buf).await.unwrap();
    assert_eq!(&buf, b"back");

    // A second accept of the same pending id fails.
    let (sink2, _rx2) = stream_sink();
    assert_eq!(net.accept(conn.pending_id, sink2).await.unwrap_err().kind(), "notFound");

    // Rejected connections are closed.
    let mut other = TcpStream::connect(("127.0.0.1", l.port)).await.unwrap();
    let ListenerEvent::Connection(conn2) = recv(&mut lrx).await else { panic!() };
    net.reject(conn2.pending_id).await.unwrap();
    assert_eq!(other.read(&mut buf).await.unwrap(), 0);

    net.unlisten(l.listener_id).unwrap();
    assert_eq!(recv(&mut lrx).await, ListenerEvent::Closed);
    assert_eq!(net.listener_count(), 0);
    // The accepted stream survives the listener.
    net.streams().write_async(id, b"!".to_vec()).await.unwrap();
    // New connections are refused.
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(TcpStream::connect(("127.0.0.1", l.port)).await.is_err());
}

#[tokio::test]
async fn listener_event_json_shape() {
    let event = ListenerEvent::Connection(IncomingConnection {
        pending_id: 7,
        remote_address: "127.0.0.1".into(),
        remote_port: 5000,
        target_address: Some("example.org".into()),
        target_port: Some(443),
    });
    assert_eq!(
        serde_json::to_value(&event).unwrap(),
        serde_json::json!({"event":"connection","data":{"pendingId":7,"remoteAddress":"127.0.0.1","remotePort":5000,"targetAddress":"example.org","targetPort":443}})
    );
    assert_eq!(serde_json::to_string(&ListenerEvent::Closed).unwrap(), r#"{"event":"closed"}"#);
    let p: ListenProtocol = serde_json::from_str(r#""socks5""#).unwrap();
    assert_eq!(p, ListenProtocol::Socks5);
}

async fn socks_connect(port: u16, request: &[u8]) -> TcpStream {
    let mut client = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    client.write_all(&[5, 2, 0, 2]).await.unwrap();
    let mut method = [0u8; 2];
    client.read_exact(&mut method).await.unwrap();
    assert_eq!(method, [5, 0]);
    client.write_all(request).await.unwrap();
    client
}

#[tokio::test]
async fn socks5_accept_domain_target() {
    let net = net();
    let (lsink, mut lrx) = listener_sink();
    let l = net.listen("127.0.0.1", 0, ListenProtocol::Socks5, lsink).await.unwrap();

    let mut req = vec![5, 1, 0, 3, 11];
    req.extend_from_slice(b"example.org");
    req.extend_from_slice(&443u16.to_be_bytes());
    let mut client = socks_connect(l.port, &req).await;

    let ListenerEvent::Connection(conn) = recv(&mut lrx).await else { panic!() };
    assert_eq!(conn.target_address.as_deref(), Some("example.org"));
    assert_eq!(conn.target_port, Some(443));

    let (sink, mut rx) = stream_sink();
    let id = net.accept(conn.pending_id, sink).await.unwrap();
    let mut reply = [0u8; 10];
    client.read_exact(&mut reply).await.unwrap();
    assert_eq!(reply[..2], [5, 0]);

    client.write_all(b"GET /").await.unwrap();
    assert_eq!(collect(&mut rx, 5).await, b"GET /");
    net.streams().write_async(id, b"200".to_vec()).await.unwrap();
    let mut buf = [0u8; 3];
    client.read_exact(&mut buf).await.unwrap();
    assert_eq!(&buf, b"200");
    net.unlisten(l.listener_id).unwrap();
}

#[tokio::test]
async fn socks5_reject_and_ipv4_ipv6_targets() {
    let net = net();
    let (lsink, mut lrx) = listener_sink();
    let l = net.listen("127.0.0.1", 0, ListenProtocol::Socks5, lsink).await.unwrap();

    let mut client = socks_connect(l.port, &[5, 1, 0, 1, 10, 0, 0, 1, 0, 22]).await;
    let ListenerEvent::Connection(conn) = recv(&mut lrx).await else { panic!() };
    assert_eq!(conn.target_address.as_deref(), Some("10.0.0.1"));
    assert_eq!(conn.target_port, Some(22));
    net.reject(conn.pending_id).await.unwrap();
    let mut reply = [0u8; 10];
    client.read_exact(&mut reply).await.unwrap();
    assert_eq!(reply[..2], [5, socks::REPLY_CONNECTION_REFUSED]);

    let mut req = vec![5, 1, 0, 4];
    req.extend_from_slice(&std::net::Ipv6Addr::LOCALHOST.octets());
    req.extend_from_slice(&8080u16.to_be_bytes());
    let _client = socks_connect(l.port, &req).await;
    let ListenerEvent::Connection(conn) = recv(&mut lrx).await else { panic!() };
    assert_eq!(conn.target_address.as_deref(), Some("::1"));
    assert_eq!(conn.target_port, Some(8080));
    net.unlisten(l.listener_id).unwrap();
    assert_eq!(net.pending_count(), 0);
}

#[tokio::test]
async fn socks5_unsupported_command_is_refused() {
    let net = net();
    let (lsink, mut lrx) = listener_sink();
    let l = net.listen("127.0.0.1", 0, ListenProtocol::Socks5, lsink).await.unwrap();
    // BIND (2) is not supported.
    let mut client = socks_connect(l.port, &[5, 2, 0, 1, 127, 0, 0, 1, 0, 80]).await;
    let mut reply = [0u8; 10];
    client.read_exact(&mut reply).await.unwrap();
    assert_eq!(reply[1], socks::REPLY_COMMAND_NOT_SUPPORTED);
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(lrx.try_recv().is_err(), "no connection should be announced");
    net.unlisten(l.listener_id).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn unix_socket_connect() {
    let dir = std::env::temp_dir().join(format!("tabby-net-test-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("x11.sock");
    let _ = std::fs::remove_file(&path);
    let listener = tokio::net::UnixListener::bind(&path).unwrap();
    tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let (mut rd, mut wr) = socket.split();
        let _ = tokio::io::copy(&mut rd, &mut wr).await;
    });

    let net = net();
    let (sink, mut rx) = stream_sink();
    let c = net
        .connect(ConnectTarget::Local { path: path.to_string_lossy().into_owned() }, None, sink)
        .await
        .unwrap();
    net.streams().write_async(c.id, b"x11".to_vec()).await.unwrap();
    assert_eq!(collect(&mut rx, 3).await, b"x11");
    net.streams().close(c.id).unwrap();
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn pipe_paths_stay_under_the_local_pipe_namespace() {
    for ok in [r"\\.\pipe\com1", r"\\.\PIPE\vm\com_1", r"\\.\pipe\a.b"] {
        assert!(validate_pipe_path(ok).is_ok(), "{ok}");
    }
    for bad in [
        r"\\.\pipe\",
        r"\\server\pipe\com1",
        r"\\.\pipe\..\C:\Windows\win.ini",
        r"\\.\pipe\x\..\..\PhysicalDrive0",
        r"\\.\pipe\x/../y",
        r"\\.\COM1",
        r"C:\temp\x",
        "com1",
        "",
    ] {
        assert_eq!(validate_pipe_path(bad).unwrap_err().kind(), "invalidArgument", "{bad}");
    }
}

#[cfg(windows)]
mod named_pipe {
    use super::*;
    use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};

    fn pipe_name(tag: &str) -> String {
        format!(r"\\.\pipe\tabby-net-test-{}-{tag}", std::process::id())
    }

    /// A single-instance pipe, as Hyper-V and VirtualBox create for a VM's COM port.
    fn server(name: &str) -> NamedPipeServer {
        ServerOptions::new().first_pipe_instance(true).max_instances(1).create(name).unwrap()
    }

    #[tokio::test]
    async fn echo_then_server_hangs_up() {
        let name = pipe_name("echo");
        let srv = server(&name);
        let task = tokio::spawn(async move {
            srv.connect().await.unwrap();
            let mut srv = srv;
            srv.write_all(b"login: ").await.unwrap();
            let mut buf = [0u8; 4];
            srv.read_exact(&mut buf).await.unwrap();
            srv.write_all(&buf).await.unwrap();
            srv.disconnect().unwrap();
        });

        let net = net();
        let (sink, mut rx) = stream_sink();
        let c = net.connect(ConnectTarget::Local { path: name }, Some(Duration::from_secs(5)), sink).await.unwrap();
        assert_eq!(c.remote_address, None);
        assert_eq!(collect(&mut rx, 7).await, b"login: ");
        net.streams().write_async(c.id, b"root".to_vec()).await.unwrap();
        assert_eq!(collect(&mut rx, 4).await, b"root");
        task.await.unwrap();
        // A hang-up reads as the end of the stream, not an error; like a TCP FIN it leaves our
        // half open until we end it too.
        assert!(matches!(recv(&mut rx).await, Out::Event(e) if e == StreamEvent::end()));
        net.streams().end(c.id).await.unwrap();
        assert!(matches!(recv(&mut rx).await, Out::Event(e) if e.is_closed()));
        wait_empty(&net).await;
    }

    #[tokio::test]
    async fn busy_pipe_waits_for_the_instance() {
        let name = pipe_name("busy");
        let mut first = server(&name);
        let holder = tokio::net::windows::named_pipe::ClientOptions::new().open(&name).unwrap();
        first.connect().await.unwrap();

        let net = net();
        let (sink, mut rx) = stream_sink();
        let path = name.clone();
        let connecting = tokio::spawn({
            let net = net.clone();
            async move { net.connect(ConnectTarget::Local { path }, None, sink).await }
        });
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(!connecting.is_finished(), "must retry while the only instance is taken");

        // Like Hyper-V, the server recycles its one instance for the next client.
        drop(holder);
        first.disconnect().unwrap();
        first.connect().await.unwrap();
        let c = connecting.await.unwrap().unwrap();
        first.write_all(b"ok").await.unwrap();
        assert_eq!(collect(&mut rx, 2).await, b"ok");
        net.streams().close(c.id).unwrap();
    }

    #[tokio::test]
    async fn missing_pipe_is_an_io_error() {
        let (sink, _rx) = stream_sink();
        let err = net()
            .connect(ConnectTarget::Local { path: pipe_name("missing") }, None, sink)
            .await
            .unwrap_err();
        assert_eq!(err.kind(), "io");
    }

    #[tokio::test]
    async fn non_pipe_path_is_refused() {
        let (sink, _rx) = stream_sink();
        let err = net()
            .connect(ConnectTarget::Local { path: r"C:\Windows\win.ini".into() }, None, sink)
            .await
            .unwrap_err();
        assert_eq!(err.kind(), "invalidArgument");
    }
}
