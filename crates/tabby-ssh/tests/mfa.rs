//! Multi-step logins (password then one-time code) against an in-process russh
//! server, since the OpenSSH harness can't check passwords without root.
mod common;

use std::borrow::Cow;
use std::process::Command;
use std::sync::Arc;

use russh::keys::PrivateKey;
use russh::server::{self, Auth, Response};
use russh::{MethodKind, MethodSet};
use tabby_ssh::SshManager;
use tabby_ssh::transport::TransportSpec;
use tokio::net::TcpListener;

const USER: &str = "alice";
const PASSWORD: &str = "hunter2";
const CODE: &str = "123456";

#[derive(Clone, Copy)]
enum Flow {
    /// `AuthenticationMethods password,keyboard-interactive`
    PasswordThenKbdi,
    /// PAM behind keyboard-interactive: a password round, then a code round
    KbdiTwoRounds,
}

struct Handler {
    flow: Flow,
    password_ok: bool,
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

fn answer(response: Option<Response<'_>>) -> Option<String> {
    response?
        .next()
        .map(|b| String::from_utf8_lossy(&b).into_owned())
}

impl server::Handler for Handler {
    type Error = russh::Error;

    async fn auth_none(&mut self, _user: &str) -> Result<Auth, Self::Error> {
        Ok(Auth::Reject {
            proceed_with_methods: match self.flow {
                Flow::PasswordThenKbdi => only(MethodKind::Password),
                Flow::KbdiTwoRounds => only(MethodKind::KeyboardInteractive),
            },
            partial_success: false,
        })
    }

    async fn auth_password(&mut self, user: &str, password: &str) -> Result<Auth, Self::Error> {
        if matches!(self.flow, Flow::PasswordThenKbdi) && user == USER && password == PASSWORD {
            self.password_ok = true;
            return Ok(Auth::Reject {
                proceed_with_methods: only(MethodKind::KeyboardInteractive),
                partial_success: true,
            });
        }
        Ok(Auth::reject())
    }

    async fn auth_keyboard_interactive<'a>(
        &'a mut self,
        _user: &str,
        _submethods: &str,
        response: Option<Response<'a>>,
    ) -> Result<Auth, Self::Error> {
        let reply = answer(response);
        self.round += 1;
        match (self.flow, self.round, reply.as_deref()) {
            (Flow::PasswordThenKbdi, 1, None) if self.password_ok => Ok(ask("Verification code: ")),
            (Flow::PasswordThenKbdi, 2, Some(CODE)) => Ok(Auth::Accept),
            (Flow::KbdiTwoRounds, 1, None) => Ok(ask("Password: ")),
            (Flow::KbdiTwoRounds, 2, Some(PASSWORD)) => Ok(ask("Verification code: ")),
            (Flow::KbdiTwoRounds, 3, Some(CODE)) => Ok(Auth::Accept),
            _ => Ok(Auth::reject()),
        }
    }
}

fn host_key() -> PrivateKey {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("host");
    let ok = Command::new("ssh-keygen")
        .args(["-q", "-t", "ed25519", "-N", "", "-f"])
        .arg(&path)
        .status()
        .unwrap()
        .success();
    assert!(ok);
    russh::keys::decode_secret_key(&std::fs::read_to_string(path).unwrap(), None).unwrap()
}

async fn serve(flow: Flow) -> String {
    let mut config = server::Config::default();
    config.keys = vec![host_key()];
    config.auth_rejection_time = std::time::Duration::ZERO;
    let config = Arc::new(config);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap().to_string();
    tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let handler = Handler {
            flow,
            password_ok: false,
            round: 0,
        };
        if let Ok(session) = server::run_stream(config, stream, handler).await {
            let _ = session.await;
        }
    });
    address
}

async fn connect(flow: Flow) -> (SshManager, u32) {
    let address = serve(flow).await;
    let m = SshManager::new();
    let (id, _events) = common::connect_with(&m, TransportSpec::Socket { address }, true)
        .await
        .unwrap();
    std::mem::forget(_events);
    (m, id)
}

#[tokio::test]
async fn password_then_one_time_code() {
    let (m, id) = connect(Flow::PasswordThenKbdi).await;
    let none = m.auth_none(id, USER).await.unwrap();
    assert_eq!(none.remaining_methods, ["password"]);

    let pw = m.auth_password(id, USER, PASSWORD).await.unwrap();
    assert!(!pw.success && pw.partial_success, "{pw:?}");
    assert_eq!(pw.remaining_methods, ["keyboard-interactive"]);

    let k = m.auth_keyboard_interactive_start(id, USER).await.unwrap();
    assert_eq!(k.state, "infoRequest", "{k:?}");
    assert_eq!(k.prompts[0].prompt, "Verification code: ");

    let done = m
        .auth_keyboard_interactive_respond(id, vec![CODE.into()])
        .await
        .unwrap();
    assert_eq!(done.state, "success", "{done:?}");
}

#[tokio::test]
async fn keyboard_interactive_password_round_then_code_round() {
    let (m, id) = connect(Flow::KbdiTwoRounds).await;
    m.auth_none(id, USER).await.unwrap();

    let k = m.auth_keyboard_interactive_start(id, USER).await.unwrap();
    assert_eq!(k.prompts[0].prompt, "Password: ");
    let k = m
        .auth_keyboard_interactive_respond(id, vec![PASSWORD.into()])
        .await
        .unwrap();
    assert_eq!(k.state, "infoRequest", "{k:?}");
    assert_eq!(k.prompts[0].prompt, "Verification code: ");
    let done = m
        .auth_keyboard_interactive_respond(id, vec![CODE.into()])
        .await
        .unwrap();
    assert_eq!(done.state, "success", "{done:?}");
}

/// By hand, against OpenSSH with `KbdInteractiveAuthentication yes` and PAM's common-auth followed by
/// pam_google_authenticator, user alice/hunter2: `TABBY_MFA_SSHD=host:port TABBY_MFA_CODE=<current code>`.
/// `TABBY_MFA_PASSWORD_FIRST=1` shows why keyboard-interactive goes first: after a failed `password`
/// attempt that PAM stack fails pam_setcred and the server drops the authenticated connection.
#[tokio::test]
#[ignore]
async fn openssh_pam_password_then_code() {
    let address = std::env::var("TABBY_MFA_SSHD").unwrap();
    let code = std::env::var("TABBY_MFA_CODE").unwrap();
    let m = SshManager::new();
    let (id, _events) = common::connect_with(&m, TransportSpec::Socket { address }, true)
        .await
        .unwrap();
    eprintln!("none: {:?}", m.auth_none(id, USER).await);
    if std::env::var("TABBY_MFA_PASSWORD_FIRST").is_ok() {
        eprintln!("password: {:?}", m.auth_password(id, USER, PASSWORD).await);
    }
    let mut k = m.auth_keyboard_interactive_start(id, USER).await.unwrap();
    for _ in 0..5 {
        eprintln!("state: {k:?}");
        if k.state != "infoRequest" {
            break;
        }
        let answers = k
            .prompts
            .iter()
            .map(|p| {
                if p.prompt.contains("assword") {
                    PASSWORD.to_string()
                } else {
                    code.clone()
                }
            })
            .collect();
        k = m
            .auth_keyboard_interactive_respond(id, answers)
            .await
            .unwrap();
    }
    assert_eq!(k.state, "success");
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    eprintln!("session channel: {:?}", m.open_session_channel(id).await);
}
