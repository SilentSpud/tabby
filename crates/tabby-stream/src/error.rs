//! The error type every Tabby backend command returns.
//!
//! It serializes as `{ kind: string, message: string }` (CONTRACTS 2), which the frontend
//! surfaces as `BackendError`.

use serde::{Deserialize, Serialize};
use std::fmt;

/// Error returned by Tabby commands. `kind` is a short machine-readable category, `message`
/// a human-readable description.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Error {
    pub kind: String,
    pub message: String,
}

/// Convenience alias used by all Tabby crates.
pub type Result<T, E = Error> = std::result::Result<T, E>;

impl Error {
    pub fn new(kind: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            kind: kind.into(),
            message: message.into(),
        }
    }

    /// No stream / object with that id exists (any more).
    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new("notFound", message)
    }

    /// The caller passed something invalid.
    pub fn invalid_argument(message: impl Into<String>) -> Self {
        Self::new("invalidArgument", message)
    }

    /// The operation is not supported on this platform or by this kind of stream.
    pub fn unsupported(message: impl Into<String>) -> Self {
        Self::new("unsupported", message)
    }

    /// The stream (or other resource) is already closed.
    pub fn closed(message: impl Into<String>) -> Self {
        Self::new("closed", message)
    }

    /// Anything else.
    pub fn other(message: impl Into<String>) -> Self {
        Self::new("other", message)
    }

    /// Prefix the message with some context, keeping the kind.
    pub fn context(mut self, context: impl fmt::Display) -> Self {
        self.message = format!("{context}: {}", self.message);
        self
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} ({})", self.message, self.kind)
    }
}

impl std::error::Error for Error {}

impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        use std::io::ErrorKind as K;
        let kind = match e.kind() {
            K::NotFound => "notFound",
            K::PermissionDenied => "permissionDenied",
            K::AlreadyExists => "alreadyExists",
            K::InvalidInput | K::InvalidData => "invalidArgument",
            K::TimedOut => "timedOut",
            K::Unsupported => "unsupported",
            _ => "io",
        };
        Self::new(kind, e.to_string())
    }
}

impl From<tauri::Error> for Error {
    fn from(e: tauri::Error) -> Self {
        Self::new("tauri", e.to_string())
    }
}

impl From<serde_json::Error> for Error {
    fn from(e: serde_json::Error) -> Self {
        Self::new("invalidArgument", e.to_string())
    }
}

impl From<String> for Error {
    fn from(message: String) -> Self {
        Self::other(message)
    }
}

impl From<&str> for Error {
    fn from(message: &str) -> Self {
        Self::other(message)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_as_kind_and_message() {
        let e = Error::not_found("stream 3");
        assert_eq!(
            serde_json::to_value(&e).unwrap(),
            serde_json::json!({ "kind": "notFound", "message": "stream 3" })
        );
    }

    #[test]
    fn maps_io_kinds() {
        let e: Error = std::io::Error::new(std::io::ErrorKind::PermissionDenied, "nope").into();
        assert_eq!(e.kind, "permissionDenied");
    }
}
