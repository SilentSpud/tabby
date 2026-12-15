//! Tabby's Tauri application shell: the port of `app/lib/*.ts` (Electron main process).
//!
//! Commands from every backend crate are combined with [`tabby_stream::CommandRouter`]; see
//! [`router`] for the one-line registration points of crates owned by other workstreams.

pub mod cli;
pub mod cli_command;
pub mod commands;
pub mod docking;
pub mod errors;
pub mod hotkey;
pub mod i18n;
pub mod menu;
pub mod platform;
pub mod state;
pub mod tab_transfer;
pub mod tray;
pub mod url_handler;
pub mod vibrancy;
pub mod windows;

// Native UI text from `locales/<lang>.yml`; see `i18n`.
rust_i18n::i18n!("locales", fallback = "en-US");

use rust_i18n::t;
use state::AppState;
use tabby_stream::{CommandRouter, StreamRegistry};
use tabby_system::{AppPaths, ConfigState};
use tauri::{Manager, RunEvent, Runtime};

/// Every IPC command of the app.
pub fn router<R: Runtime>() -> CommandRouter<R> {
    CommandRouter::new()
        .with(tabby_stream::command_set())
        .with(tabby_pty::command_set())
        .with(tabby_system::command_set())
        .with(tabby_ssh::command_set())
        .with(tabby_net::command_set())
        .with(tabby_ws::command_set())
        .with(tabby_serial::command_set())
        .with(tabby_plugins::command_set())
        .with(tabby_dragout::command_set())
        .with(app_command_set())
        .with(tab_transfer_command_set())
    // Every backend crate registers unprefixed app commands here; none is a Tauri plugin.
    // Their state is managed in `run()` on the one `StreamRegistry`.
}

/// Commands defined in this crate ([`commands`]).
pub fn app_command_set<R: Runtime>() -> tabby_stream::CommandSet<R> {
    tabby_stream::command_set!(commands;
        app_ready, app_new_window, app_register_global_hotkey, app_quit, app_relaunch,
        app_set_dock_menu, app_set_jump_list,
        window_set_opacity, window_set_traffic_light_position, window_set_vibrancy, window_set_disable_vibrancy_while_dragging,
        window_set_dark_mode, window_set_progress, window_flash, window_bring_to_front, window_hide_to_tray,
        docking_dock, docking_get_screens, docking_reposition,
        cli_command_status, cli_command_install, cli_command_uninstall)
}

/// Moving tabs between windows ([`tab_transfer`]).
pub fn tab_transfer_command_set<R: Runtime>() -> tabby_stream::CommandSet<R> {
    tabby_stream::command_set!(tab_transfer;
        tab_transfer_windows, tab_transfer_window_at, tab_transfer_send, tab_transfer_take,
        tab_transfer_cancel, tab_transfer_done)
}

fn fatal(title: &str, message: &str) -> ! {
    // Electron showed a message box here; there is no event loop yet, so print and log only.
    eprintln!("{title}: {message}");
    log::error!("{title}: {message}");
    std::process::exit(1)
}

/// Entry point.
pub fn run() {
    // Must match `identifier` in tauri.conf.json, which the NSIS installer writes into Tabby's
    // shortcuts. Dev builds keep the default so they don't join the installed app's taskbar pin.
    #[cfg(windows)]
    if !cfg!(debug_assertions) {
        if let Err(e) = platform::windows::set_app_user_model_id("com.silentspud.tabby") {
            eprintln!("could not set the AppUserModelID: {e}");
        }
    }

    // The system language until the config is read (`--help`, a broken config).
    i18n::apply(None);

    let paths = AppPaths::resolve();
    let _ = paths.ensure_dirs();
    let _sentry = errors::install(paths.error_log_path());

    // `process.env.TABBY_CONFIG_DIRECTORY ??= userData`, `TABBY_PLUGINS ??= ''`.
    // SAFETY: single-threaded at this point (before Tauri starts any thread).
    unsafe {
        if std::env::var_os(tabby_system::paths::CONFIG_DIR_ENV).is_none() {
            std::env::set_var(tabby_system::paths::CONFIG_DIR_ENV, &paths.config_dir);
        }
        if std::env::var_os("TABBY_PLUGINS").is_none() {
            std::env::set_var("TABBY_PLUGINS", "");
        }
    }

    let args: Vec<String> = std::env::args().collect();
    let cwd = std::env::current_dir()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();
    let version = env!("CARGO_PKG_VERSION");
    let parsed = cli::parse_args_or_url(&args, &cwd, version);
    #[cfg(windows)]
    if matches!(parsed, cli::Parsed::Help(_) | cli::Parsed::Version) {
        platform::windows::attach_parent_console();
    }
    let startup_argv = match parsed {
        cli::Parsed::Help(text) => {
            println!("{text}");
            return;
        }
        cli::Parsed::Version => {
            println!("{version}");
            return;
        }
        // Nothing running to toggle: just start.
        cli::Parsed::Argv(v) if cli::command(&v) == Some(cli::TOGGLE_WINDOW) => cli::empty_argv(),
        cli::Parsed::Argv(v) => v,
    };
    let start_hidden = cli::flag(&startup_argv, "hidden");
    let debug = cli::flag(&startup_argv, "debug") || cli::flag(&startup_argv, "d");

    let config = match ConfigState::load(paths.clone()) {
        Ok(c) => c,
        Err(e) => fatal(&t!("Could not read config"), &e.message),
    };
    i18n::apply_config(&config.snapshot());

    #[cfg(target_os = "linux")]
    if config.get_bool("hacks.disableGPU").unwrap_or(false) {
        // SAFETY: still single-threaded.
        unsafe { std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1") };
    }

    let log_dir = paths.user_data_dir.join("logs");
    let state = AppState::default();
    state.inner.lock().debug = debug;

    let handler = router().into_handler();
    let streams = StreamRegistry::new();

    let mut builder = tauri::Builder::default()
        // Must be first so a second instance exits before doing anything else.
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            windows::handle_second_instance(app, argv, cwd);
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| hotkey::on_shortcut(app, event.state()))
                .build(),
        )
        .plugin(tauri_plugin_caption_buttons::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        & !tauri_plugin_window_state::StateFlags::VISIBLE,
                )
                .build(),
        )
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(if debug { log::LevelFilter::Debug } else { log::LevelFilter::Info })
                .targets([
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Folder {
                        path: log_dir,
                        file_name: Some("tabby".into()),
                    }),
                ])
                .build(),
        )
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_notification::init())
        .manage(streams.clone())
        .manage(tabby_ssh::SshManager::with_registry(streams.clone()))
        .manage(tabby_net::Net::new(streams.clone()))
        .manage(tabby_serial::SerialPorts::new(streams))
        .manage(config)
        .manage(state)
        .manage(tab_transfer::TabTransfers::default())
        .manage(tray::TrayState::<tauri::Wry>(Default::default()))
        .on_window_event(windows::on_window_event)
        .invoke_handler(handler);
    builder = tabby_plugins::setup(builder, paths.user_plugins_dir.clone());

    builder = builder.setup(move |app| {
        let handle = app.handle().clone();

        #[cfg(target_os = "macos")]
        menu::setup(&handle);

        {
            use tauri_plugin_deep_link::DeepLinkExt;
            #[cfg(any(windows, target_os = "linux"))]
            if !cfg!(debug_assertions) {
                if let Err(e) = app.deep_link().register_all() {
                    log::warn!("could not register the tabby:// scheme: {e}");
                }
            }
            // On Linux and Windows the URL arrives as an argument, through the startup argv or
            // the single-instance callback; only macOS delivers it as an `open-url` event.
            #[cfg(target_os = "macos")]
            let h = handle.clone();
            #[cfg(target_os = "macos")]
            app.deep_link().on_open_url(move |event| {
                let urls: Vec<String> = event.urls().iter().map(|u| u.to_string()).collect();
                let cwd = std::env::current_dir()
                    .map(|p| p.to_string_lossy().into_owned())
                    .unwrap_or_default();
                windows::handle_second_instance(&h, urls, cwd);
            });
        }

        // Re-apply docking and the language when the config changes (`host:config-change` in
        // Electron).
        let h = handle.clone();
        app.state::<ConfigState>().on_change(move |config| {
            let language_changed = i18n::apply_config(config);
            let h2 = h.clone();
            let _ = h.run_on_main_thread(move || {
                if language_changed {
                    #[cfg(target_os = "macos")]
                    menu::rebuild(&h2);
                    tray::rebuild_menu(&h2);
                }
                tray::on_visibility_changed(&h2);
                if let Some(main) = h2.state::<AppState>().main() {
                    if let Some(w) = h2.get_webview_window(&main) {
                        docking::apply_docked_styles(&h2, &w);
                    }
                }
            });
        });

        let event = state::CliEvent {
            argv: startup_argv.clone(),
            cwd: cwd.clone(),
            second_instance: false,
        };
        windows::new_window(&handle, start_hidden, Some(event))?;
        Ok(())
    });

    let app = match builder.build(tauri::generate_context!()) {
        Ok(app) => app,
        Err(e) => fatal(&t!("Tabby failed to start"), &e.to_string()),
    };

    app.run(|app, event| match event {
        RunEvent::ExitRequested { code, api, .. } => {
            // macOS keeps running without windows until the user quits (`window-all-closed`).
            let quit = app.state::<AppState>().inner.lock().quit_requested;
            if cfg!(target_os = "macos") && code.is_none() && !quit {
                api.prevent_exit();
            }
        }
        RunEvent::Exit => {
            app.state::<StreamRegistry>().close_all();
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => {
            if app.state::<AppState>().windows().is_empty() {
                let _ = windows::new_window(app, false, None);
            } else {
                windows::focus_all(app);
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    /// Prints every registered command, one `COMMAND <name>` line each, for
    /// `scripts/check-commands.mjs`: `cargo test -p tabby-app --lib -- --ignored --exact
    /// tests::print_registered_commands --nocapture`.
    #[test]
    #[ignore]
    fn print_registered_commands() {
        for name in super::router::<tauri::test::MockRuntime>().names() {
            println!("COMMAND {name}");
        }
    }

    #[test]
    fn router_has_every_contract_command_once() {
        // `CommandRouter::with` panics on duplicate names.
        let router = super::router::<tauri::test::MockRuntime>();
        for name in [
            "stream_write", "stream_ack", "stream_end", "stream_resize", "stream_close",
            "stream_kill", "stream_exists", "stream_attach", "stream_hold",
            "tcp_connect", "tcp_listen", "tcp_unlisten", "tcp_accept", "tcp_reject",
            "serial_list", "serial_open", "serial_update",
            "plugins_list_installed", "plugins_search", "plugin_install", "plugin_uninstall",
            "drag_out_start",
            "ssh_connect", "ssh_client_hold", "ssh_client_attach", "ssh_channel_activate", "ssh_agent_connect", "sftp_start",
            "pty_spawn", "pty_get_cwd", "pty_has_children", "pty_get_pid",
            "config_path", "config_read", "config_read_electron", "config_write", "config_dir",
            "keychain_get", "keychain_set", "keychain_delete",
            "vault_biometric_status", "vault_biometric_enroll", "vault_biometric_unlock", "vault_biometric_disable",
            "vault_session_decrypt", "vault_session_encrypt", "vault_session_end",
            "os_info", "fonts_list", "shells_detect", "env_vars", "app_info",
            "fs_stat", "fs_read_dir", "fs_read_file", "fs_write_file", "fs_mkdir", "fs_remove",
            "fs_exists", "temp_dir", "process_spawn_detached", "open_path", "uac_spawn",
            "app_ready", "app_new_window", "app_relaunch", "app_set_dock_menu", "app_set_jump_list",
            "window_set_opacity", "window_set_traffic_light_position", "window_set_vibrancy", "window_set_progress",
            "window_flash", "docking_dock", "docking_get_screens",
            "tab_transfer_windows", "tab_transfer_window_at", "tab_transfer_send", "tab_transfer_take",
            "tab_transfer_cancel", "tab_transfer_done",
        ] {
            assert!(router.contains(name), "{name} is not registered");
        }
    }
}
