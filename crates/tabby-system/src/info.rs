//! OS and app information (`os_info`, `app_info`, `env_vars`).

use serde::Serialize;
use std::collections::BTreeMap;

/// `process.platform` naming: `win32`, `darwin`, `linux`, ...
pub fn node_platform() -> &'static str {
    match std::env::consts::OS {
        "windows" => "win32",
        "macos" => "darwin",
        other => other,
    }
}

/// `process.arch` naming: `x64`, `arm64`, `ia32`, `arm`, ...
pub fn node_arch() -> &'static str {
    match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        "x86" => "ia32",
        other => other,
    }
}

/// Same fields as Node's `os` module: `os.platform()`, `os.arch()`, `os.release()`,
/// `os.version()`, `os.hostname()`, `os.homedir()`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OsInfo {
    pub platform: String,
    pub arch: String,
    /// Kernel release (`uname -r`); on Windows `10.0.<build>` like Node.
    pub release: String,
    /// Kernel version string (`uname -v`); on Windows the product name.
    pub version: String,
    pub hostname: String,
    pub homedir: String,
    /// Windows build number, if on Windows.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub windows_build: Option<u32>,
}

#[cfg(unix)]
fn uname() -> Option<(String, String, String)> {
    let mut u: libc::utsname = unsafe { std::mem::zeroed() };
    if unsafe { libc::uname(&mut u) } != 0 {
        return None;
    }
    let field = |f: &[libc::c_char]| {
        let bytes: Vec<u8> = f.iter().take_while(|c| **c != 0).map(|c| *c as u8).collect();
        String::from_utf8_lossy(&bytes).into_owned()
    };
    Some((field(&u.release), field(&u.version), field(&u.nodename)))
}

/// Windows build number from the registry (`CurrentBuildNumber`).
pub fn windows_build() -> Option<u32> {
    #[cfg(windows)]
    {
        use crate::registry::{Hive, RegValue, RegistryReader};
        match crate::registry::win::WinRegistry.value(
            Hive::LocalMachine,
            "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion",
            "CurrentBuildNumber",
        )? {
            RegValue::Str(s) => s.trim().parse().ok(),
            _ => None,
        }
    }
    #[cfg(not(windows))]
    {
        None
    }
}

/// Describes this machine. Reads the registry on Windows.
pub fn os_info() -> OsInfo {
    let homedir = dirs::home_dir()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();
    #[cfg(unix)]
    let (release, version, hostname) = uname().unwrap_or_default();
    #[cfg(not(unix))]
    let (release, version, hostname) = (
        format!("10.0.{}", windows_build().unwrap_or(0)),
        sysinfo::System::long_os_version().unwrap_or_default(),
        sysinfo::System::host_name().unwrap_or_default(),
    );
    OsInfo {
        platform: node_platform().into(),
        arch: node_arch().into(),
        release,
        version,
        hostname,
        homedir,
        windows_build: windows_build(),
    }
}

/// The process environment (lossy UTF-8).
pub fn env_vars() -> BTreeMap<String, String> {
    std::env::vars_os()
        .map(|(k, v)| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned()))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn os_info_is_filled() {
        let info = os_info();
        assert!(["linux", "darwin", "win32", "freebsd"].contains(&info.platform.as_str()));
        assert!(!info.arch.is_empty());
        assert!(!info.release.is_empty());
        assert!(!info.hostname.is_empty());
        let v = serde_json::to_value(&info).unwrap();
        for key in ["platform", "arch", "release", "version", "hostname", "homedir"] {
            assert!(v.get(key).is_some(), "{key}");
        }
    }

    #[test]
    fn env_contains_path() {
        assert!(env_vars().keys().any(|k| k.eq_ignore_ascii_case("PATH")));
    }
}
