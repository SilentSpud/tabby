//! SSH agent connections: `AgentConnectionSpec`, `SSHAgentStream`, `isPageantRunning`.

use russh::keys::agent::client::AgentClient;
use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::keys::PublicKeyInfo;
use crate::transport::BoxedDuplex;

/// `AgentConnectionSpec` of the npm API.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum AgentSpec {
    Pageant,
    NamedPipe { path: String },
    UnixSocket { path: String },
}

/// Whether Pageant is running; always `false` off Windows.
pub fn is_pageant_running() -> bool {
    #[cfg(windows)]
    {
        pageant::wmmessage::is_pageant_running()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// A key the agent holds, for picking one in a profile.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentIdentityInfo {
    pub comment: String,
    pub public_key: PublicKeyInfo,
}

/// Lists the agent's keys; only asks for identities, never for a signature.
pub async fn list_identities(spec: &AgentSpec) -> Result<Vec<AgentIdentityInfo>> {
    let mut agent = AgentClient::connect(connect(spec).await?);
    let identities = agent.request_identities().await.map_err(Error::keys)?;
    Ok(identities
        .iter()
        .map(|i| AgentIdentityInfo {
            comment: i.comment().to_string(),
            public_key: PublicKeyInfo::new(&i.public_key()),
        })
        .collect())
}

/// Connect to an agent; the result speaks the raw agent protocol.
pub async fn connect(spec: &AgentSpec) -> Result<BoxedDuplex> {
    let unsupported = |what: &str| {
        Err(Error::new(
            "unsupported",
            format!("{what} agents are not supported on this platform"),
        ))
    };
    match spec {
        AgentSpec::UnixSocket { path } => {
            #[cfg(unix)]
            {
                Ok(Box::new(connect_unix(path).await?))
            }
            #[cfg(not(unix))]
            {
                let _ = path;
                unsupported("Unix socket")
            }
        }
        AgentSpec::NamedPipe { path } => {
            #[cfg(windows)]
            {
                Ok(Box::new(connect_named_pipe(path).await?))
            }
            #[cfg(not(windows))]
            {
                let _ = path;
                unsupported("Named pipe")
            }
        }
        AgentSpec::Pageant => {
            #[cfg(windows)]
            {
                let stream = pageant::PageantStream::new()
                    .await
                    .map_err(|e| Error::new("agent", format!("Pageant: {e}")))?;
                Ok(Box::new(stream))
            }
            #[cfg(not(windows))]
            {
                unsupported("Pageant")
            }
        }
    }
}

#[cfg(unix)]
async fn connect_unix(path: &str) -> Result<tokio::net::UnixStream> {
    let err = |e: std::io::Error| Error::new("agent", format!("Could not connect to agent at {path}: {e}"));
    // `@name` is a Linux abstract-namespace socket (tabby-ssh skips its stat check too).
    #[cfg(any(target_os = "linux", target_os = "android"))]
    if let Some(name) = path.strip_prefix('@') {
        use std::os::linux::net::SocketAddrExt;
        let addr = std::os::unix::net::SocketAddr::from_abstract_name(name).map_err(err)?;
        let std_stream = std::os::unix::net::UnixStream::connect_addr(&addr).map_err(err)?;
        std_stream.set_nonblocking(true).map_err(err)?;
        return tokio::net::UnixStream::from_std(std_stream).map_err(err);
    }
    tokio::net::UnixStream::connect(path).await.map_err(err)
}

#[cfg(windows)]
async fn connect_named_pipe(path: &str) -> Result<tokio::net::windows::named_pipe::NamedPipeClient> {
    const ERROR_PIPE_BUSY: i32 = 231;
    loop {
        match tokio::net::windows::named_pipe::ClientOptions::new().open(path) {
            Ok(client) => return Ok(client),
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY) => {
                tokio::time::sleep(std::time::Duration::from_millis(50)).await
            }
            Err(e) => {
                return Err(Error::new(
                    "agent",
                    format!("Could not connect to agent at {path}: {e}"),
                ));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spec_deserialization() {
        let s: AgentSpec = serde_json::from_value(serde_json::json!({"kind": "pageant"})).unwrap();
        assert_eq!(s, AgentSpec::Pageant);
        let s: AgentSpec =
            serde_json::from_value(serde_json::json!({"kind": "unix-socket", "path": "/tmp/a"})).unwrap();
        assert_eq!(s, AgentSpec::UnixSocket { path: "/tmp/a".into() });
        let s: AgentSpec =
            serde_json::from_value(serde_json::json!({"kind": "named-pipe", "path": "\\\\.\\pipe\\x"})).unwrap();
        assert_eq!(s, AgentSpec::NamedPipe { path: "\\\\.\\pipe\\x".into() });
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn missing_socket_is_an_error() {
        let e = connect(&AgentSpec::UnixSocket { path: "/nonexistent/agent.sock".into() })
            .await
            .err()
            .unwrap();
        assert_eq!(e.kind, "agent");
    }
}
