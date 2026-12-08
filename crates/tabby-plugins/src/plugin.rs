//! Tauri commands, `plugin:tabby-plugins|plugin*`, and the `tabby-plugin://` scheme.

use std::path::PathBuf;

use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager, Runtime, State};

use crate::{InstallResult, PluginError, PluginInfo, PluginStore, scheme};

#[tauri::command]
async fn plugins_search(query: Option<String>, store: State<'_, PluginStore>) -> Result<Vec<PluginInfo>, PluginError> {
    store.search(query.as_deref().unwrap_or("")).await
}

#[tauri::command]
async fn plugins_list_installed(store: State<'_, PluginStore>) -> Result<Vec<PluginInfo>, PluginError> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.list_installed())
        .await
        .map_err(|e| PluginError::Io(std::io::Error::other(e)))?
}

#[tauri::command]
async fn plugin_install(name: String, version: String, store: State<'_, PluginStore>) -> Result<InstallResult, PluginError> {
    store.install(&name, &version).await
}

#[tauri::command]
async fn plugin_uninstall(name: String, store: State<'_, PluginStore>) -> Result<(), PluginError> {
    store.uninstall(&name).await
}

/// `.plugin(tabby_plugins::init(user_plugins_dir))`, with the directory from `app_info()`
/// (`<configDir>/plugins`). Also registers the `tabby-plugin` URI scheme; the CSP must allow
/// `tabby-plugin:` (and `http://tabby-plugin.localhost` on Windows) for `script-src`.
pub fn init<R: Runtime>(plugins_dir: PathBuf) -> TauriPlugin<R> {
    let modules_dir = plugins_dir.join("node_modules");
    Builder::new("tabby-plugins")
        .invoke_handler(tauri::generate_handler![
            plugins_search,
            plugins_list_installed,
            plugin_install,
            plugin_uninstall
        ])
        .register_asynchronous_uri_scheme_protocol(scheme::SCHEME, move |_ctx, request, responder| {
            let modules_dir = modules_dir.clone();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(scheme::respond(&modules_dir, &request));
            });
        })
        .setup(move |app, _| {
            if let Err(e) = std::fs::create_dir_all(&plugins_dir) {
                log::warn!("cannot create {}: {e}", plugins_dir.display());
            }
            app.manage(PluginStore::new(plugins_dir));
            Ok(())
        })
        .build()
}
