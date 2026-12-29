//! The browser client's command core, run natively: against a throwaway OpenSSH server for
//! keys, channels, SFTP and jump hosts, and against an in-process russh server for password and
//! keyboard-interactive logins (OpenSSH can't check passwords without root). Sockets are plain
//! TCP here; in the browser they come from the connection gateway.

use std::borrow::Cow;
use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::rc::{Rc, Weak};
use std::sync::Arc;
use std::time::Duration;

use futures::future::LocalBoxFuture;
use russh::keys::PrivateKey;
use russh::server::{self, Auth, Response};
use russh::{MethodKind, MethodSet};
use serde_json::{Value, json};
use tabby_ssh_web::tunnel::BoxedDuplex;
use tabby_ssh_web::{Error, Host, Reply, Result, WebSsh};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::LocalSet;

const SSHD: &str = "/usr/sbin/sshd";
const TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, PartialEq)]
enum Msg {
    Json(Value),
    Bytes(Vec<u8>),
}

/// Records what the core emits and answers host key prompts with `accept`.
struct TestHost {
    ssh: RefCell<Weak<WebSsh>>,
    accept: bool,
    messages: RefCell<Vec<(u32, Msg)>>,
}

impl Host for TestHost {
    fn emit_json(&self, callback: u32, message: Value) {
        if message["event"] == "hostKey" {
            let ssh = self.ssh.borrow().upgrade().unwrap();
            let request_id = message["data"]["requestId"].clone();
            let accept = self.accept;
            tokio::task::spawn_local(async move {
                ssh.invoke(
                    "ssh_reply",
                    json!({ "clientId": 0, "requestId": request_id, "payload": accept }),
                    None,
                )
                .await
                .unwrap();
            });
        }
        self.messages
            .borrow_mut()
            .push((callback, Msg::Json(message)));
    }

    fn emit_bytes(&self, callback: u32, bytes: Vec<u8>) {
        self.messages
            .borrow_mut()
            .push((callback, Msg::Bytes(bytes)));
    }

    fn open_socket(&self, host: String, port: u16) -> LocalBoxFuture<'static, Result<BoxedDuplex>> {
        Box::pin(async move {
            let s = TcpStream::connect((host.as_str(), port))
                .await
                .map_err(|e| Error::new("io", e.to_string()))?;
            Ok(Box::new(s) as BoxedDuplex)
        })
    }
}

struct Harness {
    host: Rc<TestHost>,
    ssh: Rc<WebSsh>,
}

impl Harness {
    fn new(accept: bool) -> Self {
        let host = Rc::new(TestHost {
            ssh: RefCell::new(Weak::new()),
            accept,
            messages: RefCell::default(),
        });
        let ssh = WebSsh::new(host.clone());
        *host.ssh.borrow_mut() = Rc::downgrade(&ssh);
        Self { host, ssh }
    }

    async fn call(&self, cmd: &str, args: Value) -> Result<Value> {
        match self.ssh.invoke(cmd, args, None).await? {
            Reply::Json(v) => Ok(v),
            Reply::Bytes(b) => Ok(json!(b)),
        }
    }

    async fn call_with_body(&self, cmd: &str, args: Value, body: &[u8]) -> Result<Reply> {
        self.ssh.invoke(cmd, args, Some(body.to_vec())).await
    }

    async fn connect(&self, address: &str) -> Result<u32> {
        self.connect_with(address, json!({ "connectionTimeoutSeconds": 10 }))
            .await
    }

    async fn connect_with(&self, address: &str, config: Value) -> Result<u32> {
        let r = self
            .call(
                "ssh_connect",
                json!({ "transport": { "kind": "socket", "address": address }, "config": config, "onEvent": 1 }),
            )
            .await?;
        Ok(r["clientId"].as_u64().unwrap() as u32)
    }

    fn disconnected(&self) -> bool {
        self.events(1).iter().any(|e| e["event"] == "disconnect")
    }

    async fn key(&self, pem: &str) -> u32 {
        let r = self
            .call("ssh_key_parse", json!({ "data": pem, "passphrase": null }))
            .await
            .unwrap();
        r["keyId"].as_u64().unwrap() as u32
    }

    /// Activates a new session channel with output to callbacks `data` and `events`.
    async fn session(&self, client: u32, data: u32, events: u32) -> u32 {
        let r = self
            .call("ssh_open_session_channel", json!({ "clientId": client }))
            .await
            .unwrap();
        let r = self
            .call(
                "ssh_channel_activate",
                json!({ "channel": r["channel"], "onData": data, "onEvent": events }),
            )
            .await
            .unwrap();
        r["id"].as_u64().unwrap() as u32
    }

    fn output(&self, callback: u32) -> Vec<u8> {
        self.host
            .messages
            .borrow()
            .iter()
            .filter_map(|(c, m)| match m {
                Msg::Bytes(b) if *c == callback => Some(b.clone()),
                _ => None,
            })
            .flatten()
            .collect()
    }

    fn events(&self, callback: u32) -> Vec<Value> {
        self.host
            .messages
            .borrow()
            .iter()
            .filter_map(|(c, m)| match m {
                Msg::Json(v) if *c == callback => Some(v.clone()),
                _ => None,
            })
            .collect()
    }

    async fn until(&self, what: &str, f: impl Fn(&Self) -> bool) {
        let end = tokio::time::Instant::now() + TIMEOUT;
        while !f(self) {
            assert!(
                tokio::time::Instant::now() < end,
                "timed out waiting for {what}"
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }
}

fn run(test: impl std::future::Future<Output = ()>) {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    LocalSet::new().block_on(&rt, test);
}

// ---- OpenSSH --------------------------------------------------------------------------------

fn keygen(dir: &Path, name: &str, passphrase: &str) -> PathBuf {
    let path = dir.join(name);
    let ok = Command::new("ssh-keygen")
        .args(["-q", "-t", "ed25519", "-N", passphrase, "-C", name, "-f"])
        .arg(&path)
        .status()
        .expect("ssh-keygen")
        .success();
    assert!(ok);
    path
}

fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

/// A throwaway OpenSSH server run as the current user (no root: key logins only).
struct Sshd {
    dir: tempfile::TempDir,
    port: u16,
    user: String,
    child: Child,
}

impl Sshd {
    fn start() -> Option<Self> {
        if !Path::new(SSHD).exists() {
            eprintln!("skipped: {SSHD} not found");
            return None;
        }
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        keygen(d, "host", "");
        keygen(d, "id_ed25519", "");
        keygen(d, "id_encrypted", "secret");
        let mut authorized = std::fs::read_to_string(d.join("id_ed25519.pub")).unwrap();
        authorized += &std::fs::read_to_string(d.join("id_encrypted.pub")).unwrap();
        std::fs::write(d.join("authorized_keys"), authorized).unwrap();
        std::fs::write(
            d.join("banner"),
            "Welcome to the tabby-ssh-web test server\n",
        )
        .unwrap();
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
Banner {d}/banner
Subsystem sftp internal-sftp
",
            d = d.display()
        );
        std::fs::write(d.join("sshd_config"), config).unwrap();
        let child = Command::new(SSHD)
            .arg("-D")
            .arg("-f")
            .arg(d.join("sshd_config"))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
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
        Some(Self {
            dir,
            port,
            user,
            child,
        })
    }

    fn address(&self) -> String {
        format!("127.0.0.1:{}", self.port)
    }

    fn key(&self, name: &str) -> String {
        std::fs::read_to_string(self.dir.path().join(name)).unwrap()
    }
}

impl Drop for Sshd {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

async fn logged_in(h: &Harness, sshd: &Sshd) -> u32 {
    let client = h.connect(&sshd.address()).await.unwrap();
    let key = h.key(&sshd.key("id_ed25519")).await;
    let r = h
        .call("ssh_auth_publickey", json!({ "clientId": client, "username": sshd.user, "keyId": key, "hashAlgorithm": null }))
        .await
        .unwrap();
    assert_eq!(r["success"], true, "{r}");
    client
}

#[test]
fn exec_over_a_key_login() {
    let Some(sshd) = Sshd::start() else { return };
    run(async {
        let h = Harness::new(true);
        let client = logged_in(&h, &sshd).await;
        let events = h.events(1);
        let host_key = events
            .iter()
            .find(|e| e["event"] == "hostKey")
            .expect("host key event");
        assert_eq!(host_key["clientId"], client);
        assert_eq!(host_key["data"]["key"]["algorithm"], "ssh-ed25519");
        assert!(events.iter().any(|e| {
            e["event"] == "banner"
                && e["data"]["message"]
                    .as_str()
                    .unwrap()
                    .contains("tabby-ssh-web")
        }));

        let ch = h.session(client, 10, 11).await;
        h.call(
            "ssh_channel_request_exec",
            json!({ "id": ch, "command": "echo hello; echo oops >&2; exit 3" }),
        )
        .await
        .unwrap();
        h.until("closed", |h| {
            h.events(11).iter().any(|e| e["event"] == "closed")
        })
        .await;
        assert_eq!(String::from_utf8_lossy(&h.output(10)), "hello\n");
        let events = h.events(11);
        assert!(
            events
                .iter()
                .any(|e| e["event"] == "extendedData" && e["data"]["ext"] == 1)
        );
        assert!(
            events
                .iter()
                .any(|e| e["event"] == "exit" && e["data"]["code"] == 3),
            "{events:?}"
        );
        // Events carry how much output preceded them
        let closed = events.iter().find(|e| e["event"] == "closed").unwrap();
        assert_eq!(closed["position"], 6);

        h.call("ssh_disconnect", json!({ "clientId": client }))
            .await
            .unwrap();
        assert!(h.events(1).iter().any(|e| e["event"] == "disconnect"));
        let err = h
            .call("ssh_open_session_channel", json!({ "clientId": client }))
            .await
            .unwrap_err();
        assert_eq!(err.kind, "notFound");
    });
}

#[test]
fn interactive_shell() {
    let Some(sshd) = Sshd::start() else { return };
    run(async {
        let h = Harness::new(true);
        let client = logged_in(&h, &sshd).await;
        let ch = h.session(client, 10, 11).await;
        h.call(
            "ssh_channel_request_pty",
            json!({ "id": ch, "term": "xterm-256color", "cols": 80, "rows": 24 }),
        )
        .await
        .unwrap();
        h.call("ssh_channel_request_shell", json!({ "id": ch }))
            .await
            .unwrap();
        h.call(
            "stream_resize",
            json!({ "id": ch, "cols": 100, "rows": 30 }),
        )
        .await
        .unwrap();
        h.call_with_body(
            "stream_write",
            json!({ "id": ch }),
            b"echo marker-$((6*7)); stty size; exit\n",
        )
        .await
        .unwrap();
        h.until("shell output", |h| {
            String::from_utf8_lossy(&h.output(10)).contains("marker-42")
        })
        .await;
        h.until("closed", |h| {
            h.events(11).iter().any(|e| e["event"] == "closed")
        })
        .await;
        assert!(String::from_utf8_lossy(&h.output(10)).contains("30 100"));
        let err = h
            .call_with_body("stream_write", json!({ "id": ch }), b"x")
            .await
            .unwrap_err();
        assert!(matches!(err.kind, "closed" | "notFound"), "{err:?}");
    });
}

/// OpenSSH leaves a keepalive sent before the login unanswered, which shifts every later reply by one.
#[test]
fn a_slow_login_keeps_the_session() {
    let Some(sshd) = Sshd::start() else { return };
    run(async {
        let h = Harness::new(true);
        let client = h
            .connect_with(&sshd.address(), fast_keepalive())
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(350)).await;
        let key = h.key(&sshd.key("id_ed25519")).await;
        let r = h
            .call("ssh_auth_publickey", json!({ "clientId": client, "username": sshd.user, "keyId": key, "hashAlgorithm": null }))
            .await
            .unwrap();
        assert_eq!(r["success"], true, "{r}");
        tokio::time::sleep(Duration::from_millis(1500)).await;
        assert!(!h.disconnected());
        h.call("ssh_ping", json!({ "clientId": client, "timeoutMs": 2000 }))
            .await
            .unwrap();
    });
}

#[test]
fn rejected_host_key_fails_the_connection() {
    let Some(sshd) = Sshd::start() else { return };
    run(async {
        let h = Harness::new(false);
        assert!(h.connect(&sshd.address()).await.is_err());
    });
}

#[test]
fn encrypted_keys_need_their_passphrase() {
    let Some(sshd) = Sshd::start() else { return };
    run(async {
        let h = Harness::new(true);
        let pem = sshd.key("id_encrypted");
        let err = h
            .call("ssh_key_parse", json!({ "data": pem, "passphrase": null }))
            .await
            .unwrap_err();
        assert_eq!(err.message, "Keys(KeyIsEncrypted)");
        let r = h
            .call(
                "ssh_key_parse",
                json!({ "data": pem, "passphrase": "secret" }),
            )
            .await
            .unwrap();
        assert_eq!(r["publicKey"]["algorithm"], "ssh-ed25519");
    });
}

#[test]
fn sftp_round_trip() {
    let Some(sshd) = Sshd::start() else { return };
    run(async {
        let h = Harness::new(true);
        let client = logged_in(&h, &sshd).await;
        let r = h
            .call("ssh_open_session_channel", json!({ "clientId": client }))
            .await
            .unwrap();
        let r = h
            .call(
                "sftp_start",
                json!({ "channel": r["channel"], "onEvent": 20 }),
            )
            .await
            .unwrap();
        let sftp = r["sftpId"].clone();
        let path = sshd.dir.path().join("upload.txt").display().to_string();
        // OPEN_WRITE | OPEN_CREATE | OPEN_TRUNCATE
        let r = h
            .call(
                "sftp_open",
                json!({ "sftpId": sftp, "path": path, "mode": 0x02 | 0x08 | 0x10 }),
            )
            .await
            .unwrap();
        let file = r["fileId"].clone();
        h.call_with_body(
            "sftp_file_write",
            json!({ "fileId": file }),
            b"through the gateway",
        )
        .await
        .unwrap();
        h.call("sftp_file_close", json!({ "fileId": file }))
            .await
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "through the gateway"
        );

        let stat = h
            .call("sftp_stat", json!({ "sftpId": sftp, "path": path }))
            .await
            .unwrap();
        assert_eq!(stat["size"], 19);
        let r = h
            .call(
                "sftp_open",
                json!({ "sftpId": sftp, "path": path, "mode": 0x01 }),
            )
            .await
            .unwrap();
        let read = h
            .ssh
            .invoke(
                "sftp_file_read",
                json!({ "fileId": r["fileId"], "length": 1024 }),
                None,
            )
            .await
            .unwrap();
        assert_eq!(read, Reply::Bytes(b"through the gateway".to_vec()));
        let listing = h
            .call(
                "sftp_read_dir",
                json!({ "sftpId": sftp, "path": sshd.dir.path().display().to_string() }),
            )
            .await
            .unwrap();
        assert!(
            listing
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["name"] == "upload.txt")
        );
        h.call("sftp_close", json!({ "sftpId": sftp }))
            .await
            .unwrap();
        let err = h
            .call("sftp_stat", json!({ "sftpId": sftp, "path": path }))
            .await
            .unwrap_err();
        assert_eq!(err.kind, "notFound");
    });
}

/// OpenSSH's `sftp-server` binary, where the distribution puts it.
fn sftp_server_binary() -> Option<&'static str> {
    [
        "/usr/lib/openssh/sftp-server",
        "/usr/libexec/openssh/sftp-server",
        "/usr/libexec/sftp-server",
        "/usr/lib/ssh/sftp-server",
    ]
    .into_iter()
    .find(|p| Path::new(p).exists())
}

#[test]
fn sftp_through_a_server_command() {
    let Some(sshd) = Sshd::start() else { return };
    let Some(server) = sftp_server_binary() else {
        eprintln!("skipped: no sftp-server binary");
        return;
    };
    run(async {
        let h = Harness::new(true);
        let client = logged_in(&h, &sshd).await;
        let r = h
            .call("ssh_open_session_channel", json!({ "clientId": client }))
            .await
            .unwrap();
        let r = h
            .call(
                "sftp_start",
                json!({ "channel": r["channel"], "serverCommand": server, "onEvent": 20 }),
            )
            .await
            .unwrap();
        let dir = sshd.dir.path().display().to_string();
        let stat = h
            .call("sftp_stat", json!({ "sftpId": r["sftpId"], "path": dir }))
            .await
            .unwrap();
        assert_eq!(stat["type"], 0);

        // A missing binary fails the start instead of leaving it waiting
        let r = h
            .call("ssh_open_session_channel", json!({ "clientId": client }))
            .await
            .unwrap();
        let started = tokio::time::timeout(
            TIMEOUT,
            h.call(
                "sftp_start",
                json!({ "channel": r["channel"], "serverCommand": "/nonexistent/sftp-server", "onEvent": 21 }),
            ),
        )
        .await
        .expect("sftp_start hung on a missing server");
        assert!(started.is_err());
    });
}

#[test]
fn jump_host_over_a_direct_tcpip_channel() {
    let Some(sshd) = Sshd::start() else { return };
    run(async {
        let h = Harness::new(true);
        let jump = logged_in(&h, &sshd).await;
        let r = h
            .call(
                "ssh_open_direct_tcpip",
                json!({ "clientId": jump, "addressToConnectTo": "127.0.0.1", "portToConnectTo": sshd.port, "originatorAddress": "127.0.0.1", "originatorPort": 0 }),
            )
            .await
            .unwrap();
        let r = h
            .call("ssh_connect", json!({ "transport": { "kind": "sshChannel", "channel": r["channel"] }, "onEvent": 2 }))
            .await
            .unwrap();
        let inner = r["clientId"].as_u64().unwrap() as u32;
        let key = h.key(&sshd.key("id_ed25519")).await;
        let r = h
            .call(
                "ssh_auth_publickey",
                json!({ "clientId": inner, "username": sshd.user, "keyId": key }),
            )
            .await
            .unwrap();
        assert_eq!(r["success"], true);
        let ch = h.session(inner, 30, 31).await;
        h.call(
            "ssh_channel_request_exec",
            json!({ "id": ch, "command": "echo hopped" }),
        )
        .await
        .unwrap();
        h.until("output", |h| h.output(30) == b"hopped\n").await;
    });
}

#[test]
fn local_features_are_refused() {
    let Some(sshd) = Sshd::start() else { return };
    run(async {
        let h = Harness::new(true);
        let client = logged_in(&h, &sshd).await;
        let ch = h.session(client, 10, 11).await;
        for (cmd, args) in [
            ("ssh_channel_request_x11", json!({ "id": ch })),
            ("ssh_channel_request_agent_forwarding", json!({ "id": ch })),
            ("ssh_auth_agent", json!({ "clientId": client })),
            ("ssh_forward_start", json!({ "clientId": client })),
            ("ssh_tcpip_forward", json!({ "clientId": client })),
            ("ssh_agent_connect", json!({})),
            ("ssh_agent_identities", json!({})),
        ] {
            let err = h.call(cmd, args).await.unwrap_err();
            assert_eq!(err.kind, "unsupported", "{cmd}");
            assert!(err.message.contains("browser"), "{cmd}: {}", err.message);
        }
        let err = h
            .call("ssh_connect", json!({ "transport": { "kind": "command", "command": "nc", "args": [] }, "onEvent": 3 }))
            .await
            .unwrap_err();
        assert_eq!(err.kind, "unsupported");
    });
}

// ---- password and keyboard-interactive, against russh ----------------------------------------

const USER: &str = "alice";
const PASSWORD: &str = "hunter2";
const CODE: &str = "123456";

#[derive(Clone, Copy)]
enum Flow {
    Password,
    /// PAM behind keyboard-interactive: a password round, then a one-time code round
    KbdiTwoRounds,
}

struct ServerHandler {
    flow: Flow,
    round: u8,
}

fn only(kind: MethodKind) -> Option<MethodSet> {
    Some(MethodSet::from(&[kind][..]))
}

fn ask(prompt: &'static str) -> Auth {
    Auth::Partial {
        name: Cow::Borrowed(""),
        instructions: Cow::Borrowed(""),
        prompts: Cow::Owned(vec![(Cow::Borrowed(prompt), false)]),
    }
}

impl server::Handler for ServerHandler {
    type Error = russh::Error;

    async fn auth_none(&mut self, _user: &str) -> std::result::Result<Auth, Self::Error> {
        Ok(Auth::Reject {
            proceed_with_methods: match self.flow {
                Flow::Password => only(MethodKind::Password),
                Flow::KbdiTwoRounds => only(MethodKind::KeyboardInteractive),
            },
            partial_success: false,
        })
    }

    async fn auth_password(
        &mut self,
        user: &str,
        password: &str,
    ) -> std::result::Result<Auth, Self::Error> {
        if matches!(self.flow, Flow::Password) && user == USER && password == PASSWORD {
            return Ok(Auth::Accept);
        }
        Ok(Auth::Reject {
            proceed_with_methods: only(MethodKind::Password),
            partial_success: false,
        })
    }

    async fn auth_keyboard_interactive<'a>(
        &'a mut self,
        _user: &str,
        _submethods: &str,
        response: Option<Response<'a>>,
    ) -> std::result::Result<Auth, Self::Error> {
        let reply = response
            .and_then(|mut r| r.next())
            .map(|b| String::from_utf8_lossy(&b).into_owned());
        self.round += 1;
        match (self.flow, self.round, reply.as_deref()) {
            (Flow::KbdiTwoRounds, 1, None) => Ok(ask("Password: ")),
            (Flow::KbdiTwoRounds, 2, Some(PASSWORD)) => Ok(ask("Verification code: ")),
            (Flow::KbdiTwoRounds, 3, Some(CODE)) => Ok(Auth::Accept),
            _ => Ok(Auth::reject()),
        }
    }
}

async fn russh_server(flow: Flow) -> String {
    let dir = tempfile::tempdir().unwrap();
    let key: PrivateKey = russh::keys::decode_secret_key(
        &std::fs::read_to_string(keygen(dir.path(), "host", "")).unwrap(),
        None,
    )
    .unwrap();
    let mut config = server::Config::default();
    config.keys = vec![key];
    config.auth_rejection_time = Duration::ZERO;
    let config = Arc::new(config);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap().to_string();
    tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        if let Ok(session) =
            server::run_stream(config, stream, ServerHandler { flow, round: 0 }).await
        {
            let _ = session.await;
        }
    });
    address
}

#[test]
fn password_login() {
    run(async {
        let h = Harness::new(true);
        let client = h
            .connect(&russh_server(Flow::Password).await)
            .await
            .unwrap();
        let none = h
            .call(
                "ssh_auth_none",
                json!({ "clientId": client, "username": USER }),
            )
            .await
            .unwrap();
        assert_eq!(none["remainingMethods"], json!(["password"]));
        let bad = h
            .call(
                "ssh_auth_password",
                json!({ "clientId": client, "username": USER, "password": "nope" }),
            )
            .await
            .unwrap();
        assert_eq!(bad["success"], false);
        let ok = h
            .call(
                "ssh_auth_password",
                json!({ "clientId": client, "username": USER, "password": PASSWORD }),
            )
            .await
            .unwrap();
        assert_eq!(ok["success"], true);
    });
}

fn fast_keepalive() -> Value {
    json!({ "connectionTimeoutSeconds": 10, "keepaliveIntervalSeconds": 0.1, "keepaliveCountMax": 3 })
}

/// Relays one connection to `target` until the sender says stop; then both sockets stay open, silent.
async fn stallable(target: String) -> (String, tokio::sync::oneshot::Sender<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap().to_string();
    let (stall, stalled) = tokio::sync::oneshot::channel::<()>();
    tokio::spawn(async move {
        let (mut a, _) = listener.accept().await.unwrap();
        let mut b = TcpStream::connect(target).await.unwrap();
        tokio::select! {
            _ = tokio::io::copy_bidirectional(&mut a, &mut b) => {}
            _ = stalled => tokio::time::sleep(Duration::from_secs(30)).await,
        }
    });
    (address, stall)
}

#[test]
fn keepalives_wait_for_the_login_then_notice_a_dead_server() {
    run(async {
        for flow in [Flow::Password, Flow::KbdiTwoRounds] {
            let h = Harness::new(true);
            let (address, stall) = stallable(russh_server(flow).await).await;
            let client = h.connect_with(&address, fast_keepalive()).await.unwrap();
            // Someone looking for their password
            tokio::time::sleep(Duration::from_millis(1500)).await;
            assert!(!h.disconnected(), "dropped at the prompt");
            match flow {
                Flow::Password => {
                    h.call(
                        "ssh_auth_password",
                        json!({ "clientId": client, "username": USER, "password": PASSWORD }),
                    )
                    .await
                    .unwrap();
                }
                Flow::KbdiTwoRounds => {
                    h.call(
                        "ssh_auth_keyboard_interactive_start",
                        json!({ "clientId": client, "username": USER }),
                    )
                    .await
                    .unwrap();
                    for answer in [PASSWORD, CODE] {
                        h.call(
                            "ssh_auth_keyboard_interactive_respond",
                            json!({ "clientId": client, "responses": [answer] }),
                        )
                        .await
                        .unwrap();
                    }
                }
            }
            tokio::time::sleep(Duration::from_millis(1000)).await;
            assert!(!h.disconnected(), "dropped after the login");
            stall.send(()).unwrap();
            h.until("the disconnect", Harness::disconnected).await;
        }
    });
}

#[test]
fn ping_times_a_round_trip() {
    run(async {
        let h = Harness::new(true);
        let client = h
            .connect(&russh_server(Flow::Password).await)
            .await
            .unwrap();
        h.call(
            "ssh_auth_password",
            json!({ "clientId": client, "username": USER, "password": PASSWORD }),
        )
        .await
        .unwrap();
        for timeout in [json!(null), json!(5000)] {
            let r = h
                .call("ssh_ping", json!({ "clientId": client, "timeoutMs": timeout }))
                .await
                .unwrap();
            let ms = r["ms"].as_f64().unwrap();
            assert!((0.0..5000.0).contains(&ms), "{ms}");
        }
        h.call("ssh_disconnect", json!({ "clientId": client }))
            .await
            .unwrap();
        let err = h
            .call("ssh_ping", json!({ "clientId": client }))
            .await
            .unwrap_err();
        assert_eq!(err.kind, "notFound");
    });
}

#[test]
fn keyboard_interactive_password_then_one_time_code() {
    run(async {
        let h = Harness::new(true);
        let client = h
            .connect(&russh_server(Flow::KbdiTwoRounds).await)
            .await
            .unwrap();
        let k = h
            .call(
                "ssh_auth_keyboard_interactive_start",
                json!({ "clientId": client, "username": USER }),
            )
            .await
            .unwrap();
        assert_eq!(k["state"], "infoRequest");
        assert_eq!(k["prompts"][0]["prompt"], "Password: ");
        let k = h
            .call(
                "ssh_auth_keyboard_interactive_respond",
                json!({ "clientId": client, "responses": [PASSWORD] }),
            )
            .await
            .unwrap();
        assert_eq!(k["prompts"][0]["prompt"], "Verification code: ");
        let k = h
            .call(
                "ssh_auth_keyboard_interactive_respond",
                json!({ "clientId": client, "responses": [CODE] }),
            )
            .await
            .unwrap();
        assert_eq!(k["state"], "success", "{k}");
    });
}

#[test]
fn connection_timeout() {
    run(async {
        // Accepts and then says nothing
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap().to_string();
        tokio::spawn(async move {
            let _s = listener.accept().await;
            tokio::time::sleep(Duration::from_secs(30)).await;
        });
        let h = Harness::new(true);
        let err = h
            .call(
                "ssh_connect",
                json!({ "transport": { "kind": "socket", "address": address }, "config": { "connectionTimeoutSeconds": 0.3 }, "onEvent": 1 }),
            )
            .await
            .unwrap_err();
        assert_eq!(err.kind, "timeout");
    });
}
