use super::*;
use tabby_stream::StreamEvent;
use tokio::net::TcpListener;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};

#[derive(Debug)]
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
        self.0
            .send(Out::Event(event.clone()))
            .map_err(|e| e.to_string())
    }
}

/// Reassembles frames from the stream's output, acking as it goes.
struct Client {
    registry: StreamRegistry,
    id: u32,
    rx: UnboundedReceiver<Out>,
    buf: Vec<u8>,
}

impl Client {
    async fn next_frame(&mut self) -> Option<(u8, Vec<u8>)> {
        loop {
            if self.buf.len() >= 5 {
                let len = u32::from_be_bytes(self.buf[1..5].try_into().unwrap()) as usize;
                if self.buf.len() >= 5 + len {
                    let frame = (self.buf[0], self.buf[5..5 + len].to_vec());
                    self.buf.drain(..5 + len);
                    return Some(frame);
                }
            }
            let out = tokio::time::timeout(Duration::from_secs(5), self.rx.recv())
                .await
                .expect("timed out")?;
            match out {
                Out::Data(d) => {
                    self.registry.ack(self.id, d.len());
                    self.buf.extend(d);
                }
                Out::Event(e) if e.event == "end" || e.is_closed() => return None,
                Out::Event(e) => panic!("unexpected event {e:?}"),
            }
        }
    }

    async fn send(&self, kind: u8, payload: &[u8]) {
        let mut frame = Vec::new();
        write_frame(&mut frame, kind, payload).await.unwrap();
        self.registry.write(self.id, &frame).unwrap();
    }
}

/// Echoes every data message; answers `bye` with a close frame. Hands the handshake headers out.
async fn server() -> (u16, UnboundedReceiver<Vec<(String, String)>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (tx, rx) = unbounded_channel();
    tokio::spawn(async move {
        while let Ok((socket, _)) = listener.accept().await {
            let tx = tx.clone();
            tokio::spawn(async move {
                let callback = |req: &Request, mut res: Response| {
                    let headers = req
                        .headers()
                        .iter()
                        .map(|(k, v)| (k.to_string(), v.to_str().unwrap_or("").to_string()))
                        .collect();
                    let _ = tx.send(headers);
                    if let Some(p) = req.headers().get(header::SEC_WEBSOCKET_PROTOCOL) {
                        let first = p
                            .to_str()
                            .unwrap()
                            .split(',')
                            .next()
                            .unwrap()
                            .trim()
                            .to_string();
                        res.headers_mut()
                            .insert(header::SEC_WEBSOCKET_PROTOCOL, first.parse().unwrap());
                    }
                    Ok(res)
                };
                let mut ws = tokio_tungstenite::accept_hdr_async(socket, callback)
                    .await
                    .unwrap();
                while let Some(Ok(msg)) = ws.next().await {
                    match msg {
                        Message::Text(t) if t.as_str() == "bye" => {
                            let _ = ws
                                .send(Message::Close(Some(CloseFrame {
                                    code: 4000.into(),
                                    reason: "done".into(),
                                })))
                                .await;
                        }
                        Message::Text(_) | Message::Binary(_) => {
                            let _ = ws.send(msg).await;
                        }
                        _ => {}
                    }
                }
            });
        }
    });
    (port, rx)
}

async fn open(options: ConnectOptions) -> Result<(Client, Connected), WsError> {
    let registry = StreamRegistry::new();
    let (tx, rx) = unbounded_channel();
    let connected = connect(&registry, options, Arc::new(TestSink(tx))).await?;
    Ok((
        Client {
            registry,
            id: connected.id,
            rx,
            buf: Vec::new(),
        },
        connected,
    ))
}

#[tokio::test]
async fn large_frames_cross_a_small_pipe() {
    let (mut wr, mut rd) = tokio::io::duplex(64 * 1024);
    let payload: Vec<u8> = (0..MAX_FRAME).map(|i| (i * 7) as u8).collect();
    let sent = payload.clone();
    let writer = tokio::spawn(async move {
        write_frame(&mut wr, KIND_BINARY, &sent).await.unwrap();
        write_frame(&mut wr, KIND_TEXT, b"x").await.unwrap();
    });
    assert_eq!(
        read_frame(&mut rd).await.unwrap(),
        Some((KIND_BINARY, payload))
    );
    assert_eq!(
        read_frame(&mut rd).await.unwrap(),
        Some((KIND_TEXT, b"x".to_vec()))
    );
    writer.await.unwrap();
}

#[tokio::test]
async fn frames_round_trip_and_keep_their_kind() {
    let (port, mut headers) = server().await;
    let (mut client, connected) = open(ConnectOptions {
        url: format!("ws://127.0.0.1:{port}/attach"),
        protocols: vec!["tty".into(), "other".into()],
        headers: vec![("Authorization".into(), "Basic dTpw".into())],
        ..Default::default()
    })
    .await
    .unwrap();
    assert_eq!(connected.protocol, "tty");
    let seen = headers.recv().await.unwrap();
    assert!(
        seen.contains(&("authorization".into(), "Basic dTpw".into())),
        "{seen:?}"
    );

    client.send(KIND_BINARY, &[0, 0xff, 1]).await;
    assert_eq!(
        client.next_frame().await,
        Some((KIND_BINARY, vec![0, 0xff, 1]))
    );
    client.send(KIND_TEXT, "héllo".as_bytes()).await;
    assert_eq!(
        client.next_frame().await,
        Some((KIND_TEXT, "héllo".as_bytes().to_vec()))
    );
}

#[tokio::test]
async fn a_server_close_is_passed_on_then_the_stream_ends() {
    let (port, _) = server().await;
    let (mut client, _) = open(ConnectOptions {
        url: format!("ws://127.0.0.1:{port}"),
        ..Default::default()
    })
    .await
    .unwrap();
    client.send(KIND_TEXT, b"bye").await;
    let mut expected = 4000u16.to_be_bytes().to_vec();
    expected.extend_from_slice(b"done");
    assert_eq!(client.next_frame().await, Some((KIND_CLOSE, expected)));
    assert_eq!(client.next_frame().await, None);
}

#[tokio::test]
async fn rejects_bad_urls_and_reserved_headers() {
    let err = open(ConnectOptions {
        url: "http://example.com".into(),
        ..Default::default()
    })
    .await
    .err()
    .unwrap();
    assert_eq!(err.kind(), "invalidArgument");
    let err = open(ConnectOptions {
        url: "ws://127.0.0.1:1".into(),
        headers: vec![("Sec-WebSocket-Key".into(), "x".into())],
        ..Default::default()
    })
    .await
    .err()
    .unwrap();
    assert_eq!(err.kind(), "invalidArgument");
}

#[tokio::test]
async fn reports_a_refused_handshake() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut buf = [0u8; 1024];
        let _ = socket.read(&mut buf).await;
        let _ = socket
            .write_all(b"HTTP/1.1 401 Unauthorized\r\ncontent-length: 0\r\n\r\n")
            .await;
    });
    let err = open(ConnectOptions {
        url: format!("ws://127.0.0.1:{port}"),
        ..Default::default()
    })
    .await
    .err()
    .unwrap();
    assert!(err.to_string().contains("401"), "{err}");
}

#[test]
fn close_frames_convert_both_ways() {
    let frame = CloseFrame {
        code: 1000.into(),
        reason: "bye".into(),
    };
    let payload = close_payload(Some(&frame));
    assert_eq!(
        to_message(KIND_CLOSE, payload),
        Some(Message::Close(Some(frame)))
    );
    assert_eq!(
        to_message(KIND_CLOSE, Vec::new()),
        Some(Message::Close(None))
    );
    assert_eq!(to_message(KIND_TEXT, vec![0xff]), None);
    assert_eq!(to_message(9, vec![]), None);
}

#[test]
fn tls_configs_build() {
    assert!(tls::client_config(false).is_ok());
    assert!(tls::client_config(true).is_ok());
}
