//! `tabby gateway serve` as its clients see it. `gateways.rs` runs it behind Tabby Web, with the admin port.
use std::net::SocketAddr;
use std::process::Command;
use std::sync::Arc;
use std::time::Duration;

use futures::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tabby_core::gateways::server::{GatewayServer, Targets, Timings};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;

type Client = WebSocketStream<TcpStream>;

const WITHIN: Duration = Duration::from_secs(5);

async fn start(server: GatewayServer) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(Arc::new(server).run_clients(listener, None));
    addr
}

fn with_token() -> GatewayServer {
    GatewayServer::new(Some("s3cret".into()), Targets::default())
}

async fn open(addr: SocketAddr) -> Client {
    let tcp = TcpStream::connect(addr).await.unwrap();
    tokio_tungstenite::client_async(format!("ws://{addr}/"), tcp).await.unwrap().0
}

async fn say(ws: &mut Client, msg: Value) {
    ws.send(Message::text(msg.to_string())).await.unwrap();
}

/// The next message that isn't a ping, `None` once closed.
async fn next(ws: &mut Client) -> Option<Message> {
    loop {
        match tokio::time::timeout(WITHIN, ws.next()).await.expect("the gateway went quiet") {
            Some(Ok(Message::Ping(_))) => {}
            Some(Ok(Message::Close(_)) | Err(_)) | None => return None,
            Some(Ok(msg)) => return Some(msg),
        }
    }
}

async fn heard(ws: &mut Client) -> Value {
    serde_json::from_str(next(ws).await.expect("closed").to_text().unwrap()).unwrap()
}

async fn ready(addr: SocketAddr, hello: Value) -> Client {
    let mut ws = open(addr).await;
    assert_eq!(heard(&mut ws).await["_"], "hello");
    say(&mut ws, hello).await;
    assert_eq!(heard(&mut ws).await, json!({ "_": "ready" }));
    ws
}

/// Both ends of a connection through the gateway.
async fn connected(addr: SocketAddr) -> (Client, TcpStream) {
    let target = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut ws = ready(addr, json!({ "_": "hello", "version": 1, "auth_token": "s3cret" })).await;
    let port = target.local_addr().unwrap().port();
    say(&mut ws, json!({ "_": "connect", "host": "127.0.0.1", "port": port })).await;
    assert_eq!(heard(&mut ws).await, json!({ "_": "connected" }));
    (ws, target.accept().await.unwrap().0)
}

async fn ended(tcp: &mut TcpStream) {
    let read = tokio::time::timeout(WITHIN, tcp.read(&mut [0; 16])).await.expect("the target is still connected");
    assert!(matches!(read, Ok(0) | Err(_)), "{read:?}");
}

#[tokio::test]
async fn carries_bytes_both_ways() {
    let (mut ws, tcp) = connected(start(with_token()).await).await;
    // Large enough to span reads, socket buffers and pings
    let sent: Vec<u8> = (0..3_000_000u32).map(|i| (i % 251) as u8).collect();
    let (mut rx, mut tx) = tcp.into_split();
    let echo = tokio::spawn(async move { tokio::io::copy(&mut rx, &mut tx).await });
    let (mut to, mut from) = ws.split();
    let upload = sent.clone();
    let send = tokio::spawn(async move {
        for chunk in upload.chunks(70_000) {
            to.send(Message::binary(chunk.to_vec())).await.unwrap();
        }
        to
    });
    let mut got = vec![];
    while got.len() < sent.len() {
        match tokio::time::timeout(WITHIN, from.next()).await.unwrap().unwrap().unwrap() {
            Message::Binary(data) => got.extend_from_slice(&data),
            Message::Ping(_) => {}
            other => panic!("{other:?}"),
        }
    }
    assert!(got == sent);
    ws = send.await.unwrap().reunite(from).unwrap();
    ws.close(None).await.unwrap();
    tokio::time::timeout(WITHIN, echo).await.expect("the target is still connected").unwrap().ok();
}

/// The Python gateway kept the target's connection, and with it an SSH session, after its client left.
#[tokio::test]
async fn a_client_that_leaves_ends_the_targets_connection() {
    let addr = start(with_token()).await;
    let (mut closing, mut tcp) = connected(addr).await;
    closing.close(None).await.unwrap();
    ended(&mut tcp).await;
    // Without a close frame, as when a browser is killed
    let (vanishing, mut tcp) = connected(addr).await;
    drop(vanishing);
    ended(&mut tcp).await;
}

/// The Python gateway left its client's connection open, so the tab looked alive.
#[tokio::test]
async fn a_target_that_closes_ends_the_clients_connection() {
    let (mut ws, mut tcp) = connected(start(with_token()).await).await;
    tcp.write_all(b"logout\r\n").await.unwrap();
    drop(tcp);
    assert_eq!(next(&mut ws).await, Some(Message::binary(b"logout\r\n".to_vec())));
    assert_eq!(next(&mut ws).await, None);
}

#[tokio::test]
async fn a_silent_client_is_dropped_and_an_idle_one_kept() {
    let timings =
        Timings { ping: Duration::from_millis(100), silence: Duration::from_millis(600), ..Default::default() };
    let addr = start(with_token().with_timings(timings)).await;
    // Never read, so it answers no ping
    let (_silent, mut tcp) = connected(addr).await;
    ended(&mut tcp).await;

    let (mut idle, mut tcp) = connected(addr).await;
    let poll = tokio::spawn(async move { (next(&mut idle).await, idle) });
    tokio::time::sleep(Duration::from_millis(1500)).await;
    tcp.write_all(b"still here").await.unwrap();
    assert_eq!(poll.await.unwrap().0, Some(Message::binary(b"still here".to_vec())));
}

#[tokio::test]
async fn refuses_clients_without_the_token() {
    let addr = start(with_token()).await;
    for (hello, code) in [
        (json!({ "_": "hello", "version": 1 }), "expected-auth-token"),
        (json!({ "_": "hello", "version": 1, "auth_token": "" }), "expected-auth-token"),
        (json!({ "_": "hello", "version": 1, "auth_token": "wrong" }), "incorrect-auth-token"),
        (json!({ "_": "connect", "host": "127.0.0.1", "port": 1 }), "expected-hello"),
    ] {
        let mut ws = open(addr).await;
        assert_eq!(heard(&mut ws).await, json!({ "_": "hello", "version": 1, "auth_required": true }));
        say(&mut ws, hello).await;
        let answer = heard(&mut ws).await;
        assert_eq!((&answer["_"], &answer["code"]), (&json!("error"), &json!(code)));
        assert!(answer["details"].is_string(), "Tabby shows the details");
        assert_eq!(next(&mut ws).await, None);
    }
}

#[tokio::test]
async fn without_auth_no_token_is_needed() {
    let addr = start(GatewayServer::without_auth(Targets::default())).await;
    let mut ws = open(addr).await;
    assert_eq!(heard(&mut ws).await["auth_required"], false);
    say(&mut ws, json!({ "_": "hello", "version": 1 })).await;
    assert_eq!(heard(&mut ws).await["_"], "ready");
}

#[tokio::test]
async fn reports_targets_it_cannot_or_may_not_reach() {
    let hello = json!({ "_": "hello", "version": 1, "auth_token": "s3cret" });
    let addr = start(with_token()).await;
    let mut ws = ready(addr, hello.clone()).await;
    say(&mut ws, json!({ "_": "connect", "host": "127.0.0.1" })).await;
    assert_eq!(heard(&mut ws).await["code"], "expected-connect");
    let closed = TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap().port();
    let mut ws = ready(addr, hello.clone()).await;
    say(&mut ws, json!({ "_": "connect", "host": "127.0.0.1", "port": closed })).await;
    assert_eq!(heard(&mut ws).await["code"], "connection-failed");

    // By name too: the resolved addresses are what's checked
    let target = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = target.local_addr().unwrap().port();
    let targets = Targets::parse(&[], &["private".into()]).unwrap();
    let addr = start(GatewayServer::new(Some("s3cret".into()), targets)).await;
    for host in ["127.0.0.1", "localhost", "::1", "[::1]", "0.0.0.0", "::ffff:127.0.0.1"] {
        let mut ws = ready(addr, hello.clone()).await;
        say(&mut ws, json!({ "_": "connect", "host": host, "port": port })).await;
        let answer = heard(&mut ws).await;
        assert_eq!(answer["code"], "connection-failed", "{host}");
        assert!(answer["details"].as_str().unwrap().contains("doesn't allow connections"), "{answer}");
    }
    assert!(tokio::time::timeout(Duration::from_millis(200), target.accept()).await.is_err());
}

#[test]
fn the_command_needs_a_way_to_authenticate_but_no_server_settings() {
    let run = |args: &[&str]| {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_tabby"));
        cmd.args(["gateway", "serve"]).args(args);
        cmd.env_remove("DATABASE_URL").env_remove("SECRET_KEY").env_remove("TABBY_AUTH_TOKEN");
        let out = cmd.output().unwrap();
        assert!(!out.status.success());
        String::from_utf8_lossy(&out.stderr).into_owned()
    };
    assert!(run(&[]).contains("choose how clients authenticate"));
    assert!(run(&["--token-auth"]).contains("needs TABBY_AUTH_TOKEN"));
    assert!(run(&["--token-auth", "--no-auth"]).contains("cannot be used with"));
    assert!(run(&["--admin-port", "9001"]).contains("--admin-ca"));
    assert!(run(&["--no-auth", "--certificate", "x.pem"]).contains("--private-key"));
    assert!(run(&["--no-auth", "--ca", "x.pem"]).contains("--certificate"));
    assert!(run(&["--no-auth", "--block", "lan"]).contains("not an address or CIDR block"));
}
