//! Errors crossing the IPC boundary as `{ kind, message }` (CONTRACTS 2).

use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Error {
    pub kind: &'static str,
    pub message: String,
}

pub type Result<T, E = Error> = std::result::Result<T, E>;

impl Error {
    pub fn new(kind: &'static str, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
        }
    }

    pub fn not_found(what: &str, id: impl std::fmt::Display) -> Self {
        Self::new("notFound", format!("{what} {id} not found"))
    }

    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new("invalidArgument", message)
    }

    /// A refused global request (e.g. a remote forward on a port still bound) gets its own
    /// kind, so the frontend can tell it from a broken connection.
    pub fn ssh(e: russh::Error) -> Self {
        let kind = match e {
            russh::Error::RequestDenied => "requestDenied",
            _ => "ssh",
        };
        Self::new(kind, e.to_string())
    }

    pub fn io(e: std::io::Error) -> Self {
        Self::new("io", e.to_string())
    }

    pub fn sftp(e: russh_sftp::client::error::Error) -> Self {
        Self::new("sftp", e.to_string())
    }

    /// Key errors keep the Debug shape the `russh` npm binding produced
    /// (`Keys(KeyIsEncrypted)`, `Keys(SshKey(Crypto))`, ...): tabby-ssh matches
    /// on those strings to decide whether to prompt for a passphrase.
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

impl From<Error> for tabby_stream::Error {
    fn from(e: Error) -> Self {
        tabby_stream::Error::new(e.kind, e.message)
    }
}

impl From<tabby_stream::Error> for Error {
    fn from(e: tabby_stream::Error) -> Self {
        let kind = match e.kind.as_str() {
            "notFound" => "notFound",
            "closed" => "closed",
            "unsupported" => "unsupported",
            "invalidArgument" => "invalidArgument",
            "io" => "io",
            _ => "stream",
        };
        Self::new(kind, e.message)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_denied_has_its_own_kind() {
        assert_eq!(Error::from(russh::Error::RequestDenied).kind, "requestDenied");
        assert_eq!(Error::from(russh::Error::Disconnect).kind, "ssh");
    }
}
