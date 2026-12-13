//! SIGTERM drains like SIGINT. Its own test binary: it signals its own process.
#![cfg(unix)]
use std::time::Duration;

use axum::Router;
use axum::routing::get;
use tabby_core::config::HttpTimeouts;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

#[tokio::test]
async fn sigterm_drains_open_requests() {
    let app = Router::new().route(
        "/slow",
        get(|| async {
            tokio::time::sleep(Duration::from_millis(1500)).await;
            "late"
        }),
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let shutdown = tabby_server::serve::shutdown_signal().unwrap();
    let server = tokio::spawn(tabby_server::serve::run(
        listener,
        app,
        HttpTimeouts { header: Some(Duration::from_secs(30)), body: Some(Duration::from_secs(30)) },
        shutdown,
    ));

    let mut s = TcpStream::connect(addr).await.unwrap();
    s.write_all(b"GET /slow HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n").await.unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    let killed = std::process::Command::new("kill").args(["-TERM", &std::process::id().to_string()]).status();
    assert!(killed.unwrap().success());

    let mut out = String::new();
    tokio::time::timeout(Duration::from_secs(5), s.read_to_string(&mut out)).await.unwrap().unwrap();
    assert!(out.starts_with("HTTP/1.1 200") && out.ends_with("late"), "{out}");
    tokio::time::timeout(Duration::from_secs(5), server).await.expect("server still running").unwrap();
    assert!(TcpStream::connect(addr).await.is_err(), "still accepting after SIGTERM");
}
