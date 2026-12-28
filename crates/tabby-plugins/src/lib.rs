//! Plugin store, replacing `app/lib/pluginManager.ts` (`@npmcli/arborist`) and the npm search in
//! `tabby-plugin-manager`.
//!
//! * `plugins_search(query)`: npm registry search for `keywords:tabby2-plugin` ([`SEARCH_KEYWORD`]),
//!   filtered and deduplicated as the plugin manager did.
//! * `plugins_list_installed()`: packages under `<userPluginsDir>/node_modules`, the layout
//!   Arborist used, so existing installs are found.
//! * `plugin_install(name, version)`: resolve the version on the registry, download the tarball,
//!   verify its `dist.integrity` (or `dist.shasum`), extract it safely and swap it into place.
//!   There is no dependency resolution: every runtime dependency must be bundled in the tarball
//!   (`node_modules/<dep>` inside the package) or provided by the host (see [`HOST_PROVIDED`]),
//!   otherwise the install is rejected.
//! * `plugin_uninstall(name)`.
//! * The `tabby-plugin://<package>/<path>` URI scheme (see [`scheme`]).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

pub mod extract;
pub mod integrity;
mod commands;
pub mod scheme;
pub mod search;

pub use commands::{command_set, setup};

/// The npm registry used unless [`PluginStore::with_registry`] names another.
pub const DEFAULT_REGISTRY: &str = "https://registry.npmjs.org";
/// Package name prefix of a plugin.
pub const PLUGIN_PREFIX: &str = "tabby-";
/// Prefix from before the Terminus to Tabby rename, still installable.
pub const LEGACY_PLUGIN_PREFIX: &str = "terminus-";
/// The npm keyword the plugin manager searches for. This fork's plugin API (Solid,
/// `definePlugin()`) differs from upstream Tabby's, so its plugins use their own keyword rather
/// than upstream's `tabby-plugin`, whose packages would not load here.
pub const SEARCH_KEYWORD: &str = "tabby2-plugin";
/// Keywords that mark an installed package as a plugin. `tabby-plugin` stays accepted so that
/// packages already installed keep loading.
pub const PLUGIN_KEYWORDS: &[&str] =
    &[SEARCH_KEYWORD, "tabby-plugin", "tabby-builtin-plugin", "terminus-plugin", "terminus-builtin-plugin"];
/// Largest tarball accepted.
pub const MAX_TARBALL_BYTES: u64 = 256 * 1024 * 1024;

/// Kept in sync with `app/src/pluginBlacklist.ts`.
pub const PLUGIN_BLACKLIST: &[&str] = &[
    "terminus-shell-selector",
    "terminus-scrollbar",
    "terminus-clickable-links",
    "tabby-clickable-links",
    "terminus-clickable-ips",
    "terminus-elastic-quick-commands",
    "terminus-elastic-quick-cmds",
    "tabby-fig",
    "tabby-plugin-fig-integration",
    "tabby-better-sidebar",
    "tabby-better-sidebar-miller",
];

/// Modules the host shares with plugins through the import map; plugins may list them as
/// dependencies without bundling them. A trailing `*` matches a prefix.
pub const HOST_PROVIDED: &[&str] = &[
    "tabby-*",
    "terminus-*",
    "solid-js",
    "@solidjs/*",
    "rxjs",
    "@angular/*",
    "@ng-bootstrap/*",
    "ngx-toastr",
    "zone.js",
    "@tauri-apps/api",
    "tslib",
];

/// Failures of the plugin commands; reaches the frontend with [`PluginError::kind`] as its code.
#[derive(Debug, thiserror::Error)]
pub enum PluginError {
    #[error("{0}")]
    Io(#[from] std::io::Error),
    #[error("network error: {0}")]
    Network(String),
    #[error("{0}")]
    InvalidArgs(String),
    #[error("{0}")]
    NotFound(String),
    #[error("integrity check failed: {0}")]
    Integrity(String),
    #[error("invalid package: {0}")]
    InvalidPackage(String),
    #[error("{0}")]
    UnbundledDependencies(String),
}

impl PluginError {
    /// Stable error code the frontend can match on, unlike the message.
    pub fn kind(&self) -> &'static str {
        match self {
            PluginError::Io(_) => "io",
            PluginError::Network(_) => "network",
            PluginError::InvalidArgs(_) => "invalidArgument",
            PluginError::NotFound(_) => "notFound",
            PluginError::Integrity(_) => "integrity",
            PluginError::InvalidPackage(_) => "invalidPackage",
            PluginError::UnbundledDependencies(_) => "unbundledDependencies",
        }
    }
}

impl From<reqwest::Error> for PluginError {
    fn from(e: reqwest::Error) -> Self {
        PluginError::Network(e.to_string())
    }
}

tabby_stream::impl_ipc_error_serialize!(PluginError);

/// Same shape as `PluginInfo` in `plugins/tabby-core/src/api/mainProcess.ts`.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PluginInfo {
    pub name: String,
    pub package_name: String,
    pub description: String,
    pub version: String,
    pub author: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub homepage: Option<String>,
    pub is_builtin: bool,
    pub is_legacy: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_official: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub search_score: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub info: Option<serde_json::Value>,
}

/// What an install put on disk.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InstallResult {
    pub name: String,
    pub version: String,
    pub path: String,
    /// Non-fatal findings, such as host-provided modules listed as dependencies.
    pub warnings: Vec<String>,
}

/// `tabby-foo` or `terminus-foo`; no scopes, no path characters.
pub fn validate_package_name(name: &str) -> Result<(), PluginError> {
    let rest = name
        .strip_prefix(PLUGIN_PREFIX)
        .or_else(|| name.strip_prefix(LEGACY_PLUGIN_PREFIX))
        .ok_or_else(|| PluginError::InvalidArgs(format!("not a plugin package name: {name}")))?;
    if rest.is_empty()
        || name.len() > 214
        || rest.starts_with('.')
        || !rest.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return Err(PluginError::InvalidArgs(format!("invalid plugin package name: {name}")));
    }
    Ok(())
}

/// Whether `name` is in [`PLUGIN_BLACKLIST`]; such packages are left out of listings.
pub fn is_blacklisted(name: &str) -> bool {
    PLUGIN_BLACKLIST.contains(&name)
}

/// Whether the host provides `dep`, per [`HOST_PROVIDED`].
pub fn is_host_provided(dep: &str) -> bool {
    HOST_PROVIDED.iter().any(|p| match p.strip_suffix('*') {
        Some(prefix) => dep.starts_with(prefix),
        None => dep == *p,
    })
}

fn display_name(package_name: &str) -> String {
    package_name
        .strip_prefix(PLUGIN_PREFIX)
        .or_else(|| package_name.strip_prefix(LEGACY_PLUGIN_PREFIX))
        .unwrap_or(package_name)
        .to_string()
}

fn author_of(info: &serde_json::Value) -> String {
    match &info["author"] {
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Object(o) => o.get("name").and_then(|n| n.as_str()).unwrap_or_default().to_string(),
        _ => String::new(),
    }
}

fn has_plugin_keyword(info: &serde_json::Value) -> bool {
    info["keywords"]
        .as_array()
        .is_some_and(|k| k.iter().any(|k| k.as_str().is_some_and(|k| PLUGIN_KEYWORDS.contains(&k))))
}

/// The subset of a registry version manifest we use.
#[derive(Debug, Clone, Deserialize)]
pub struct VersionManifest {
    pub name: String,
    pub version: String,
    pub dist: Dist,
}

/// Where to download a version and the hashes to check it against.
#[derive(Debug, Clone, Deserialize)]
pub struct Dist {
    pub tarball: String,
    #[serde(default)]
    pub integrity: Option<String>,
    #[serde(default)]
    pub shasum: Option<String>,
}

/// Installs into, lists and serves from `<plugins_dir>/node_modules`.
#[derive(Clone)]
pub struct PluginStore {
    plugins_dir: PathBuf,
    registry: String,
    client: reqwest::Client,
}

impl PluginStore {
    /// A store on [`DEFAULT_REGISTRY`]. Touches no files yet.
    pub fn new(plugins_dir: impl Into<PathBuf>) -> Self {
        Self::with_registry(plugins_dir, DEFAULT_REGISTRY)
    }

    /// Like [`PluginStore::new`] against another registry, with a 20 s connect timeout.
    pub fn with_registry(plugins_dir: impl Into<PathBuf>, registry: impl Into<String>) -> Self {
        let client = reqwest::Client::builder()
            .user_agent(concat!("tabby-plugins/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(std::time::Duration::from_secs(20))
            .build()
            .expect("HTTP client");
        Self::with_client(plugins_dir, registry, client)
    }

    /// Uses the given HTTP client; a trailing `/` on `registry` is dropped.
    pub fn with_client(plugins_dir: impl Into<PathBuf>, registry: impl Into<String>, client: reqwest::Client) -> Self {
        Self { plugins_dir: plugins_dir.into(), registry: registry.into().trim_end_matches('/').to_string(), client }
    }

    /// The folder holding `node_modules`.
    pub fn plugins_dir(&self) -> &Path {
        &self.plugins_dir
    }

    /// Where plugin packages are installed.
    pub fn modules_dir(&self) -> PathBuf {
        self.plugins_dir.join("node_modules")
    }

    /// Registry base URL, without a trailing slash.
    pub fn registry(&self) -> &str {
        &self.registry
    }

    pub(crate) fn client(&self) -> &reqwest::Client {
        &self.client
    }

    /// Reads the installed plugins from disk, sorted by name. Blocking; a missing folder means none,
    /// and packages without a plugin keyword or with an unreadable `package.json` are skipped.
    pub fn list_installed(&self) -> Result<Vec<PluginInfo>, PluginError> {
        let dir = self.modules_dir();
        let entries = match std::fs::read_dir(&dir) {
            Ok(e) => e,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(e.into()),
        };
        let mut plugins = Vec::new();
        for entry in entries {
            let entry = entry?;
            let Some(package_name) = entry.file_name().to_str().map(str::to_string) else { continue };
            if validate_package_name(&package_name).is_err() || is_blacklisted(&package_name) {
                continue;
            }
            let path = entry.path();
            let Ok(raw) = std::fs::read_to_string(path.join("package.json")) else { continue };
            let Ok(info) = serde_json::from_str::<serde_json::Value>(&raw) else {
                log::warn!("cannot parse package.json of {package_name}");
                continue;
            };
            if !has_plugin_keyword(&info) {
                continue;
            }
            let keywords = info["keywords"].as_array().cloned().unwrap_or_default();
            let is_legacy = keywords.iter().any(|k| matches!(k.as_str(), Some("terminus-plugin" | "terminus-builtin-plugin")));
            plugins.push(PluginInfo {
                name: display_name(&package_name),
                package_name,
                description: info["description"].as_str().unwrap_or_default().to_string(),
                version: info["version"].as_str().unwrap_or_default().to_string(),
                author: author_of(&info),
                homepage: info["homepage"].as_str().map(str::to_string),
                is_builtin: false,
                is_legacy,
                path: Some(path.to_string_lossy().into_owned()),
                is_official: None,
                search_score: None,
                info: Some(info),
            });
        }
        plugins.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(plugins)
    }

    /// Deletes an installed plugin. A symlinked dev checkout loses only the link.
    pub async fn uninstall(&self, name: &str) -> Result<(), PluginError> {
        validate_package_name(name)?;
        let path = self.modules_dir().join(name);
        match tokio::fs::symlink_metadata(&path).await {
            Ok(m) if m.is_dir() => Ok(tokio::fs::remove_dir_all(&path).await?),
            // A linked dev checkout: remove the link, never what it points to.
            Ok(_) => Ok(tokio::fs::remove_file(&path).await?),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                Err(PluginError::NotFound(format!("{name} is not installed")))
            }
            Err(e) => Err(e.into()),
        }
    }

    /// Fetches the manifest of `name@version` (`version` may also be a dist-tag like `latest`).
    pub async fn resolve(&self, name: &str, version: &str) -> Result<VersionManifest, PluginError> {
        validate_package_name(name)?;
        if semver::Version::parse(version).is_err() && version != "latest" {
            return Err(PluginError::InvalidArgs(format!("invalid version: {version}")));
        }
        let url = format!("{}/{}/{}", self.registry, name, version);
        let response = self.client.get(&url).header("accept", "application/json").send().await?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Err(PluginError::NotFound(format!("{name}@{version} was not found in the registry")));
        }
        let response = response.error_for_status()?;
        let manifest: VersionManifest = response.json().await?;
        if manifest.name != name {
            return Err(PluginError::InvalidPackage(format!("registry returned {} for {name}", manifest.name)));
        }
        Ok(manifest)
    }

    async fn download(&self, url: &str) -> Result<Vec<u8>, PluginError> {
        let mut response = self.client.get(url).send().await?.error_for_status()?;
        if response.content_length().is_some_and(|l| l > MAX_TARBALL_BYTES) {
            return Err(PluginError::InvalidPackage("tarball is too large".into()));
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            bytes.extend_from_slice(&chunk);
            if bytes.len() as u64 > MAX_TARBALL_BYTES {
                return Err(PluginError::InvalidPackage("tarball is too large".into()));
            }
        }
        Ok(bytes)
    }

    /// Resolves, downloads, verifies and installs `name@version`.
    pub async fn install(&self, name: &str, version: &str) -> Result<InstallResult, PluginError> {
        validate_package_name(name)?;
        if is_blacklisted(name) {
            return Err(PluginError::InvalidArgs(format!("refusing to install disallowed package: {name}")));
        }
        let manifest = self.resolve(name, version).await?;
        let expected = integrity::Expected::from_dist(manifest.dist.integrity.as_deref(), manifest.dist.shasum.as_deref())?;
        let tarball = self.download(&manifest.dist.tarball).await?;
        let store = self.clone();
        let (name, version) = (name.to_string(), manifest.version.clone());
        tokio::task::spawn_blocking(move || store.install_tarball(&tarball, &expected, &name, &version))
            .await
            .map_err(|e| PluginError::Io(std::io::Error::other(e)))?
    }

    /// Verifies and installs a downloaded tarball. Blocking.
    pub fn install_tarball(
        &self,
        tarball: &[u8],
        expected: &integrity::Expected,
        name: &str,
        version: &str,
    ) -> Result<InstallResult, PluginError> {
        validate_package_name(name)?;
        expected.verify(tarball)?;

        let modules = self.modules_dir();
        std::fs::create_dir_all(&modules)?;
        let staging = modules.join(format!(".staging-{}-{}", name, unique()));
        let result = (|| {
            extract::extract_tgz(tarball, &staging)?;
            let warnings = check_package(&staging, name, version)?;
            let target = modules.join(name);
            let backup = modules.join(format!(".old-{}-{}", name, unique()));
            let had_previous = match std::fs::symlink_metadata(&target) {
                Ok(_) => {
                    std::fs::rename(&target, &backup)?;
                    true
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
                Err(e) => return Err(e.into()),
            };
            if let Err(e) = std::fs::rename(&staging, &target) {
                if had_previous {
                    let _ = std::fs::rename(&backup, &target);
                }
                return Err(e.into());
            }
            if had_previous {
                remove_any(&backup);
            }
            Ok(InstallResult {
                name: name.to_string(),
                version: version.to_string(),
                path: target.to_string_lossy().into_owned(),
                warnings,
            })
        })();
        if result.is_err() {
            remove_any(&staging);
        }
        result
    }
}

fn remove_any(path: &Path) {
    let _ = match std::fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => std::fs::remove_dir_all(path),
        Ok(_) => std::fs::remove_file(path),
        Err(_) => Ok(()),
    };
}

fn unique() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("{}-{}-{}", std::process::id(), nanos, COUNTER.fetch_add(1, Ordering::Relaxed))
}

/// Checks the extracted package: name, version, plugin keyword and bundled dependencies.
pub fn check_package(dir: &Path, name: &str, version: &str) -> Result<Vec<String>, PluginError> {
    let raw = std::fs::read_to_string(dir.join("package.json"))
        .map_err(|_| PluginError::InvalidPackage("package.json is missing".into()))?;
    let info: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| PluginError::InvalidPackage(format!("package.json: {e}")))?;
    if info["name"].as_str() != Some(name) {
        return Err(PluginError::InvalidPackage(format!(
            "package.json names {:?}, expected {name}",
            info["name"].as_str().unwrap_or_default()
        )));
    }
    if info["version"].as_str() != Some(version) {
        return Err(PluginError::InvalidPackage(format!(
            "package.json has version {:?}, expected {version}",
            info["version"].as_str().unwrap_or_default()
        )));
    }
    let mut warnings = Vec::new();
    if !has_plugin_keyword(&info) {
        warnings.push(format!("{name} has no {SEARCH_KEYWORD} keyword and will not be loaded"));
    }
    let mut missing = Vec::new();
    for field in ["dependencies", "optionalDependencies"] {
        let Some(deps) = info[field].as_object() else { continue };
        for dep in deps.keys() {
            let bundled = dir.join("node_modules").join(dep).join("package.json").is_file();
            if bundled {
                continue;
            }
            if is_host_provided(dep) {
                warnings.push(format!("dependency {dep} is not bundled; the host's copy will be used"));
            } else if field == "optionalDependencies" {
                warnings.push(format!("optional dependency {dep} is not bundled and will be unavailable"));
            } else {
                missing.push(dep.clone());
            }
        }
    }
    if !missing.is_empty() {
        missing.sort();
        return Err(PluginError::UnbundledDependencies(format!(
            "{name}@{version} needs dependencies that are not bundled: {}. Plugins must ship pre-bundled.",
            missing.join(", ")
        )));
    }
    Ok(warnings)
}

#[cfg(test)]
mod tests;
