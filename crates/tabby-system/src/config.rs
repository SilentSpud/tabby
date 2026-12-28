//! Config file IO (port of `app/lib/config.ts`): `config.yaml` in the config directory, the
//! one-time copy from the legacy Terminus location, atomic writes plus a `.backup` copy, and a
//! parsed snapshot the backend itself reads (appearance, hotkey and docking settings).

use crate::paths::AppPaths;
use parking_lot::{Mutex, RwLock};
use serde_json::Value;
use std::io::Write;
use std::path::Path;
use std::sync::Arc;
use tabby_stream::{Error, Result};

/// Write `content` to `path` atomically: write a temporary file in the same directory, flush it
/// to disk and rename it over the target, so a crash never leaves a truncated config.
pub fn write_atomic(path: &Path, content: &[u8]) -> std::io::Result<()> {
    let dir = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    std::fs::create_dir_all(dir)?;
    let mut tmp = tempfile::Builder::new()
        .prefix(".tabby-")
        .suffix(".tmp")
        .tempfile_in(dir)?;
    tmp.write_all(content)?;
    tmp.as_file().sync_all()?;
    #[cfg(unix)]
    if let Ok(meta) = std::fs::metadata(path) {
        // Keep the permissions of the file being replaced (a user may have made it 0600).
        let _ = std::fs::set_permissions(tmp.path(), meta.permissions());
    }
    tmp.persist(path).map_err(|e| e.error)?;
    Ok(())
}

/// Copy the legacy Terminus config over if it is newer (or there is no config yet).
pub fn migrate_legacy(paths: &AppPaths) -> std::io::Result<bool> {
    let legacy = paths.legacy_config_path();
    let Ok(legacy_meta) = std::fs::metadata(&legacy) else {
        return Ok(false);
    };
    let newer = match std::fs::metadata(&paths.config_path) {
        Err(_) => true,
        Ok(meta) => match (meta.modified(), legacy_meta.modified()) {
            (Ok(current), Ok(old)) => current < old,
            _ => false,
        },
    };
    if newer {
        std::fs::create_dir_all(&paths.config_dir)?;
        std::fs::copy(&legacy, &paths.config_path)?;
    }
    Ok(newer)
}

/// Parse YAML config text into JSON. Empty text is an empty object.
pub fn parse(content: &str) -> Result<Value> {
    if content.trim().is_empty() {
        return Ok(Value::Object(Default::default()));
    }
    let value: Value = serde_yaml_ng::from_str(content)
        .map_err(|e| Error::new("invalidConfig", e.to_string()))?;
    Ok(match value {
        Value::Null => Value::Object(Default::default()),
        v => v,
    })
}

type Listener = Arc<dyn Fn(&Value) + Send + Sync>;

/// The config file plus a parsed snapshot. Managed as Tauri state by the app.
pub struct ConfigState {
    paths: AppPaths,
    value: RwLock<Value>,
    write_lock: Mutex<()>,
    listeners: RwLock<Vec<Listener>>,
}

impl ConfigState {
    /// Load the config (running the legacy migration first). A missing file is an empty config;
    /// an unparsable one is an error, as in Electron, where it stops the app with a dialog.
    pub fn load(paths: AppPaths) -> Result<Self> {
        if let Err(e) = migrate_legacy(&paths) {
            log::warn!("could not migrate the legacy config: {e}");
        }
        let state = Self::empty(paths);
        let text = state.read_raw()?;
        *state.value.write() = parse(&text)?;
        Ok(state)
    }

    /// A state that doesn't read the file (tests, or after a load error).
    pub fn empty(paths: AppPaths) -> Self {
        Self {
            paths,
            value: RwLock::new(Value::Object(Default::default())),
            write_lock: Mutex::new(()),
            listeners: RwLock::new(Vec::new()),
        }
    }

    /// Where this config and its sibling folders live.
    pub fn paths(&self) -> &AppPaths {
        &self.paths
    }

    /// Upstream Tabby's (Electron) config text, for the import dialog; `None` if there is none.
    pub fn read_electron(&self) -> Result<Option<String>> {
        let Some(path) = &self.paths.electron_config_path else {
            return Ok(None);
        };
        match std::fs::read_to_string(path) {
            Ok(s) => Ok(Some(s)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(Error::from(e).context(path.display())),
        }
    }

    /// The raw config text, or an empty string if there is no config file.
    pub fn read_raw(&self) -> Result<String> {
        match std::fs::read_to_string(&self.paths.config_path) {
            Ok(s) => Ok(s),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
            Err(e) => Err(Error::from(e).context(self.paths.config_path.display())),
        }
    }

    /// Save new config text: atomically to `config.yaml`, then to `config.yaml.backup`, update
    /// the snapshot and notify listeners. Invalid YAML is still written (the frontend owns the
    /// format) but leaves the snapshot unchanged.
    pub fn write_raw(&self, content: &str) -> Result<()> {
        let _guard = self.write_lock.lock();
        let path = &self.paths.config_path;
        write_atomic(path, content.as_bytes()).map_err(|e| Error::from(e).context(path.display()))?;
        let mut backup = path.as_os_str().to_owned();
        backup.push(".backup");
        write_atomic(Path::new(&backup), content.as_bytes())
            .map_err(|e| Error::from(e).context(Path::new(&backup).display()))?;
        match parse(content) {
            Ok(v) => {
                *self.value.write() = v.clone();
                let listeners = self.listeners.read().clone();
                for l in listeners {
                    l(&v);
                }
            }
            Err(e) => log::warn!("saved config is not valid YAML: {e}"),
        }
        Ok(())
    }

    /// The parsed config.
    pub fn snapshot(&self) -> Value {
        self.value.read().clone()
    }

    /// A value by dotted path, e.g. `get("appearance.dock")`.
    pub fn get(&self, path: &str) -> Option<Value> {
        let v = self.value.read();
        let mut cur = &*v;
        for part in path.split('.') {
            cur = cur.get(part)?;
        }
        (!cur.is_null()).then(|| cur.clone())
    }

    /// The string at a dotted path; `None` if unset or not a string.
    pub fn get_str(&self, path: &str) -> Option<String> {
        self.get(path).and_then(|v| v.as_str().map(str::to_string))
    }

    /// The boolean at a dotted path; `None` if unset or not a boolean.
    pub fn get_bool(&self, path: &str) -> Option<bool> {
        self.get(path).and_then(|v| v.as_bool())
    }

    /// The number at a dotted path; `None` if unset or not a number.
    pub fn get_f64(&self, path: &str) -> Option<f64> {
        self.get(path).and_then(|v| v.as_f64())
    }

    /// Call `f` with the new parsed config after every successful write.
    pub fn on_change(&self, f: impl Fn(&Value) + Send + Sync + 'static) {
        self.listeners.write().push(Arc::new(f));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::PathInputs;

    fn paths(dir: &Path) -> AppPaths {
        AppPaths::resolve_with(&PathInputs {
            exe_dir: None,
            app_data_dir: None,
            config_dir_env: Some(dir.join("tabby")),
        })
    }

    #[test]
    fn missing_config_is_empty() {
        let tmp = tempfile::tempdir().unwrap();
        let state = ConfigState::load(paths(tmp.path())).unwrap();
        assert_eq!(state.read_raw().unwrap(), "");
        assert_eq!(state.snapshot(), serde_json::json!({}));
    }

    #[test]
    fn write_read_round_trip_with_backup() {
        let tmp = tempfile::tempdir().unwrap();
        let state = ConfigState::load(paths(tmp.path())).unwrap();
        let seen = Arc::new(Mutex::new(None));
        let seen2 = seen.clone();
        state.on_change(move |v| *seen2.lock() = Some(v.clone()));

        let text = "version: 8\nappearance:\n  dock: top\n  dockFill: 0.5\nhacks:\n  disableGPU: true\n";
        state.write_raw(text).unwrap();
        assert_eq!(state.read_raw().unwrap(), text);
        assert_eq!(
            std::fs::read_to_string(tmp.path().join("tabby/config.yaml.backup")).unwrap(),
            text
        );
        assert_eq!(state.get_str("appearance.dock").as_deref(), Some("top"));
        assert_eq!(state.get_f64("appearance.dockFill"), Some(0.5));
        assert_eq!(state.get_bool("hacks.disableGPU"), Some(true));
        assert_eq!(state.get("appearance.missing"), None);
        assert_eq!(seen.lock().as_ref().unwrap()["version"], 8);

        // Reload from disk.
        let again = ConfigState::load(paths(tmp.path())).unwrap();
        assert_eq!(again.get_str("appearance.dock").as_deref(), Some("top"));
        // No temp files left behind.
        let leftovers: Vec<_> = std::fs::read_dir(tmp.path().join("tabby"))
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty());
    }

    /// An encrypted config (what `encryptedConfigEnvelope` in tabby-core writes): the backend
    /// reads the plaintext shell settings next to the vault, so windows get the right frame
    /// before the user unlocks the vault.
    #[test]
    fn encrypted_config_exposes_plaintext_shell_settings() {
        let tmp = tempfile::tempdir().unwrap();
        let p = paths(tmp.path());
        std::fs::create_dir_all(&p.config_dir).unwrap();
        let text = "appearance:\n  frame: native\n  dock: top\nhideTray: true\nhacks:\n  globalHotkey: false\nelectronFlags:\n  - - force_high_performance_gpu\nvault:\n  version: 2\n  contents: b3BhcXVl\nencrypted: true\n";
        std::fs::write(&p.config_path, text).unwrap();
        let state = ConfigState::load(p).unwrap();
        assert_eq!(state.get_str("appearance.frame").as_deref(), Some("native"));
        assert_eq!(state.get_str("appearance.dock").as_deref(), Some("top"));
        assert_eq!(state.get_bool("hideTray"), Some(true));
        assert_eq!(state.get_bool("hacks.globalHotkey"), Some(false));
        assert_eq!(state.get("electronFlags").unwrap()[0][0], "force_high_performance_gpu");
        // An older encrypted config without the copy: every setting is at its default.
        state.write_raw("vault:\n  contents: b3BhcXVl\nencrypted: true\n").unwrap();
        assert_eq!(state.get_str("appearance.frame"), None);
        assert_eq!(state.get_bool("encrypted"), Some(true));
    }

    #[test]
    fn invalid_yaml_fails_load_but_can_be_overwritten() {
        let tmp = tempfile::tempdir().unwrap();
        let p = paths(tmp.path());
        std::fs::create_dir_all(&p.config_dir).unwrap();
        std::fs::write(&p.config_path, "a: [unclosed").unwrap();
        assert_eq!(
            ConfigState::load(p.clone()).err().unwrap().kind,
            "invalidConfig"
        );
        let state = ConfigState::empty(p);
        state.write_raw("a: 1\n").unwrap();
        assert_eq!(state.get_f64("a"), Some(1.0));
    }

    #[test]
    fn migrates_newer_terminus_config() {
        let tmp = tempfile::tempdir().unwrap();
        let p = paths(tmp.path());
        std::fs::create_dir_all(tmp.path().join("terminus")).unwrap();
        std::fs::write(tmp.path().join("terminus/config.yaml"), "legacy: true\n").unwrap();
        let state = ConfigState::load(p.clone()).unwrap();
        assert_eq!(state.get_bool("legacy"), Some(true));
        // An existing newer config is kept.
        std::thread::sleep(std::time::Duration::from_millis(20));
        state.write_raw("legacy: false\n").unwrap();
        let state = ConfigState::load(p).unwrap();
        assert_eq!(state.get_bool("legacy"), Some(false));
    }

    fn electron_paths(dir: &Path) -> AppPaths {
        AppPaths::resolve_with(&PathInputs {
            exe_dir: None,
            app_data_dir: Some(dir.to_path_buf()),
            config_dir_env: None,
        })
    }

    #[test]
    fn reads_the_electron_config_without_touching_its_own() {
        let tmp = tempfile::tempdir().unwrap();
        let state = ConfigState::load(electron_paths(tmp.path())).unwrap();
        assert_eq!(state.read_electron().unwrap(), None);
        std::fs::create_dir_all(tmp.path().join("tabby")).unwrap();
        std::fs::write(tmp.path().join("tabby/config.yaml"), "profiles: []\n").unwrap();
        assert_eq!(state.read_electron().unwrap().as_deref(), Some("profiles: []\n"));
        assert_eq!(state.read_raw().unwrap(), "");
    }

    #[cfg(unix)]
    #[test]
    fn atomic_write_keeps_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let f = tmp.path().join("x.yaml");
        std::fs::write(&f, "old").unwrap();
        std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o600)).unwrap();
        write_atomic(&f, b"new").unwrap();
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "new");
        assert_eq!(
            std::fs::metadata(&f).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
}
