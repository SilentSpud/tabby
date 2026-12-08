//! Connection, authentication and session channels against a real OpenSSH server.

mod common;

use std::time::Duration;

use bytes::Bytes;
use common::*;
use tabby_ssh::SshManager;
use tabby_ssh::agent::AgentSpec;
use tabby_ssh::client::{ClientEvent, ConnectConfig};
use tabby_ssh::forward::BridgeTarget;
use tabby_ssh::stream::StreamEvent;
use tabby_ssh::transport::TransportSpec;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[tokio::test]
async fn host_key_banner_and_publickey_auth() {
    require_sshd!();
    let sshd = Sshd::start();
    let m = SshManager::new();
    let (id, mut events) = connect(&m, &sshd).await;

    let ClientEvent::HostKey { key, .. } = recv(&mut events).await.event else {
        panic!("expected the host key first")
    };
    assert_eq!(key.algorithm, "ssh-ed25519");
    assert!(sshd.host_pub.contains(&key.base64), "host key must be the server's");
    assert!(key.fingerprint.starts_with("SHA256:"));

    let none = m.auth_none(id, &sshd.user).await.unwrap();
    assert!(!none.success);
    assert_eq!(none.remaining_methods, ["publickey"]);

    let ClientEvent::Banner { message } = recv(&mut events).await.event else {
        panic!("expected the banner")
    };
    assert!(message.contains("tabby-ssh test server"));

    let wrong = m.key_parse(&sshd.key("id_unauthorized"), None).unwrap();
    let r = m
        .auth_publickey(id, &sshd.user, wrong.key_id, None)
        .await
        .unwrap();
    assert!(!r.success);

    let key = m.key_parse(&sshd.key("id_ed25519"), None).unwrap();
    assert_eq!(key.algorithm, "ssh-ed25519");
    let r = m
        .auth_publickey(id, &sshd.user, key.key_id, None)
        .await
        .unwrap();
    assert!(r.success);

    let (out, _) = exec(&m, id, "echo authenticated").await;
    assert_eq!(out, "authenticated\n");
}

#[tokio::test]
async fn rejected_host_key_fails_connect() {
    require_sshd!();
    let sshd = Sshd::start();
    let m = SshManager::new();
    let r = connect_with(
        &m,
        TransportSpec::Socket {
            address: sshd.address(),
        },
        false,
    )
    .await;
    assert!(r.is_err());
}

#[tokio::test]
async fn rsa_and_encrypted_keys() {
    require_sshd!();
    let sshd = Sshd::start();
    let m = SshManager::new();

    // The passphrase prompt in tabby-ssh keys off these exact strings.
    let e = m.key_parse(&sshd.key("id_encrypted"), None).unwrap_err();
    assert_eq!(e.message, "Keys(KeyIsEncrypted)");
    let e = m
        .key_parse(&sshd.key("id_encrypted"), Some("wrong"))
        .unwrap_err();
    assert_eq!(e.kind, "keys");
    eprintln!("wrong passphrase error: {}", e.message);

    let (id, _events) = connect(&m, &sshd).await;
    let enc = m
        .key_parse(&sshd.key("id_encrypted"), Some(PASSPHRASE))
        .unwrap();
    let rsa = m.key_parse(&sshd.key("id_rsa"), None).unwrap();
    assert_eq!(rsa.algorithm, "ssh-rsa");

    let r = m
        .auth_publickey(id, &sshd.user, rsa.key_id, None)
        .await
        .unwrap();
    assert!(r.success, "rsa-sha2 auth: {r:?}");
    let (id2, _e2) = connect(&m, &sshd).await;
    let r = m
        .auth_publickey(id2, &sshd.user, enc.key_id, Some("sha512"))
        .await
        .unwrap();
    assert!(r.success);
    m.key_free(enc.key_id);
    assert!(
        m.auth_publickey(id2, &sshd.user, enc.key_id, None)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn password_and_keyboard_interactive_report_remaining_methods() {
    // A non-root sshd cannot check passwords (no PAM, no shadow access), so only
    // the failure paths are exercised here.
    require_sshd!();
    let sshd = Sshd::start();
    let m = SshManager::new();
    let (id, _events) = connect(&m, &sshd).await;
    let r = m
        .auth_password(id, &sshd.user, "not the password")
        .await
        .unwrap();
    assert!(!r.success);
    assert_eq!(r.remaining_methods, ["publickey"]);
    let k = m
        .auth_keyboard_interactive_start(id, &sshd.user)
        .await
        .unwrap();
    assert_eq!(k.state, "failure");
    assert_eq!(k.remaining_methods, ["publickey"]);
}

#[tokio::test]
async fn exec_channel_output_stderr_exit_status() {
    require_sshd!();
    let sshd = Sshd::start();
    let m = SshManager::new();
    let (id, _events) = login(&m, &sshd).await;
    let (out, events) = exec(&m, id, "echo out; echo err >&2; exit 3").await;
    assert_eq!(out, "out\n");
    assert!(events.contains(&StreamEvent::ExtendedData {
        ext: 1,
        data: "ZXJyCg==".into()
    }));
    assert!(events.contains(&StreamEvent::Exit {
        code: Some(3),
        signal: None,
        core_dumped: None,
        error_message: None
    }));
    assert!(events.contains(&StreamEvent::Eof));
    assert_eq!(events.last(), Some(&StreamEvent::Closed));
}

#[tokio::test]
async fn exec_reads_stdin_until_eof() {
    require_sshd!();
    let sshd = Sshd::start();
    let m = SshManager::new();
    let (id, _events) = login(&m, &sshd).await;
    let ch = m.open_session_channel(id).await.unwrap();
    let mut s = TestStream::activate(&m, ch);
    m.channel(s.id).unwrap().request_exec("wc -c").await.unwrap();
    m.stream_write(s.id, Bytes::from(vec![b'x'; 100_000]))
        .await
        .unwrap();
    m.stream_eof(s.id).await.unwrap();
    let (out, _) = s.finish(&m).await;
    assert_eq!(String::from_utf8_lossy(&out).trim(), "100000");
}

#[tokio::test]
async fn shell_with_pty_env_and_resize() {
    require_sshd!();
    let sshd = Sshd::start();
    let m = SshManager::new();
    let (id, _events) = login(&m, &sshd).await;
    let ch = m.open_session_channel(id).await.unwrap();
    let mut s = TestStream::activate(&m, ch);
    let c = m.channel(s.id).unwrap();
    c.request_pty("xterm-256color", 80, 24, 0, 0).await.unwrap();
    assert!(c.request_env("TABBY_TEST_VAR", "hello-env").await.unwrap());
    assert!(!c.request_env("NOT_ACCEPTED", "x").await.unwrap());
    c.request_shell().await.unwrap();

    m.stream_write(s.id, Bytes::from_static(b"echo T=$TERM E=$TABBY_TEST_VAR\n"))
        .await
        .unwrap();
    let out = s.read_until(&m, "E=hello-env").await;
    assert!(out.contains("T=xterm-256color"), "{out}");

    m.stream_resize(s.id, 132, 50).await.unwrap();
    m.stream_write(s.id, Bytes::from_static(b"stty size\n"))
        .await
        .unwrap();
    s.read_until(&m, "50 132").await;

    m.stream_write(s.id, Bytes::from_static(b"exit 0\n"))
        .await
        .unwrap();
    let (_, events) = s.finish(&m).await;
    assert!(events.iter().any(|e| matches!(e, StreamEvent::Exit { code: Some(0), .. })));
}

#[tokio::test]
async fn closing_a_channel_from_our_side() {
    require_sshd!();
    let sshd = Sshd::start();
    let m = SshManager::new();
    let (id, _events) = login(&m, &sshd).await;
    let ch = m.open_session_channel(id).await.unwrap();
    let mut s = TestStream::activate(&m, ch);
    m.channel(s.id).unwrap().request_exec("sleep 30").await.unwrap();
    m.stream_close(s.id).await.unwrap();
    let (_, events) = s.finish(&m).await;
    assert_eq!(events.last(), Some(&StreamEvent::Closed));
    assert!(m.stream_write(s.id, Bytes::from_static(b"x")).await.is_err());
}

#[tokio::test]
async fn output_backpressure_follows_acks() {
    require_sshd!();
    let sshd = Sshd::start();
    let m = SshManager::new();
    let (id, _events) = login(&m, &sshd).await;
    let ch = m.open_session_channel(id).await.unwrap();
    let mut s = TestStream::activate(&m, ch);
    let total = 16 * 1024 * 1024;
    m.channel(s.id)
        .unwrap()
        .request_exec(&format!("head -c {total} /dev/zero"))
        .await
        .unwrap();

    // Without acks the producer stops a little past MAX_UNACKED.
    let mut received = 0usize;
    loop {
        match tokio::time::timeout(Duration::from_millis(1500), s.data.recv()).await {
            Ok(Some(d)) => received += d.len(),
            _ => break,
        }
    }
    assert!(received >= tabby_ssh::stream::MAX_UNACKED, "{received}");
    assert!(
        received < tabby_ssh::stream::MAX_UNACKED + 2 * tabby_ssh::stream::MAX_CHUNK,
        "output must pause without acks, got {received}"
    );

    s.received = received;
    m.stream_ack(s.id, received).unwrap();
    let (rest, events) = s.finish(&m).await;
    assert_eq!(received + rest.len(), total);
    assert!(events.contains(&StreamEvent::Exit {
        code: Some(0),
        signal: None,
        core_dumped: None,
        error_message: None
    }));
}

#[tokio::test]
async fn agent_authentication_and_identity() {
    require_sshd!();
    let sshd = Sshd::start();
    let agent = Agent::start(&sshd, &["id_agent", "id_unauthorized"]);
    let spec = AgentSpec::UnixSocket {
        path: agent.socket.to_string_lossy().to_string(),
    };
    let m = SshManager::new();

    let (id, _e) = connect(&m, &sshd).await;
    let r = m.auth_agent(id, &sshd.user, &spec, None).await.unwrap();
    assert!(r.success, "{r:?}");

    // A specific identity, given as the key blob (SshPublicKey.base64()).
    let agent_pub = tabby_ssh::keys::parse_public_key(&sshd.key("id_agent.pub")).unwrap();
    let info = tabby_ssh::keys::PublicKeyInfo::new(&agent_pub);
    let (id, _e) = connect(&m, &sshd).await;
    let r = m
        .auth_agent(id, &sshd.user, &spec, Some(&info.base64))
        .await
        .unwrap();
    assert!(r.success);

    // An identity the agent does not hold.
    let other = tabby_ssh::keys::parse_public_key(&sshd.key("id_rsa.pub")).unwrap();
    let (id, _e) = connect(&m, &sshd).await;
    let e = m
        .auth_agent(
            id,
            &sshd.user,
            &spec,
            Some(&tabby_ssh::keys::PublicKeyInfo::new(&other).base64),
        )
        .await
        .unwrap_err();
    assert_eq!(e.kind, "agent");
}

#[tokio::test]
async fn agent_stream_speaks_the_agent_protocol() {
    require_sshd!();
    let sshd = Sshd::start();
    let agent = Agent::start(&sshd, &["id_agent"]);
    let m = SshManager::new();
    let (data_sink, mut data) = sink();
    let (event_sink, _events) = sink();
    let id = m
        .agent_connect(
            &AgentSpec::UnixSocket {
                path: agent.socket.to_string_lossy().to_string(),
            },
            data_sink,
            event_sink,
        )
        .await
        .unwrap();
    // SSH2_AGENTC_REQUEST_IDENTITIES
    m.stream_write(id, Bytes::from_static(&[0, 0, 0, 1, 11]))
        .await
        .unwrap();
    let reply: Vec<u8> = recv(&mut data).await;
    assert_eq!(reply[4], 12, "SSH2_AGENT_IDENTITIES_ANSWER");
    assert_eq!(&reply[5..9], &[0, 0, 0, 1], "one identity");
    m.stream_close(id).await.unwrap();
}

#[tokio::test]
async fn agent_forwarding_bridges_to_the_local_agent() {
    require_sshd!();
    let sshd = Sshd::start();
    let agent = Agent::start(&sshd, &["id_agent"]);
    let spec = AgentSpec::UnixSocket {
        path: agent.socket.to_string_lossy().to_string(),
    };
    let m = SshManager::new();
    let (id, mut events) = login(&m, &sshd).await;

    let ch = m.open_session_channel(id).await.unwrap();
    let mut s = TestStream::activate(&m, ch);
    let c = m.channel(s.id).unwrap();
    c.request_agent_forwarding().await.unwrap();
    c.request_exec("ssh-add -l").await.unwrap();

    // The server opens an agent channel back; TS would decide, here we bridge.
    let m2 = m.clone();
    tokio::spawn(async move {
        while let Some(e) = events.recv().await {
            if let ClientEvent::AgentChannelOpen { channel } = e.event {
                m2.channel_bridge(channel, &BridgeTarget::Agent { agent: spec.clone() })
                    .await
                    .unwrap();
            }
        }
    });
    let (out, _) = s.finish(&m).await;
    let out = String::from_utf8_lossy(&out);
    assert!(out.contains("id_agent"), "remote ssh-add -l: {out}");
}

#[tokio::test]
async fn x11_forwarding_opens_channels_back() {
    require_sshd!();
    let sshd = Sshd::start();
    let m = SshManager::new();
    let (id, mut events) = login(&m, &sshd).await;

    // A fake X server.
    let x_server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let x_port = x_server.local_addr().unwrap().port();

    let ch = m.open_session_channel(id).await.unwrap();
    let mut s = TestStream::activate(&m, ch);
    let c = m.channel(s.id).unwrap();
    c.request_x11(false, "MIT-MAGIC-COOKIE-1", "00112233445566778899aabbccddeeff", 0)
        .await
        .unwrap();
    // Connect to the forwarded display (localhost:N -> port 6000+N) and say hello.
    c.request_exec(
        "d=${DISPLAY#*:}; d=${d%.*}; exec 3<>/dev/tcp/127.0.0.1/$((6000+d)); printf hello-x11 >&3; read -t 5 r <&3; echo got=$r",
    )
    .await
    .unwrap();

    let event = loop {
        let e = recv(&mut events).await;
        if let ClientEvent::X11ChannelOpen { .. } = e.event {
            break e.event;
        }
    };
    let ClientEvent::X11ChannelOpen { channel, client_address, .. } = event else {
        unreachable!()
    };
    assert_eq!(client_address, "127.0.0.1");
    m.channel_bridge(
        channel,
        &BridgeTarget::Tcp {
            host: "127.0.0.1".into(),
            port: x_port,
        },
    )
    .await
    .unwrap();
    let (mut x, _) = x_server.accept().await.unwrap();
    let mut hello = [0u8; 9];
    x.read_exact(&mut hello).await.unwrap();
    assert_eq!(&hello, b"hello-x11");
    x.write_all(b"pong\n").await.unwrap();
    let (out, _) = s.finish(&m).await;
    assert_eq!(String::from_utf8_lossy(&out), "got=pong\n");
}

#[tokio::test]
async fn disconnect_emits_event_and_forgets_client() {
    require_sshd!();
    let sshd = Sshd::start();
    let m = SshManager::new();
    let (id, mut events) = login(&m, &sshd).await;
    m.disconnect(id).await.unwrap();
    loop {
        if let ClientEvent::Disconnect { .. } = recv(&mut events).await.event {
            break;
        }
    }
    assert_eq!(
        m.open_session_channel(id).await.unwrap_err().kind,
        "notFound"
    );
}

#[tokio::test]
async fn server_going_away_emits_disconnect() {
    require_sshd!();
    let sshd = Sshd::start();
    let m = SshManager::new();
    let (id, mut events) = login(&m, &sshd).await;
    let ch = m.open_session_channel(id).await.unwrap();
    let mut s = TestStream::activate(&m, ch);
    m.channel(s.id)
        .unwrap()
        .request_exec("kill -TERM $PPID")
        .await
        .unwrap();
    let (_, stream_events) = s.finish(&m).await;
    assert_eq!(stream_events.last(), Some(&StreamEvent::Closed));
    loop {
        if let ClientEvent::Disconnect { .. } = recv(&mut events).await.event {
            break;
        }
    }
}

#[tokio::test]
async fn connection_timeout() {
    // A server that accepts TCP but never speaks SSH.
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let _keep = tokio::spawn(async move {
        let mut held = vec![];
        while let Ok((s, _)) = listener.accept().await {
            held.push(s);
        }
    });
    let m = SshManager::new();
    let (events, _rx) = sink();
    let started = std::time::Instant::now();
    let e = m
        .connect(
            TransportSpec::Socket {
                address: format!("127.0.0.1:{port}"),
            },
            ConnectConfig {
                connection_timeout_seconds: Some(1.0),
                ..Default::default()
            },
            events,
        )
        .await
        .unwrap_err();
    assert_eq!(e.kind, "timeout");
    assert!(started.elapsed() < Duration::from_secs(5));
}

#[tokio::test]
async fn keepalive_and_algorithm_preferences() {
    require_sshd!();
    let sshd = Sshd::start();
    let m = SshManager::new();
    let (events, mut rx) = sink();
    let m2 = m.clone();
    let config: ConnectConfig = serde_json::from_value(serde_json::json!({
        "preferred": {
            "ciphers": ["aes256-ctr"],
            "kex": ["curve25519-sha256"],
            "mac": ["hmac-sha2-256"],
            "key": ["ssh-ed25519"],
            "compression": ["zlib@openssh.com", "none"],
        },
        "keepaliveIntervalSeconds": 1,
        "keepaliveCountMax": 3,
    }))
    .unwrap();
    tokio::spawn(async move {
        while let Some(e) = rx.recv().await {
            let e: tabby_ssh::client::ClientEventEnvelope = e;
            if let ClientEvent::HostKey { request_id, .. } = e.event {
                m2.reply(request_id, serde_json::json!(true)).unwrap();
            }
        }
    });
    let id = m
        .connect(
            TransportSpec::Socket {
                address: sshd.address(),
            },
            config,
            events,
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
    // Idle past a few keepalive intervals; the connection must survive.
    tokio::time::sleep(Duration::from_secs(3)).await;
    let (out, _) = exec(&m, id, "echo still-here").await;
    assert_eq!(out, "still-here\n");
    let log = sshd.log();
    assert!(log.contains("Accepted publickey"), "{log}");
}
