//! Port forwards, direct-tcpip channels and transports (proxies, jump hosts).

mod common;

use common::*;
use tabby_ssh::SshManager;
use tabby_ssh::client::ClientEvent;
use tabby_ssh::forward::{self, BridgeTarget, ForwardKind};
use tabby_ssh::transport::TransportSpec;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[tokio::test]
async fn direct_tcpip_channel_as_stream() {
    require_sshd!();
    let sshd = Sshd::start();
    let echo = echo_server().await;
    let m = SshManager::new();
    let (id, _events) = login(&m, &sshd).await;
    let ch = m
        .open_direct_tcpip(id, "127.0.0.1", echo as u32, "127.0.0.1", 5555)
        .await
        .unwrap();
    let mut s = TestStream::activate(&m, ch);
    m.streams().write_async(s.id, b"through the tunnel".to_vec())
        .await
        .unwrap();
    s.read_until(&m, "through the tunnel").await;
    m.streams().end(s.id).await.unwrap();
    let (_, events) = s.finish(&m).await;
    assert_eq!(events.last(), Some(&StreamEvent::closed()));
}

#[tokio::test]
async fn direct_tcpip_to_a_closed_port_fails() {
    require_sshd!();
    let sshd = Sshd::start();
    let m = SshManager::new();
    let (id, _events) = login(&m, &sshd).await;
    let port = free_port();
    assert!(
        m.open_direct_tcpip(id, "127.0.0.1", port as u32, "127.0.0.1", 0)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn local_forward() {
    require_sshd!();
    let sshd = Sshd::start();
    let echo = echo_server().await;
    let m = SshManager::new();
    let (id, mut events) = login(&m, &sshd).await;
    let fw = m
        .forward_start(
            id,
            "127.0.0.1",
            0,
            ForwardKind::Local {
                target_host: "127.0.0.1".into(),
                target_port: echo,
            },
        )
        .await
        .unwrap();
    assert_ne!(fw.port, 0);
    assert_echo(fw.port, b"local forward").await;
    assert_echo(fw.port, &vec![7u8; 1 << 20]).await;
    loop {
        if let ClientEvent::ForwardConnection { forward_id, target_port, .. } = recv(&mut events).await.event {
            assert_eq!(forward_id, fw.forward_id);
            assert_eq!(target_port, echo);
            break;
        }
    }
    m.forward_stop(fw.forward_id);
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    assert!(tokio::net::TcpStream::connect(("127.0.0.1", fw.port)).await.is_err());
}

#[tokio::test]
async fn dynamic_forward_socks5() {
    require_sshd!();
    let sshd = Sshd::start();
    let echo = echo_server().await;
    let m = SshManager::new();
    let (id, _events) = login(&m, &sshd).await;
    let fw = m
        .forward_start(id, "127.0.0.1", 0, ForwardKind::Dynamic)
        .await
        .unwrap();
    let mut s = tokio::net::TcpStream::connect(("127.0.0.1", fw.port))
        .await
        .unwrap();
    tabby_ssh::transport::socks5_connect(&mut s, "127.0.0.1", echo, None)
        .await
        .unwrap();
    s.write_all(b"socks").await.unwrap();
    let mut back = [0u8; 5];
    s.read_exact(&mut back).await.unwrap();
    assert_eq!(&back, b"socks");

    // A target the server cannot reach is refused at the SOCKS level.
    let mut s = tokio::net::TcpStream::connect(("127.0.0.1", fw.port))
        .await
        .unwrap();
    let closed = free_port();
    assert!(
        tabby_ssh::transport::socks5_connect(&mut s, "127.0.0.1", closed, None)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn remote_forward_bridged_and_activated() {
    require_sshd!();
    let sshd = Sshd::start();
    let echo = echo_server().await;
    let m = SshManager::new();
    let (id, mut events) = login(&m, &sshd).await;
    let port = m.tcpip_forward(id, "127.0.0.1", 0).await.unwrap();
    assert_ne!(port, 0);

    // 1. Bridged natively to the echo server.
    let client = tokio::spawn(async move { assert_echo(port as u16, b"remote forward").await });
    let (channel, target_address, target_port) = next_tcp_open(&mut events).await;
    assert_eq!(target_address, "127.0.0.1");
    assert_eq!(target_port, port);
    m.channel_bridge(
        channel,
        &BridgeTarget::Tcp {
            host: "127.0.0.1".into(),
            port: echo,
        },
    )
    .await
    .unwrap();
    client.await.unwrap();

    // 2. Activated and handled through the stream API (what the npm API does).
    let mut remote = tokio::net::TcpStream::connect(("127.0.0.1", port as u16))
        .await
        .unwrap();
    remote.write_all(b"ping").await.unwrap();
    let (channel, _, _) = next_tcp_open(&mut events).await;
    let mut s = TestStream::activate(&m, channel);
    s.read_until(&m, "ping").await;
    m.streams().write_async(s.id, b"pong".to_vec()).await.unwrap();
    let mut back = [0u8; 4];
    remote.read_exact(&mut back).await.unwrap();
    assert_eq!(&back, b"pong");

    // 3. Dropped: the remote client sees the connection end.
    let mut third = tokio::net::TcpStream::connect(("127.0.0.1", port as u16))
        .await
        .unwrap();
    let (channel, _, _) = next_tcp_open(&mut events).await;
    m.channel_drop(channel).await.unwrap();
    let mut buf = [0u8; 1];
    assert_eq!(
        tokio::time::timeout(TIMEOUT, third.read(&mut buf))
            .await
            .unwrap()
            .unwrap_or(0),
        0
    );

    m.cancel_tcpip_forward(id, "127.0.0.1", port).await.unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert!(tokio::net::TcpStream::connect(("127.0.0.1", port as u16)).await.is_err());
}

#[tokio::test]
async fn remote_forward_with_fixed_port() {
    require_sshd!();
    let sshd = Sshd::start();
    let m = SshManager::new();
    let (id, _events) = login(&m, &sshd).await;
    let want = free_port() as u32;
    assert_eq!(m.tcpip_forward(id, "127.0.0.1", want).await.unwrap(), want);
}

#[tokio::test]
async fn remote_forward_on_a_held_port_is_denied_until_cancelled() {
    require_sshd!();
    let sshd = Sshd::start();
    let m = SshManager::new();
    let (first, _first_events) = login(&m, &sshd).await;
    let (second, _second_events) = login(&m, &sshd).await;
    let port = free_port() as u32;
    m.tcpip_forward(first, "127.0.0.1", port).await.unwrap();

    // The frontend retries on this kind (an earlier session may still hold the port).
    let err = m.tcpip_forward(second, "127.0.0.1", port).await.unwrap_err();
    assert_eq!(err.kind, "requestDenied");

    m.cancel_tcpip_forward(first, "127.0.0.1", port).await.unwrap();
    assert_eq!(m.tcpip_forward(second, "127.0.0.1", port).await.unwrap(), port);
}

#[tokio::test]
async fn jump_host_over_a_direct_tcpip_channel() {
    require_sshd!();
    let sshd = Sshd::start();
    let m = SshManager::new();
    let (jump, _events) = login(&m, &sshd).await;
    let ch = m
        .open_direct_tcpip(jump, "127.0.0.1", sshd.port as u32, "127.0.0.1", 0)
        .await
        .unwrap();
    let (inner, _inner_events) =
        connect_with(&m, TransportSpec::SshChannel { channel: ch }, true)
            .await
            .unwrap();
    let key = m.key_parse(&sshd.key("id_ed25519"), None).unwrap();
    assert!(
        m.auth_publickey(inner, &sshd.user, key.key_id, None)
            .await
            .unwrap()
            .success
    );
    let (out, _) = exec(&m, inner, "echo via-jump").await;
    assert_eq!(out, "via-jump\n");
}

#[tokio::test]
async fn proxy_command_transport() {
    require_sshd!();
    if !std::path::Path::new("/usr/bin/nc").exists() {
        eprintln!("skipped: nc not found");
        return;
    }
    let sshd = Sshd::start();
    let m = SshManager::new();
    let (id, _events) = connect_with(
        &m,
        TransportSpec::Command {
            command: "nc".into(),
            args: vec!["127.0.0.1".into(), sshd.port.to_string()],
        },
        true,
    )
    .await
    .unwrap();
    let key = m.key_parse(&sshd.key("id_ed25519"), None).unwrap();
    assert!(
        m.auth_publickey(id, &sshd.user, key.key_id, None)
            .await
            .unwrap()
            .success
    );
    let (out, _) = exec(&m, id, "echo via-command").await;
    assert_eq!(out, "via-command\n");
}

async fn next_tcp_open(
    events: &mut tokio::sync::mpsc::UnboundedReceiver<tabby_ssh::client::ClientEventEnvelope>,
) -> (u32, String, u32) {
    loop {
        if let ClientEvent::TcpChannelOpen { channel, target_address, target_port, .. } =
            recv(events).await.event
        {
            return (channel, target_address, target_port);
        }
    }
}

/// A one-connection SOCKS5 or HTTP CONNECT proxy; returns its port.
async fn proxy(http: bool) -> u16 {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        let (mut client, _) = listener.accept().await.unwrap();
        let (host, port) = if http {
            let mut head = Vec::new();
            let mut b = [0u8; 1];
            while !head.ends_with(b"\r\n\r\n") {
                client.read_exact(&mut b).await.unwrap();
                head.push(b[0]);
            }
            let line = String::from_utf8_lossy(&head).lines().next().unwrap().to_string();
            let authority = line.split_whitespace().nth(1).unwrap().to_string();
            client
                .write_all(b"HTTP/1.1 200 Connection established\r\n\r\n")
                .await
                .unwrap();
            tabby_ssh::transport::split_host_port(&authority).unwrap()
        } else {
            let t = forward::socks5_accept(&mut client).await.unwrap();
            forward::socks5_reply(&mut client, 0).await.unwrap();
            t
        };
        let upstream = tokio::net::TcpStream::connect((host.as_str(), port))
            .await
            .unwrap();
        forward::pipe(client, upstream).await;
    });
    port
}

#[tokio::test]
async fn socks_and_http_proxy_transports() {
    require_sshd!();
    let sshd = Sshd::start();
    let m = SshManager::new();
    for http in [false, true] {
        let proxy_port = proxy(http).await;
        let transport = if http {
            TransportSpec::HttpProxy {
                proxy_host: "127.0.0.1".into(),
                proxy_port,
                target_host: "127.0.0.1".into(),
                target_port: sshd.port,
            }
        } else {
            TransportSpec::SocksProxy {
                proxy_host: "127.0.0.1".into(),
                proxy_port,
                target_host: "127.0.0.1".into(),
                target_port: sshd.port,
                auth: None,
            }
        };
        let (id, _events) = connect_with(&m, transport, true).await.unwrap();
        let key = m.key_parse(&sshd.key("id_ed25519"), None).unwrap();
        assert!(
            m.auth_publickey(id, &sshd.user, key.key_id, None)
                .await
                .unwrap()
                .success
        );
        let (out, _) = exec(&m, id, "echo proxied").await;
        assert_eq!(out, "proxied\n", "http={http}");
    }
}
