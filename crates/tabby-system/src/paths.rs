//! Where Tabby keeps its data, laid out like the Electron app's but in its own folder, so it
//! never shares a config with an upstream Tabby install:
//!
//! * `userData` is `<appData>/tabby-rs`: `~/.config/tabby-rs` (or `$XDG_CONFIG_HOME/tabby-rs`) on
//!   Linux, `%APPDATA%\tabby-rs` on Windows, `~/Library/Application Support/tabby-rs` on macOS. Not
//!   Tauri's default, which would be derived from the identifier (`com.silentspud.tabby`).
//! * Portable mode (`app/lib/portable.ts`): if a `data` folder exists next to the executable,
//!   it is `userData`.
//! * The config directory is `$TABBY_CONFIG_DIRECTORY` if set, else `userData`
//!   (`app/lib/index.ts`).
//! * User plugins live in `userData/plugins` (not affected by `TABBY_CONFIG_DIRECTORY`).

use serde::Serialize;
use std::path::{Path, PathBuf};

/// The last component of `userData`.
pub const APP_DIR_NAME: &str = "tabby-rs";
/// Name of the portable-mode data folder next to the executable.
pub const PORTABLE_DIR_NAME: &str = "data";
/// Environment variable overriding the config directory.
pub const CONFIG_DIR_ENV: &str = "TABBY_CONFIG_DIRECTORY";

/// Where Tabby keeps its files.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPaths {
    /// Electron's `userData`.
    pub user_data_dir: PathBuf,
    /// Directory holding `config.yaml`.
    pub config_dir: PathBuf,
    /// `config_dir/config.yaml`.
    pub config_path: PathBuf,
    /// `userData/plugins`.
    pub user_plugins_dir: PathBuf,
    /// Running in portable mode.
    pub portable: bool,
    /// Upstream Tabby's (Electron) config, offered for import; none when portable or when
    /// `TABBY_CONFIG_DIRECTORY` points both apps at the same folder.
    #[serde(skip)]
    pub electron_config_path: Option<PathBuf>,
}

/// Inputs for [`AppPaths::resolve_with`], separated out for testing.
#[derive(Debug, Clone, Default)]
pub struct PathInputs {
    /// Directory containing the executable.
    pub exe_dir: Option<PathBuf>,
    /// The platform's application data directory (`dirs::config_dir()`).
    pub app_data_dir: Option<PathBuf>,
    /// Value of `TABBY_CONFIG_DIRECTORY`.
    pub config_dir_env: Option<PathBuf>,
}

impl PathInputs {
    /// Inputs from the running process.
    pub fn from_env() -> Self {
        Self {
            exe_dir: std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(Path::to_path_buf)),
            app_data_dir: dirs::config_dir(),
            config_dir_env: std::env::var_os(CONFIG_DIR_ENV)
                .filter(|v| !v.is_empty())
                .map(PathBuf::from),
        }
    }
}

impl AppPaths {
    /// Paths for the running process.
    pub fn resolve() -> Self {
        Self::resolve_with(&PathInputs::from_env())
    }

    /// [`AppPaths::resolve`] from explicit inputs. A portable folder next to the executable wins
    /// over the platform data folder; `TABBY_CONFIG_DIRECTORY` moves only the config.
    pub fn resolve_with(inputs: &PathInputs) -> Self {
        let portable_dir = inputs
            .exe_dir
            .as_ref()
            .map(|d| d.join(PORTABLE_DIR_NAME))
            .filter(|d| d.is_dir());
        let portable = portable_dir.is_some();
        let user_data_dir = portable_dir.unwrap_or_else(|| {
            inputs
                .app_data_dir
                .clone()
                .unwrap_or_else(std::env::temp_dir)
                .join(APP_DIR_NAME)
        });
        let config_dir = inputs
            .config_dir_env
            .clone()
            .unwrap_or_else(|| user_data_dir.clone());
        let electron_config_path = (!portable && inputs.config_dir_env.is_none())
            .then(|| inputs.app_data_dir.as_ref().map(|d| d.join("tabby").join("config.yaml")))
            .flatten();
        Self {
            config_path: config_dir.join("config.yaml"),
            electron_config_path,
            user_plugins_dir: user_data_dir.join("plugins"),
            config_dir,
            user_data_dir,
            portable,
        }
    }

    /// Create the directories that must exist (config dir, plugins dir).
    pub fn ensure_dirs(&self) -> std::io::Result<()> {
        std::fs::create_dir_all(&self.config_dir)?;
        std::fs::create_dir_all(&self.user_plugins_dir)?;
        Ok(())
    }

    /// Where the pre-rename "Terminus" app kept its config (`config_dir/../terminus`).
    pub fn legacy_config_path(&self) -> PathBuf {
        // Lexically, like Node's `path.join` (the config dir may not exist yet).
        self.config_dir
            .parent()
            .unwrap_or(&self.config_dir)
            .join("terminus")
            .join("config.yaml")
    }

    /// Log of errors in the backend (`app/lib/errors.ts`).
    pub fn error_log_path(&self) -> PathBuf {
        self.config_dir.join("main-process-errors.log")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_is_app_data_tabby_rs() {
        let tmp = tempfile::tempdir().unwrap();
        let p = AppPaths::resolve_with(&PathInputs {
            exe_dir: Some(tmp.path().join("bin")),
            app_data_dir: Some(tmp.path().join("appdata")),
            config_dir_env: None,
        });
        assert_eq!(p.user_data_dir, tmp.path().join("appdata/tabby-rs"));
        assert_eq!(p.config_path, tmp.path().join("appdata/tabby-rs/config.yaml"));
        assert_eq!(p.user_plugins_dir, tmp.path().join("appdata/tabby-rs/plugins"));
        assert!(!p.portable);
        assert_eq!(p.electron_config_path, Some(tmp.path().join("appdata/tabby/config.yaml")));
    }

    #[test]
    fn portable_data_dir_wins_over_app_data() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(tmp.path().join("bin/data")).unwrap();
        let p = AppPaths::resolve_with(&PathInputs {
            exe_dir: Some(tmp.path().join("bin")),
            app_data_dir: Some(tmp.path().join("appdata")),
            config_dir_env: None,
        });
        assert!(p.portable);
        assert_eq!(p.electron_config_path, None);
        assert_eq!(p.config_dir, tmp.path().join("bin/data"));
        assert_eq!(p.user_plugins_dir, tmp.path().join("bin/data/plugins"));
    }

    #[test]
    fn env_overrides_config_dir_only() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(tmp.path().join("bin/data")).unwrap();
        let p = AppPaths::resolve_with(&PathInputs {
            exe_dir: Some(tmp.path().join("bin")),
            app_data_dir: Some(tmp.path().join("appdata")),
            config_dir_env: Some(tmp.path().join("custom")),
        });
        assert_eq!(p.config_path, tmp.path().join("custom/config.yaml"));
        assert_eq!(p.user_plugins_dir, tmp.path().join("bin/data/plugins"));
        assert_eq!(
            p.legacy_config_path(),
            tmp.path().join("terminus").join("config.yaml")
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_app_data_is_xdg_config() {
        let inputs = PathInputs::from_env();
        let home = dirs::home_dir().unwrap();
        let xdg = std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .unwrap_or(home.join(".config"));
        assert_eq!(inputs.app_data_dir.unwrap(), xdg);
    }
}
