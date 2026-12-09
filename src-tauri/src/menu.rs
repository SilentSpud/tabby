//! macOS application menu (`setupMenu` in `app/lib/app.ts`). Other platforms have none, as in
//! Electron (`window.setMenu(null)`). Labels come from [`crate::i18n`]; `rebuild` swaps the
//! menu after a language change.

/// Build the menu and handle its events. Call once, from `setup`.
#[cfg(target_os = "macos")]
pub fn setup<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    use crate::state::AppState;
    use tauri::{Emitter, Manager};

    rebuild(app);
    app.on_menu_event(|app, event| match event.id().as_ref() {
        "preferences" => {
            let state = app.state::<AppState>();
            let first = state.windows().first().cloned();
            match first {
                Some(label) => {
                    let _ = app.emit_to(label.as_str(), "host:preferences-menu", ());
                }
                None => {
                    // The new window opens the settings once it booted (`app_ready`).
                    if let Ok(w) = crate::windows::new_window(app, false, None) {
                        state.inner.lock().pending_preferences.insert(w.label().to_string());
                    }
                }
            }
        }
        "quit" => {
            app.state::<AppState>().inner.lock().quit_requested = true;
            app.exit(0);
        }
        "website" => {
            let _ = tabby_system::process::open_path("https://github.com/SilentSpud/tabby");
        }
        id => {
            crate::platform::handle_dock_menu_event(app, id);
        }
    });
}

/// Build the menu in the current language and make it the application menu (main thread).
#[cfg(target_os = "macos")]
pub fn rebuild<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    use rust_i18n::t;
    use tauri::menu::{AboutMetadata, MenuBuilder, MenuItem, PredefinedMenuItem, SubmenuBuilder};

    let build = || -> tauri::Result<()> {
        let prefs = MenuItem::with_id(app, "preferences", t!("Preferences"), true, Some("Cmd+,"))?;
        let quit = MenuItem::with_id(app, "quit", t!("Quit"), true, Some("Cmd+Q"))?;
        let website = MenuItem::with_id(app, "website", t!("Website"), true, None::<&str>)?;
        let app_menu = SubmenuBuilder::new(app, "Application")
            .item(&PredefinedMenuItem::about(
                app,
                Some(&*t!("About Tabby")),
                Some(AboutMetadata::default()),
            )?)
            .separator()
            .item(&prefs)
            .separator()
            .item(&PredefinedMenuItem::services(app, Some(&*t!("Services")))?)
            .separator()
            .item(&PredefinedMenuItem::hide(app, Some(&*t!("Hide")))?)
            .item(&PredefinedMenuItem::hide_others(
                app,
                Some(&*t!("Hide Others")),
            )?)
            .item(&PredefinedMenuItem::show_all(app, Some(&*t!("Show All")))?)
            .separator()
            .item(&quit)
            .build()?;
        let edit = SubmenuBuilder::new(app, t!("Edit"))
            .undo_with_text(t!("Undo"))
            .redo_with_text(t!("Redo"))
            .separator()
            .cut_with_text(t!("Cut"))
            .copy_with_text(t!("Copy"))
            .paste_with_text(t!("Paste"))
            .select_all_with_text(t!("Select All"))
            .build()?;
        let view = SubmenuBuilder::new(app, t!("View"))
            .fullscreen_with_text(t!("Toggle Full Screen"))
            .build()?;
        let window = SubmenuBuilder::new(app, t!("Window"))
            .minimize_with_text(t!("Minimize"))
            .maximize_with_text(t!("Zoom"))
            .separator()
            .close_window_with_text(t!("Close Window"))
            .build()?;
        let help = SubmenuBuilder::new(app, t!("Help"))
            .item(&website)
            .build()?;
        let menu = MenuBuilder::new(app)
            .items(&[&app_menu, &edit, &view, &window, &help])
            .build()?;
        app.set_menu(menu)?;
        Ok(())
    };
    if let Err(e) = build() {
        log::error!("could not build the application menu: {e}");
    }
}
