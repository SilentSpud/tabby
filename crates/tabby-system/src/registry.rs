//! Windows registry access (replaces `windows-native-registry`). The read side is a trait so
//! the shell providers can be tested on any OS; on other platforms everything is empty and the
//! `registry_*` commands return `unsupported`.

use serde::{Deserialize, Serialize};

/// A registry root key; also accepts the `HKLM` style names.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Hive {
    #[serde(alias = "HKCR")]
    ClassesRoot,
    #[serde(alias = "HKCU")]
    CurrentUser,
    #[serde(alias = "HKLM")]
    LocalMachine,
    #[serde(alias = "HKU")]
    Users,
    #[serde(alias = "HKCC")]
    CurrentConfig,
}

/// A registry value. Serialized as `{ type, value }` (`type`: `sz`, `dword`, `qword`,
/// `multiSz`, `binary`), similar to `windows-native-registry`'s `{ type, value }`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", content = "value", rename_all = "camelCase")]
pub enum RegValue {
    /// `REG_SZ` and `REG_EXPAND_SZ` (not expanded).
    #[serde(rename = "sz")]
    Str(String),
    Dword(u32),
    Qword(u64),
    MultiSz(Vec<String>),
    Binary(Vec<u8>),
}

/// Read access to the registry, faked in tests.
pub trait RegistryReader {
    /// A value; `name` "" is the key's default value.
    fn value(&self, hive: Hive, path: &str, name: &str) -> Option<RegValue>;
    /// Names of the subkeys.
    fn subkeys(&self, hive: Hive, path: &str) -> Vec<String>;
    /// All values of a key, `None` if the key doesn't exist.
    fn values(&self, hive: Hive, path: &str) -> Option<Vec<(String, RegValue)>>;
}

/// A registry with nothing in it (non-Windows platforms).
pub struct NoRegistry;

impl RegistryReader for NoRegistry {
    fn value(&self, _: Hive, _: &str, _: &str) -> Option<RegValue> {
        None
    }
    fn subkeys(&self, _: Hive, _: &str) -> Vec<String> {
        Vec::new()
    }
    fn values(&self, _: Hive, _: &str) -> Option<Vec<(String, RegValue)>> {
        None
    }
}

/// The registry of this machine.
pub fn system_registry() -> Box<dyn RegistryReader> {
    #[cfg(windows)]
    {
        Box::new(win::WinRegistry)
    }
    #[cfg(not(windows))]
    {
        Box::new(NoRegistry)
    }
}

/// The real registry.
#[cfg(windows)]
pub mod win {
    use super::*;
    use std::io;
    use winreg::enums::*;
    use winreg::types::FromRegValue;
    use winreg::RegKey;

    /// [`RegistryReader`] over the OS.
    pub struct WinRegistry;

    /// The predefined key of a hive.
    pub fn root(hive: Hive) -> RegKey {
        RegKey::predef(match hive {
            Hive::ClassesRoot => HKEY_CLASSES_ROOT,
            Hive::CurrentUser => HKEY_CURRENT_USER,
            Hive::LocalMachine => HKEY_LOCAL_MACHINE,
            Hive::Users => HKEY_USERS,
            Hive::CurrentConfig => HKEY_CURRENT_CONFIG,
        })
    }

    fn convert(v: &winreg::RegValue) -> RegValue {
        match v.vtype {
            REG_SZ | REG_EXPAND_SZ => String::from_reg_value(v)
                .map(RegValue::Str)
                .unwrap_or_else(|_| RegValue::Binary(v.bytes.to_vec())),
            REG_DWORD => u32::from_reg_value(v)
                .map(RegValue::Dword)
                .unwrap_or_else(|_| RegValue::Binary(v.bytes.to_vec())),
            REG_QWORD => u64::from_reg_value(v)
                .map(RegValue::Qword)
                .unwrap_or_else(|_| RegValue::Binary(v.bytes.to_vec())),
            REG_MULTI_SZ => Vec::<String>::from_reg_value(v)
                .map(RegValue::MultiSz)
                .unwrap_or_else(|_| RegValue::Binary(v.bytes.to_vec())),
            _ => RegValue::Binary(v.bytes.to_vec()),
        }
    }

    fn open(hive: Hive, path: &str) -> io::Result<RegKey> {
        if path.is_empty() {
            Ok(root(hive))
        } else {
            root(hive).open_subkey(path)
        }
    }

    impl RegistryReader for WinRegistry {
        fn value(&self, hive: Hive, path: &str, name: &str) -> Option<RegValue> {
            let key = open(hive, path).ok()?;
            key.get_raw_value(name).ok().map(|v| convert(&v))
        }

        fn subkeys(&self, hive: Hive, path: &str) -> Vec<String> {
            open(hive, path)
                .map(|k| k.enum_keys().flatten().collect())
                .unwrap_or_default()
        }

        fn values(&self, hive: Hive, path: &str) -> Option<Vec<(String, RegValue)>> {
            let key = open(hive, path).ok()?;
            Some(
                key.enum_values()
                    .flatten()
                    .map(|(name, v)| (name, convert(&v)))
                    .collect(),
            )
        }
    }

    /// Creates the key and any missing parents.
    pub fn create_key(hive: Hive, path: &str) -> io::Result<()> {
        root(hive).create_subkey(path).map(|_| ())
    }

    /// Deletes a key and its subkeys; a missing key is not an error.
    pub fn delete_key(hive: Hive, path: &str) -> io::Result<()> {
        match root(hive).delete_subkey_all(path) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            r => r,
        }
    }

    /// Writes a value, creating the key if needed.
    pub fn set_value(hive: Hive, path: &str, name: &str, value: &RegValue) -> io::Result<()> {
        let (key, _) = root(hive).create_subkey(path)?;
        match value {
            RegValue::Str(s) => key.set_value(name, s),
            RegValue::Dword(d) => key.set_value(name, d),
            RegValue::Qword(q) => key.set_value(name, q),
            RegValue::MultiSz(v) => key.set_value(name, v),
            RegValue::Binary(b) => key.set_raw_value(
                name,
                &winreg::RegValue {
                    bytes: std::borrow::Cow::Owned(b.clone()),
                    vtype: REG_BINARY,
                },
            ),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn value_json_shape() {
        assert_eq!(
            serde_json::to_value(RegValue::Str("x".into())).unwrap(),
            serde_json::json!({"type": "sz", "value": "x"})
        );
        assert_eq!(
            serde_json::to_value(RegValue::Dword(8)).unwrap(),
            serde_json::json!({"type": "dword", "value": 8})
        );
        let hive: Hive = serde_json::from_value(serde_json::json!("HKCU")).unwrap();
        assert_eq!(hive, Hive::CurrentUser);
    }

    #[test]
    fn no_registry_is_empty() {
        assert!(NoRegistry.value(Hive::CurrentUser, "x", "y").is_none());
        assert!(NoRegistry.subkeys(Hive::CurrentUser, "x").is_empty());
    }
}
