//! Errors as `{ kind, message }`, the shape the desktop commands reject with (CONTRACTS 2), so
//! the russh shim surfaces them the same way. Mirrors `crates/tabby-ssh/src/error.rs`, whose
//! `keys.rs` and `sftp.rs` this crate compiles too.

use serde::Serialize;

/// A command's rejection.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Error {
    pub kind: &'static str,
    pub message: String,
}

/// Result with the crate's [`Error`].
pub type Result<T, E = Error> = std::result::Result<T, E>;

impl Error {
    /// An error with a kind the constructors below don't cover.
    pub fn new(kind: &'static str, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
        }
    }

    /// `notFound` for an id that no longer exists.
    pub fn not_found(what: &str, id: impl std::fmt::Display) -> Self {
        Self::new("notFound", format!("{what} {id} not found"))
    }

    /// `invalidArgument`.
    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new("invalidArgument", message)
    }

    /// A feature the browser build cannot offer (local sockets, agents, X11, ...).
    pub fn unsupported(what: &str) -> Self {
        Self::new(
            "unsupported",
            format!("{what} is not available in the browser"),
        )
    }

    /// `closed`.
    pub fn closed(message: impl Into<String>) -> Self {
        Self::new("closed", message)
    }

    /// `ssh`.
    pub fn ssh(e: russh::Error) -> Self {
        Self::new("ssh", e.to_string())
    }

    /// `io`.
    pub fn io(e: std::io::Error) -> Self {
        Self::new("io", e.to_string())
    }

    /// `sftp`.
    pub fn sftp(e: russh_sftp::client::error::Error) -> Self {
        Self::new("sftp", e.to_string())
    }

    /// Same Debug shape as the desktop (`Keys(KeyIsEncrypted)`, ...): tabby-ssh matches on it.
    pub fn keys(e: russh::keys::Error) -> Self {
        Self::new("keys", format!("Keys({e:?})"))
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

impl std::error::Error for Error {}

impl From<russh::Error> for Error {
    fn from(e: russh::Error) -> Self {
        Self::ssh(e)
    }
}

impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        Self::io(e)
    }
}

impl From<russh_sftp::client::error::Error> for Error {
    fn from(e: russh_sftp::client::error::Error) -> Self {
        Self::sftp(e)
    }
}

impl From<russh::keys::Error> for Error {
    fn from(e: russh::keys::Error) -> Self {
        Self::keys(e)
    }
}

impl From<serde_json::Error> for Error {
    fn from(e: serde_json::Error) -> Self {
        Self::invalid(e.to_string())
    }
}
