//! Vault unlock with Windows Hello or Touch ID (`docs/biometric-vault-unlock.md`).
//!
//! The OS releases the master passphrase only after its own biometric prompt. The passphrase then
//! stays here, in a session per window, and the web view gets decrypted vault contents or new
//! ciphertext from [`session_decrypt`] / [`session_encrypt`], never the passphrase.

pub mod crypto;
mod platform;

use parking_lot::Mutex;
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::time::{Duration, Instant};
use tabby_stream::{Error, Result};
use zeroize::Zeroizing;

pub use platform::Method;

/// Next to config.yaml; holds no secret (see the platform modules for what it carries).
const ENROLMENT_FILE: &str = "vault-biometric.json";

/// What `vault_biometric_status` reports.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// `None` where no OS-enforced method exists or the build can't use it
    pub method: Option<Method>,
    pub enrolled: bool,
}

struct Session {
    passphrase: Zeroizing<String>,
    key: Option<crypto::DerivedKey>,
    expires: Instant,
}

static SESSIONS: LazyLock<Mutex<HashMap<String, Session>>> = LazyLock::new(Default::default);

/// The file whose presence means biometric unlock is set up.
pub fn enrolment_path(config_dir: &Path) -> PathBuf {
    config_dir.join(ENROLMENT_FILE)
}

/// Whether biometric unlock is possible here and enrolled. May block while asking the OS.
pub fn status(config_dir: &Path) -> Status {
    let method = platform::method();
    Status { method, enrolled: method.is_some() && enrolment_path(config_dir).exists() }
}

fn not_enrolled() -> Error {
    Error::new("not_enrolled", "biometric unlock is not set up")
}

/// Stores `passphrase` behind the OS prompt, after checking that it opens `vault`.
pub fn enroll(config_dir: &Path, passphrase: &str, vault: &serde_json::Value) -> Result<()> {
    platform::method().ok_or_else(|| Error::unsupported("biometric unlock is not available"))?;
    let stored = crypto::parse(vault)?;
    crypto::decrypt(&stored, passphrase, &mut None)?;
    let record = platform::enroll(passphrase)?;
    crate::config::write_atomic(&enrolment_path(config_dir), record.to_string().as_bytes())
        .map_err(|e| Error::other(format!("could not save the enrolment: {e}")))
}

/// Deletes the enrolment; `false` if there was none.
pub fn disable(config_dir: &Path) -> Result<bool> {
    let path = enrolment_path(config_dir);
    let existed = path.exists();
    platform::delete()?;
    if existed {
        std::fs::remove_file(&path).map_err(|e| Error::other(e.to_string()))?;
    }
    Ok(existed)
}

/// Shows the OS prompt, opens `vault` with the released passphrase and starts `window`'s session.
/// An enrolment that no longer opens the vault, or whose OS key is gone, is deleted.
pub fn unlock(config_dir: &Path, window: &str, vault: &serde_json::Value, remember_for: Duration) -> Result<()> {
    let path = enrolment_path(config_dir);
    let record: serde_json::Value = match std::fs::read(&path) {
        Ok(data) => serde_json::from_slice(&data).map_err(|_| not_enrolled())?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(not_enrolled()),
        Err(e) => return Err(Error::other(e.to_string())),
    };
    let stored = crypto::parse(vault)?;
    let passphrase = match platform::unlock(&record) {
        Err(e) if e.kind == "stale" => {
            let _ = disable(config_dir);
            return Err(e);
        }
        other => other?,
    };
    let mut key = None;
    if crypto::decrypt(&stored, &passphrase, &mut key).is_err() {
        let _ = disable(config_dir);
        return Err(stale("the vault passphrase changed since biometric unlock was set up"));
    }
    SESSIONS.lock().insert(
        window.to_string(),
        Session { passphrase, key, expires: Instant::now() + remember_for.max(Duration::from_secs(1)) },
    );
    Ok(())
}

pub(crate) fn stale(message: &str) -> Error {
    Error::new("stale", message)
}

fn with_session<T>(window: &str, f: impl FnOnce(&mut Session) -> Result<T>) -> Result<T> {
    let mut sessions = SESSIONS.lock();
    let now = Instant::now();
    sessions.retain(|_, s| s.expires > now);
    let session = sessions
        .get_mut(window)
        .ok_or_else(|| Error::new("locked", "the vault is locked"))?;
    f(session)
}

/// Decrypts `vault` using `window`'s session; `locked` without one.
pub fn session_decrypt(window: &str, vault: &serde_json::Value) -> Result<serde_json::Value> {
    let stored = crypto::parse(vault)?;
    with_session(window, |s| crypto::decrypt(&stored, &s.passphrase, &mut s.key))
}

/// Encrypts `content` using `window`'s session; `locked` without one.
pub fn session_encrypt(window: &str, content: &serde_json::Value, previous: Option<&serde_json::Value>) -> Result<crypto::StoredVaultV2> {
    // A format 1 or unreadable previous vault just means a fresh salt
    let previous = previous.and_then(|p| crypto::parse(p).ok());
    with_session(window, |s| crypto::encrypt(content, &s.passphrase, previous.as_ref(), &mut s.key))
}

/// Ends `window`'s session, wiping its passphrase.
pub fn session_end(window: &str) {
    SESSIONS.lock().remove(window);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn sessions_are_per_window_and_expire() {
        let vault: serde_json::Value = serde_json::from_str(include_str!("testdata/vault-v2.json")).unwrap();
        let insert = |label: &str, ttl: Duration| {
            SESSIONS.lock().insert(label.into(), Session {
                passphrase: Zeroizing::new("correct horse".into()),
                key: None,
                expires: Instant::now() + ttl,
            });
        };
        insert("test-a", Duration::from_secs(60));
        insert("test-expired", Duration::ZERO);
        let content = session_decrypt("test-a", &vault).unwrap();
        assert_eq!(content["secrets"][0]["value"], "hunter2");
        assert_eq!(session_decrypt("test-b", &vault).unwrap_err().kind, "locked");
        assert_eq!(session_decrypt("test-expired", &vault).unwrap_err().kind, "locked");

        let saved = session_encrypt("test-a", &json!({ "config": null, "secrets": [] }), Some(&vault)).unwrap();
        // The cached key belongs to the previous vault's salt, so it is reused
        assert_eq!(saved.kdf.salt, vault["kdf"]["salt"]);
        session_end("test-a");
        assert_eq!(session_decrypt("test-a", &vault).unwrap_err().kind, "locked");
    }

    #[test]
    fn unlock_without_enrolment() {
        let dir = tempfile::tempdir().unwrap();
        let vault: serde_json::Value = serde_json::from_str(include_str!("testdata/vault-v2.json")).unwrap();
        assert_eq!(unlock(dir.path(), "w", &vault, Duration::from_secs(1)).unwrap_err().kind, "not_enrolled");
        assert!(!status(dir.path()).enrolled);
    }
}
