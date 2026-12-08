//! OS keychain access compatible with the entries `keytar` 7 wrote, so saved SSH and vault
//! passwords survive the move from Electron. keytar's naming per OS (`keytar_posix.cc`,
//! `keytar_win.cc`, `keytar_mac.cc`):
//!
//! * **Linux** (libsecret): schema `org.freedesktop.Secret.Generic`, attributes
//!   `service` and `account` (libsecret also stores `xdg:schema` = the schema name and matches
//!   on it), label `"{service}/{account}"`, default collection, content type `text/plain`.
//!   The `keyring` crate's secret-service store uses `service`/`username` instead, so this
//!   module talks to the Secret Service directly.
//! * **Windows** (Credential Manager): generic credential with target name
//!   `"{service}/{account}"`, user name `account`, persistence `CRED_PERSIST_ENTERPRISE`, and
//!   the password stored as **UTF-8** bytes (keyring's `set_password` would write UTF-16).
//! * **macOS** (Keychain): generic password with service `service` and account `account`,
//!   UTF-8 bytes. Same as keyring's default.

use tabby_stream::{Error, Result};

/// libsecret schema name keytar uses.
pub const LINUX_SCHEMA: &str = "org.freedesktop.Secret.Generic";

/// keytar's Linux label and Windows target name.
pub fn keytar_target(service: &str, account: &str) -> String {
    format!("{service}/{account}")
}

/// Read a password; `None` if there is no entry.
pub fn get_password(service: &str, account: &str) -> Result<Option<String>> {
    imp::get(service, account)
}

/// Create or replace a password.
pub fn set_password(service: &str, account: &str, password: &str) -> Result<()> {
    imp::set(service, account, password)
}

/// Delete a password; `false` if there was none.
pub fn delete_password(service: &str, account: &str) -> Result<bool> {
    imp::delete(service, account)
}

#[cfg(target_os = "linux")]
mod imp {
    use super::*;
    use dbus_secret_service::{EncryptionType, Item, SecretService};
    use std::collections::HashMap;

    fn err(e: dbus_secret_service::Error) -> Error {
        let kind = match e {
            dbus_secret_service::Error::Unavailable => "unavailable",
            dbus_secret_service::Error::Locked | dbus_secret_service::Error::Prompt => "locked",
            _ => "keychain",
        };
        Error::new(kind, e.to_string())
    }

    fn connect() -> Result<SecretService> {
        SecretService::connect(EncryptionType::Dh).map_err(err)
    }

    pub(super) fn attributes<'a>(service: &'a str, account: &'a str, with_schema: bool) -> HashMap<&'a str, &'a str> {
        let mut attrs = HashMap::from([("service", service), ("account", account)]);
        if with_schema {
            attrs.insert("xdg:schema", LINUX_SCHEMA);
        }
        attrs
    }

    /// Items matching keytar's attributes, unlocked. Like libsecret, match the schema name
    /// first; fall back to items without it (written by other libsecret clients).
    fn find<'a>(ss: &'a SecretService, service: &str, account: &str) -> Result<Vec<Item<'a>>> {
        for with_schema in [true, false] {
            let found = ss
                .search_items(attributes(service, account, with_schema))
                .map_err(err)?;
            let mut items = found.unlocked;
            if !found.locked.is_empty() {
                for item in &found.locked {
                    item.unlock().map_err(err)?;
                }
                items.extend(found.locked);
            }
            if !items.is_empty() {
                return Ok(items);
            }
        }
        Ok(Vec::new())
    }

    pub(super) fn get(service: &str, account: &str) -> Result<Option<String>> {
        let ss = connect()?;
        let items = find(&ss, service, account)?;
        let Some(item) = items.first() else {
            return Ok(None);
        };
        let secret = item.get_secret().map_err(err)?;
        String::from_utf8(secret)
            .map(Some)
            .map_err(|_| Error::new("keychain", "the stored password is not valid UTF-8"))
    }

    pub(super) fn set(service: &str, account: &str, password: &str) -> Result<()> {
        let ss = connect()?;
        let collection = ss.get_default_collection().map_err(err)?;
        collection.ensure_unlocked().map_err(err)?;
        collection
            .create_item(
                &keytar_target(service, account),
                attributes(service, account, true),
                password.as_bytes(),
                true,
                "text/plain",
            )
            .map_err(err)?;
        Ok(())
    }

    pub(super) fn delete(service: &str, account: &str) -> Result<bool> {
        let ss = connect()?;
        let items = find(&ss, service, account)?;
        for item in &items {
            item.delete().map_err(err)?;
        }
        Ok(!items.is_empty())
    }
}

#[cfg(any(windows, target_os = "macos"))]
mod imp {
    use super::*;
    use keyring_core::Entry;
    use std::collections::HashMap;
    use std::sync::OnceLock;

    fn err(e: keyring_core::Error) -> Error {
        Error::new("keychain", e.to_string())
    }

    fn init() -> Result<()> {
        static INIT: OnceLock<std::result::Result<(), String>> = OnceLock::new();
        INIT.get_or_init(|| {
            #[cfg(windows)]
            let store = windows_native_keyring_store::Store::new().map_err(|e| e.to_string())?;
            #[cfg(target_os = "macos")]
            let store = apple_native_keyring_store::keychain::Store::new().map_err(|e| e.to_string())?;
            keyring_core::set_default_store(store);
            Ok(())
        })
        .clone()
        .map_err(|e| Error::new("unavailable", e))
    }

    fn entry(service: &str, account: &str) -> Result<Entry> {
        init()?;
        #[cfg(windows)]
        {
            let target = keytar_target(service, account);
            let mods = HashMap::from([("target", target.as_str()), ("persistence", "Enterprise")]);
            Entry::new_with_modifiers(service, account, &mods).map_err(err)
        }
        #[cfg(target_os = "macos")]
        {
            let _ = HashMap::<&str, &str>::new();
            Entry::new(service, account).map_err(err)
        }
    }

    pub(super) fn get(service: &str, account: &str) -> Result<Option<String>> {
        match entry(service, account)?.get_secret() {
            Ok(bytes) => String::from_utf8(bytes)
                .map(Some)
                .map_err(|_| Error::new("keychain", "the stored password is not valid UTF-8")),
            Err(keyring_core::Error::NoEntry) => Ok(None),
            Err(e) => Err(err(e)),
        }
    }

    pub(super) fn set(service: &str, account: &str, password: &str) -> Result<()> {
        entry(service, account)?
            .set_secret(password.as_bytes())
            .map_err(err)
    }

    pub(super) fn delete(service: &str, account: &str) -> Result<bool> {
        match entry(service, account)?.delete_credential() {
            Ok(()) => Ok(true),
            Err(keyring_core::Error::NoEntry) => Ok(false),
            Err(e) => Err(err(e)),
        }
    }
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
mod imp {
    use super::*;
    pub(super) fn get(_: &str, _: &str) -> Result<Option<String>> {
        Err(Error::unsupported("no keychain on this platform"))
    }
    pub(super) fn set(_: &str, _: &str, _: &str) -> Result<()> {
        Err(Error::unsupported("no keychain on this platform"))
    }
    pub(super) fn delete(_: &str, _: &str) -> Result<bool> {
        Err(Error::unsupported("no keychain on this platform"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn target_matches_keytar() {
        assert_eq!(keytar_target("ssh@example.com:22", "root"), "ssh@example.com:22/root");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_attributes_match_keytar_schema() {
        let attrs = imp::attributes("svc", "acct", true);
        assert_eq!(attrs.len(), 3);
        assert_eq!(attrs["service"], "svc");
        assert_eq!(attrs["account"], "acct");
        assert_eq!(attrs["xdg:schema"], LINUX_SCHEMA);
    }

    /// Runs against a real Secret Service when `TABBY_TEST_KEYCHAIN=1` (see
    /// `scripts/test-keychain-compat.sh`, which also checks entries written by keytar).
    #[test]
    fn round_trip_against_real_keychain() {
        if std::env::var("TABBY_TEST_KEYCHAIN").as_deref() != Ok("1") {
            return;
        }
        let service = format!("tabby-test-{}", std::process::id());
        assert_eq!(get_password(&service, "user").unwrap(), None);
        set_password(&service, "user", "pässwörd").unwrap();
        assert_eq!(get_password(&service, "user").unwrap().as_deref(), Some("pässwörd"));
        set_password(&service, "user", "second").unwrap();
        assert_eq!(get_password(&service, "user").unwrap().as_deref(), Some("second"));
        assert!(delete_password(&service, "user").unwrap());
        assert!(!delete_password(&service, "user").unwrap());
        assert_eq!(get_password(&service, "user").unwrap(), None);
    }

    /// Interop with keytar, driven by `scripts/test-keychain-compat.sh`: reads the entry keytar
    /// wrote (`<service>/from-keytar`) and writes `<service>/from-rust` for keytar to read.
    #[test]
    fn interop_with_keytar() {
        let Ok(service) = std::env::var("TABBY_TEST_KEYCHAIN_SERVICE") else {
            return;
        };
        assert_eq!(
            get_password(&service, "from-keytar").unwrap().as_deref(),
            Some("written by keytar ✓")
        );
        set_password(&service, "from-rust", "written by rust ✓").unwrap();
    }
}
