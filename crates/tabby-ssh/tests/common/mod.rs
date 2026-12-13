//! Test harness: a throwaway OpenSSH server on a random port, run as the current
//! user (no root: no PAM, no password checks), with generated host and user keys.
#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::time::Duration;

use tabby_ssh::client::{ClientEvent, ClientEventEnvelope, ConnectConfig};
use tabby_ssh::transport::TransportSpec;
use tabby_ssh::{Error, SshManager};
pub use tabby_stream::{StreamEvent, StreamSink};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};

pub const SSHD: &str = "/usr/sbin/sshd";
pub const PASSPHRASE: &str = "correct horse";
pub const TIMEOUT: Duration = Duration::from_secs(15);

pub fn have_sshd() -> bool {
    Path::new(SSHD).exists()
}

/// Skip the test (with a message) when OpenSSH's server is not installed.
#[macro_export]
macro_rules! require_sshd {
    () => {
        if !common::have_sshd() {
            eprintln!("skipped: {} not found", common::SSHD);
            return;
        }
    };
}

pub fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

fn keygen(dir: &Path, name: &str, kind: &str, passphrase: &str) -> PathBuf {
    let path = dir.join(name);
    let mut cmd = Command::new("ssh-keygen");
    cmd.args(["-q", "-t", kind, "-N", passphrase, "-C", name, "-f"])
        .arg(&path);
    if kind == "rsa" {
        cmd.args(["-b", "2048"]);
    }
    let status = cmd.status().expect("ssh-keygen");
    assert!(status.success());
    path
}

pub struct Sshd {
    pub dir: tempfile::TempDir,
    pub port: u16,
    pub user: String,
    pub host_pub: String,
    child: Child,
}

impl Sshd {
    pub fn start() -> Self {
        Self::start_with("")
    }

    /// `extra` is appended to sshd_config.
    pub fn start_with(extra: &str) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        keygen(d, "host", "ed25519", "");
        keygen(d, "id_ed25519", "ed25519", "");
        keygen(d, "id_rsa", "rsa", "");
        keygen(d, "id_encrypted", "ed25519", PASSPHRASE);
        keygen(d, "id_agent", "ed25519", "");
        keygen(d, "id_unauthorized", "ed25519", "");
        let mut authorized = String::new();
        for k in ["id_ed25519", "id_rsa", "id_encrypted", "id_agent"] {
            authorized += &std::fs::read_to_string(d.join(format!("{k}.pub"))).unwrap();
        }
        std::fs::write(d.join("authorized_keys"), authorized).unwrap();
        std::fs::write(d.join("banner"), "Welcome to the tabby-ssh test server\n").unwrap();
        let port = free_port();
        let config = format!(
            "Port {port}
ListenAddress 127.0.0.1
HostKey {d}/host
PidFile {d}/sshd.pid
AuthorizedKeysFile {d}/authorized_keys
StrictModes no
UsePAM no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
AllowTcpForwarding yes
AllowAgentForwarding yes
X11Forwarding yes
X11UseLocalhost yes
AcceptEnv TABBY_TEST_*
Banner {d}/banner
Subsystem sftp internal-sftp
LogLevel VERBOSE
{extra}
",
            d = d.display()
        );
        std::fs::write(d.join("sshd_config"), config).unwrap();
        let log = std::fs::File::create(d.join("sshd.log")).unwrap();
        let child = Command::new(SSHD)
            .arg("-D")
            .arg("-e")
            .arg("-f")
            .arg(d.join("sshd_config"))
            .stdin(Stdio::null())
            .stdout(log.try_clone().unwrap())
            .stderr(log)
            .spawn()
            .expect("start sshd");
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while std::net::TcpStream::connect(("127.0.0.1", port)).is_err() {
            assert!(std::time::Instant::now() < deadline, "sshd did not start");
            std::thread::sleep(Duration::from_millis(20));
        }
        let user = String::from_utf8(Command::new("id").arg("-un").output().unwrap().stdout)
            .unwrap()
            .trim()
            .to_string();
        let host_pub = std::fs::read_to_string(d.join("host.pub")).unwrap();
        Self {
            dir,
            port,
            user,
            host_pub,
            child,
        }
    }

    pub fn path(&self, name: &str) -> PathBuf {
        self.dir.path().join(name)
    }

    pub fn key(&self, name: &str) -> String {
        std::fs::read_to_string(self.path(name)).unwrap()
    }

    pub fn address(&self) -> String {
        format!("127.0.0.1:{}", self.port)
    }

    pub fn log(&self) -> String {
        std::fs::read_to_string(self.path("sshd.log")).unwrap_or_default()
    }
}

impl Drop for Sshd {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// An `ssh-agent` holding `keys`, on its own socket.
pub struct Agent {
    pub socket: PathBuf,
    child: Child,
}

impl Agent {
    pub fn start(sshd: &Sshd, keys: &[&str]) -> Self {
        let socket = sshd.path("agent.sock");
        let child = Command::new("ssh-agent")
            .arg("-D")
            .arg("-a")
            .arg(&socket)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("ssh-agent");
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while !socket.exists() {
            assert!(std::time::Instant::now() < deadline, "ssh-agent did not start");
            std::thread::sleep(Duration::from_millis(20));
        }
        for k in keys {
            let status = Command::new("ssh-add")
                .arg("-q")
                .arg(sshd.path(k))
                .env("SSH_AUTH_SOCK", &socket)
                .stderr(Stdio::null())
                .status()
                .unwrap();
            assert!(status.success());
        }
        Self { socket, child }
    }
}

impl Drop for Agent {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub fn sink<T: Send + 'static>() -> (Arc<dyn Fn(T) + Send + Sync>, UnboundedReceiver<T>) {
    let (tx, rx) = unbounded_channel();
    (
        Arc::new(move |v| {
            let _ = tx.send(v);
        }),
        rx,
    )
}

pub async fn recv<T>(rx: &mut UnboundedReceiver<T>) -> T {
    tokio::time::timeout(TIMEOUT, rx.recv())
        .await
        .expect("timed out waiting for an event")
        .expect("event channel closed")
}

/// Connects; host keys are answered with `accept` (and recorded).
pub async fn connect_with(
    m: &SshManager,
    transport: TransportSpec,
    accept: bool,
) -> Result<(u32, UnboundedReceiver<ClientEventEnvelope>), Error> {
    let (tx, mut raw) = unbounded_channel::<ClientEventEnvelope>();
    let (fwd, events) = unbounded_channel();
    let m2 = m.clone();
    tokio::spawn(async move {
        while let Some(e) = raw.recv().await {
            if let ClientEvent::HostKey { request_id, .. } = &e.event {
                m2.reply(*request_id, serde_json::json!(accept)).unwrap();
            }
            let _ = fwd.send(e);
        }
    });
    let id = m
        .connect(
            transport,
            ConnectConfig::default(),
            Arc::new(move |e| {
                let _ = tx.send(e);
            }),
        )
        .await?;
    Ok((id, events))
}

pub async fn connect(m: &SshManager, sshd: &Sshd) -> (u32, UnboundedReceiver<ClientEventEnvelope>) {
    connect_with(
        m,
        TransportSpec::Socket {
            address: sshd.address(),
        },
        true,
    )
    .await
    .unwrap()
}

/// Connected and authenticated with `id_ed25519`.
pub async fn login(m: &SshManager, sshd: &Sshd) -> (u32, UnboundedReceiver<ClientEventEnvelope>) {
    let (id, events) = connect(m, sshd).await;
    let key = m.key_parse(&sshd.key("id_ed25519"), None).unwrap();
    let r = m
        .auth_publickey(id, &sshd.user, key.key_id, None)
        .await
        .unwrap();
    assert!(r.success, "{r:?}\n{}", sshd.log());
    (id, events)
}

/// A `tabby-stream` sink that forwards output and events to two channels.
pub struct ChannelPair {
    data: UnboundedSender<Vec<u8>>,
    events: UnboundedSender<StreamEvent>,
}

impl StreamSink for ChannelPair {
    fn send_data(&self, data: Vec<u8>) -> Result<(), String> {
        self.data.send(data).map_err(|e| e.to_string())
    }
    fn send_event(&self, event: &StreamEvent) -> Result<(), String> {
        self.events.send(event.clone()).map_err(|e| e.to_string())
    }
}

pub fn stream_sink() -> (
    Arc<dyn StreamSink>,
    UnboundedReceiver<Vec<u8>>,
    UnboundedReceiver<StreamEvent>,
) {
    let (data, data_rx) = unbounded_channel();
    let (events, events_rx) = unbounded_channel();
    (Arc::new(ChannelPair { data, events }), data_rx, events_rx)
}

/// An activated channel's output.
pub struct TestStream {
    pub id: u32,
    pub data: UnboundedReceiver<Vec<u8>>,
    pub events: UnboundedReceiver<StreamEvent>,
    /// Output bytes received so far (events carry the same running count).
    pub received: usize,
}

impl TestStream {
    pub fn activate(m: &SshManager, channel: u32) -> Self {
        let (sink, data, events) = stream_sink();
        let id = m.channel_activate(channel, sink).unwrap();
        Self { id, data, events, received: 0 }
    }

    /// Collects output and events until `closed`. Every event's `position` must equal the
    /// output received before it.
    pub async fn finish(&mut self, m: &SshManager) -> (Vec<u8>, Vec<StreamEvent>) {
        let mut out = Vec::new();
        let mut events = Vec::new();
        let deadline = tokio::time::Instant::now() + TIMEOUT;
        loop {
            // Events first: an event's output is already queued, but one sent before some output
            // (sshd's exit-status) must not be overtaken by it.
            tokio::select! {
                biased;
                Some(e) = self.events.recv() => {
                    // Output before an event is sent before it (chunks end at events).
                    while self.received < e.position as usize {
                        let Ok(d) = self.data.try_recv() else { break };
                        m.streams().ack(self.id, d.len());
                        self.received += d.len();
                        out.extend(d);
                    }
                    assert_eq!(e.position as usize, self.received, "position of {e:?}");
                    let closed = e.is_closed();
                    events.push(e);
                    if closed {
                        return (out, events);
                    }
                }
                Some(d) = self.data.recv() => {
                    m.streams().ack(self.id, d.len());
                    self.received += d.len();
                    out.extend(d);
                }
                _ = tokio::time::sleep_until(deadline) => panic!(
                    "timed out; output so far: {:?}, events: {events:?}",
                    String::from_utf8_lossy(&out)
                ),
            }
        }
    }

    /// Reads output until it contains `needle`.
    pub async fn read_until(&mut self, m: &SshManager, needle: &str) -> String {
        let mut out = Vec::new();
        while !String::from_utf8_lossy(&out).contains(needle) {
            let d = tokio::time::timeout(TIMEOUT, self.data.recv())
                .await
                .unwrap_or_else(|_| panic!("timed out waiting for {needle:?} in {:?}", String::from_utf8_lossy(&out)))
                .unwrap();
            m.streams().ack(self.id, d.len());
            self.received += d.len();
            out.extend(d);
        }
        String::from_utf8_lossy(&out).to_string()
    }
}

/// Runs `command` on a fresh exec channel and returns (stdout, events).
pub async fn exec(m: &SshManager, client: u32, command: &str) -> (String, Vec<StreamEvent>) {
    let ch = m.open_session_channel(client).await.unwrap();
    let mut s = TestStream::activate(m, ch);
    m.channel(s.id).unwrap().request_exec(command).await.unwrap();
    let (out, events) = s.finish(m).await;
    (String::from_utf8_lossy(&out).to_string(), events)
}

/// A TCP echo server; returns its port.
pub async fn echo_server() -> u16 {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        loop {
            let Ok((mut s, _)) = listener.accept().await else { break };
            tokio::spawn(async move {
                let mut buf = vec![0u8; 16384];
                loop {
                    match s.read(&mut buf).await {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            if s.write_all(&buf[..n]).await.is_err() {
                                break;
                            }
                        }
                    }
                }
            });
        }
    });
    port
}

/// Sends `msg` over a TCP connection to `port` and expects it echoed back.
pub async fn assert_echo(port: u16, msg: &[u8]) {
    let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port))
        .await
        .unwrap();
    s.write_all(msg).await.unwrap();
    let mut back = vec![0u8; msg.len()];
    tokio::time::timeout(TIMEOUT, s.read_exact(&mut back))
        .await
        .expect("echo timed out")
        .unwrap();
    assert_eq!(back, msg);
}
