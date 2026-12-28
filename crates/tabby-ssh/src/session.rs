//! The client logic shared with the browser build (crates/tabby-ssh-web compiles this file
//! too): the russh handler, the authentication steps and the shapes they answer with. Each
//! side delivers the handler's events its own way, through [`HandlerEvents`].

use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use russh::client::{self, AuthResult, DisconnectReason, KeyboardInteractiveAuthResponse, Msg};
use russh::keys::{HashAlg, PrivateKey, PrivateKeyWithHashAlg, PublicKeyOrCertificate};
use russh::{Channel, ChannelOpenFailure, MethodSet};
use serde::{Deserialize, Serialize};
use tokio::sync::Notify;

use crate::algorithms::PreferredConfig;
use crate::error::{Error, Result};
use crate::keys::{self, PublicKeyInfo};

/// A channel the server opened (or we opened) that the frontend has not yet
/// activated is closed after this long: russh buffers its data meanwhile, and a
/// full buffer would stall the whole connection.
pub const PENDING_CHANNEL_TIMEOUT: Duration = Duration::from_secs(60);

/// `Config` of the npm `SSHClient.connect`.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectConfig {
    pub preferred: Option<PreferredConfig>,
    pub connection_timeout_seconds: Option<f64>,
    pub keepalive_interval_seconds: Option<f64>,
    pub keepalive_count_max: Option<usize>,
}

/// Seconds from a profile as a duration; `None` for unset, zero, negative or non-finite values.
pub fn secs(v: Option<f64>) -> Option<Duration> {
    v.filter(|s| s.is_finite() && *s > 0.0)
        .map(Duration::from_secs_f64)
}

/// `SshAuthResult` of the npm binding.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AuthResultInfo {
    pub success: bool,
    pub partial_success: bool,
    pub remaining_methods: Vec<String>,
}

fn methods(set: &MethodSet) -> Vec<String> {
    set.iter().map(String::from).collect()
}

impl From<AuthResult> for AuthResultInfo {
    fn from(r: AuthResult) -> Self {
        match r {
            AuthResult::Success => Self {
                success: true,
                partial_success: false,
                remaining_methods: vec![],
            },
            AuthResult::Failure {
                remaining_methods,
                partial_success,
            } => Self {
                success: false,
                partial_success,
                remaining_methods: methods(&remaining_methods),
            },
        }
    }
}

/// One keyboard-interactive question; `echo` false means the answer is secret.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct PromptInfo {
    pub prompt: String,
    pub echo: bool,
}

/// `KeyboardInteractiveAuthenticationState` of the npm binding.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KbdiState {
    /// `success`, `failure` or `infoRequest`
    pub state: &'static str,
    pub partial_success: bool,
    pub name: Option<String>,
    pub instructions: Option<String>,
    pub prompts: Vec<PromptInfo>,
    pub remaining_methods: Vec<String>,
}

impl From<KeyboardInteractiveAuthResponse> for KbdiState {
    fn from(r: KeyboardInteractiveAuthResponse) -> Self {
        let mut s = Self {
            state: "success",
            partial_success: false,
            name: None,
            instructions: None,
            prompts: vec![],
            remaining_methods: vec![],
        };
        match r {
            KeyboardInteractiveAuthResponse::Success => {}
            KeyboardInteractiveAuthResponse::Failure {
                remaining_methods,
                partial_success,
            } => {
                s.state = "failure";
                s.partial_success = partial_success;
                s.remaining_methods = methods(&remaining_methods);
            }
            KeyboardInteractiveAuthResponse::InfoRequest {
                name,
                instructions,
                prompts,
            } => {
                s.state = "infoRequest";
                s.name = Some(name);
                s.instructions = Some(instructions);
                s.prompts = prompts
                    .into_iter()
                    .map(|p| PromptInfo {
                        prompt: p.prompt,
                        echo: p.echo,
                    })
                    .collect();
            }
        }
        s
    }
}

/// A private key held in Rust, as the frontend refers to it.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ParsedKey {
    pub key_id: u32,
    pub algorithm: String,
    pub public_key: PublicKeyInfo,
}

impl ParsedKey {
    /// Describes `key` under the id it is stored as.
    pub fn new(key_id: u32, key: &PrivateKey) -> Self {
        let public_key = PublicKeyInfo::new(key.public_key());
        Self {
            key_id,
            algorithm: public_key.algorithm.clone(),
            public_key,
        }
    }
}

// ---- handler --------------------------------------------------------------

/// A channel the server opened to us.
pub enum ServerChannel {
    ForwardedTcpip {
        target_address: String,
        target_port: u32,
        client_address: String,
        client_port: u32,
    },
    X11 {
        client_address: String,
        client_port: u32,
    },
    Agent,
}

/// Where [`Handler`] delivers what the server does.
pub trait HandlerEvents: Send + 'static {
    /// `false` refuses every channel the server opens.
    const SERVER_CHANNELS: bool;
    /// The host key arrived: the connection timeout stops while the user looks at the prompt.
    fn kex_reached(&self);
    /// Resolves to the user's verdict on the host key.
    fn host_key(&self, key: PublicKeyInfo) -> impl Future<Output = bool> + Send;
    /// The server's pre-authentication banner.
    fn banner(&self, message: String);
    /// Only with [`SERVER_CHANNELS`](Self::SERVER_CHANNELS); the channel is already accepted.
    fn server_channel(&self, channel: Channel<Msg>, kind: ServerChannel);
    /// The connection ended.
    fn disconnected(&self, reason: Option<String>);
}

/// russh callbacks forwarded to a [`HandlerEvents`].
pub struct Handler<E>(pub E);

impl<E: HandlerEvents> Handler<E> {
    async fn open(
        &mut self,
        channel: Channel<Msg>,
        kind: ServerChannel,
        reply: client::ChannelOpenHandle,
    ) {
        if E::SERVER_CHANNELS {
            reply.accept().await;
            self.0.server_channel(channel, kind);
        } else {
            reply
                .reject(ChannelOpenFailure::AdministrativelyProhibited)
                .await;
        }
    }
}

impl<E: HandlerEvents> client::Handler for Handler<E> {
    type Error = Error;

    async fn check_server_key(&mut self, key: &PublicKeyOrCertificate) -> Result<bool> {
        self.0.kex_reached();
        Ok(self.0.host_key(PublicKeyInfo::new(&key.public_key())).await)
    }

    async fn auth_banner(&mut self, banner: &str, _session: &mut client::Session) -> Result<()> {
        self.0.banner(banner.to_string());
        Ok(())
    }

    async fn server_channel_open_forwarded_tcpip(
        &mut self,
        channel: Channel<Msg>,
        connected_address: &str,
        connected_port: u32,
        originator_address: &str,
        originator_port: u32,
        reply: client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<()> {
        let kind = ServerChannel::ForwardedTcpip {
            target_address: connected_address.to_string(),
            target_port: connected_port,
            client_address: originator_address.to_string(),
            client_port: originator_port,
        };
        self.open(channel, kind, reply).await;
        Ok(())
    }

    async fn server_channel_open_x11(
        &mut self,
        channel: Channel<Msg>,
        originator_address: &str,
        originator_port: u32,
        reply: client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<()> {
        let kind = ServerChannel::X11 {
            client_address: originator_address.to_string(),
            client_port: originator_port,
        };
        self.open(channel, kind, reply).await;
        Ok(())
    }

    async fn server_channel_open_agent_forward(
        &mut self,
        channel: Channel<Msg>,
        reply: client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<()> {
        self.open(channel, ServerChannel::Agent, reply).await;
        Ok(())
    }

    async fn disconnected(&mut self, reason: DisconnectReason<Self::Error>) -> Result<()> {
        let reason = match reason {
            DisconnectReason::ReceivedDisconnect(info) => {
                Some(format!("{:?}: {}", info.reason_code, info.message))
            }
            DisconnectReason::Error(e) => Some(e.message),
        };
        self.0.disconnected(reason);
        Ok(())
    }
}

/// `connect`, failing after `timeout` unless the host key arrives first. `sleep` is the
/// platform's timer.
pub async fn with_connect_timeout<T, S: Future<Output = ()>>(
    connect: impl Future<Output = Result<T>>,
    timeout: Option<Duration>,
    kex_reached: &Notify,
    sleep: impl FnOnce(Duration) -> S,
) -> Result<T> {
    let Some(timeout) = timeout else {
        return connect.await;
    };
    let timer = async {
        tokio::select! {
            _ = sleep(timeout) => {}
            // Stop counting once the server has shown its host key.
            _ = kex_reached.notified() => std::future::pending::<()>().await,
        }
    };
    tokio::select! {
        r = connect => r,
        _ = timer => Err(Error::new("timeout", "Connection timed out")),
    }
}

// ---- authentication -------------------------------------------------------

/// The strongest RSA signature hash the server accepts, SHA-256 if it doesn't say; `None` means SHA-1.
pub async fn best_rsa_hash<H: client::Handler>(h: &client::Handle<H>) -> Option<HashAlg> {
    match h.best_supported_rsa_hash().await {
        Ok(Some(hash)) => hash,
        // No server-sig-algs: every current server accepts rsa-sha2-256.
        _ => Some(HashAlg::Sha256),
    }
}

/// The `none` method, which also tells what the server offers.
pub async fn auth_none<H: client::Handler>(
    h: &mut client::Handle<H>,
    username: &str,
) -> Result<AuthResultInfo> {
    Ok(h.authenticate_none(username).await?.into())
}

/// Password authentication.
pub async fn auth_password<H: client::Handler>(
    h: &mut client::Handle<H>,
    username: &str,
    password: &str,
) -> Result<AuthResultInfo> {
    Ok(h.authenticate_password(username, password).await?.into())
}

/// `hash_algorithm` unset: the best the server offers for an RSA key.
pub async fn auth_publickey<H: client::Handler>(
    h: &mut client::Handle<H>,
    username: &str,
    key: Arc<PrivateKey>,
    hash_algorithm: Option<&str>,
) -> Result<AuthResultInfo> {
    let hash = match hash_algorithm {
        Some(name) => keys::hash_alg(Some(name))?,
        None if key.algorithm().is_rsa() => best_rsa_hash(h).await,
        None => None,
    };
    Ok(
        h.authenticate_publickey(username, PrivateKeyWithHashAlg::new(key, hash))
            .await?
            .into(),
    )
}

/// Begins keyboard-interactive authentication.
pub async fn auth_keyboard_interactive_start<H: client::Handler>(
    h: &mut client::Handle<H>,
    username: &str,
) -> Result<KbdiState> {
    Ok(
        h.authenticate_keyboard_interactive_start(username, None::<String>)
            .await?
            .into(),
    )
}

/// Answers the last prompts.
pub async fn auth_keyboard_interactive_respond<H: client::Handler>(
    h: &mut client::Handle<H>,
    responses: Vec<String>,
) -> Result<KbdiState> {
    Ok(h.authenticate_keyboard_interactive_respond(responses)
        .await?
        .into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn auth_states_match_the_npm_shape() {
        let v = serde_json::to_value(KbdiState::from(
            KeyboardInteractiveAuthResponse::InfoRequest {
                name: "n".into(),
                instructions: "i".into(),
                prompts: vec![russh::client::Prompt {
                    prompt: "Code: ".into(),
                    echo: false,
                }],
            },
        ))
        .unwrap();
        assert_eq!(v["state"], "infoRequest");
        assert_eq!(
            v["prompts"][0],
            json!({ "prompt": "Code: ", "echo": false })
        );
        let v = serde_json::to_value(AuthResultInfo::from(AuthResult::Failure {
            remaining_methods: MethodSet::empty(),
            partial_success: true,
        }))
        .unwrap();
        assert_eq!(
            v,
            json!({ "success": false, "partialSuccess": true, "remainingMethods": [] })
        );
    }
}
