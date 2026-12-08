//! `plugins_*` / `plugin_*` app commands (CONTRACTS 2.2) and the `tabby-plugin://` scheme.

use std::path::PathBuf;

use tauri::{Runtime, State};

use crate::{InstallResult, PluginError, PluginInfo, PluginStore, scheme};

/// This crate's commands. [`setup`] adds the state and the URI scheme they need.
pub fn command_set<R: Runtime>() -> tabby_stream::CommandSet<R> {
    tabby_stream::command_set!(crate::commands;
        plugins_search, plugins_list_installed, plugin_install, plugin_uninstall)
}

/// Manages a [`PluginStore`] for `plugins_dir` (`app_info().userPluginsDir`) and registers the
/// `tabby-plugin` URI scheme on the app builder. The CSP must allow `tabby-plugin:` (and
/// `http://tabby-plugin.localhost` on Windows) for `script-src`.
pub fn setup<R: Runtime>(builder: tauri::Builder<R>, plugins_dir: PathBuf) -> tauri::Builder<R> {
    if let Err(e) = std::fs::create_dir_all(&plugins_dir) {
        log::warn!("cannot create {}: {e}", plugins_dir.display());
    }
    let modules_dir = plugins_dir.join("node_modules");
    builder
        .manage(PluginStore::new(plugins_dir))
        .register_asynchronous_uri_scheme_protocol(scheme::SCHEME, move |_ctx, request, responder| {
            let modules_dir = modules_dir.clone();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(scheme::respond(&modules_dir, &request));
            });
        })
}

#[tauri::command]
pub async fn plugins_search(query: Option<String>, store: State<'_, PluginStore>) -> Result<Vec<PluginInfo>, PluginError> {
    store.search(query.as_deref().unwrap_or("")).await
}

#[tauri::command]
pub async fn plugins_list_installed(store: State<'_, PluginStore>) -> Result<Vec<PluginInfo>, PluginError> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.list_installed())
        .await
        .map_err(|e| PluginError::Io(std::io::Error::other(e)))?
}

#[tauri::command]
pub async fn plugin_install(name: String, version: String, store: State<'_, PluginStore>) -> Result<InstallResult, PluginError> {
    store.install(&name, &version).await
}

#[tauri::command]
pub async fn plugin_uninstall(name: String, store: State<'_, PluginStore>) -> Result<(), PluginError> {
    store.uninstall(&name).await
}
