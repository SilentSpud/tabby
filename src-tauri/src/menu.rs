//! macOS application menu (`setupMenu` in `app/lib/app.ts`). Other platforms have none, as in
//! Electron (`window.setMenu(null)`).

#[cfg(target_os = "macos")]
pub fn setup<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    use crate::state::AppState;
    use tauri::menu::{AboutMetadata, MenuBuilder, MenuItem, PredefinedMenuItem, SubmenuBuilder};
    use tauri::{Emitter, Manager};

    let build = || -> tauri::Result<()> {
        let prefs = MenuItem::with_id(app, "preferences", "Preferences", true, Some("Cmd+,"))?;
        let quit = MenuItem::with_id(app, "quit", "Quit", true, Some("Cmd+Q"))?;
        let website = MenuItem::with_id(app, "website", "Website", true, None::<&str>)?;
        let app_menu = SubmenuBuilder::new(app, "Application")
            .item(&PredefinedMenuItem::about(app, Some("About Tabby"), Some(AboutMetadata::default()))?)
            .separator()
            .item(&prefs)
            .separator()
            .item(&PredefinedMenuItem::services(app, None)?)
            .separator()
            .item(&PredefinedMenuItem::hide(app, None)?)
            .item(&PredefinedMenuItem::hide_others(app, None)?)
            .item(&PredefinedMenuItem::show_all(app, None)?)
            .separator()
            .item(&quit)
            .build()?;
        let edit = SubmenuBuilder::new(app, "Edit")
            .undo()
            .redo()
            .separator()
            .cut()
            .copy()
            .paste()
            .select_all()
            .build()?;
        let view = SubmenuBuilder::new(app, "View").fullscreen().build()?;
        let window = SubmenuBuilder::new(app, "Window")
            .minimize()
            .maximize()
            .separator()
            .close_window()
            .build()?;
        let help = SubmenuBuilder::new(app, "Help").item(&website).build()?;
        let menu = MenuBuilder::new(app)
            .items(&[&app_menu, &edit, &view, &window, &help])
            .build()?;
        app.set_menu(menu)?;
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
                let _ = tabby_system::process::open_path("https://eugeny.github.io/tabby");
            }
            id => {
                crate::platform::handle_dock_menu_event(app, id);
            }
        });
        Ok(())
    };
    if let Err(e) = build() {
        log::error!("could not build the application menu: {e}");
    }
}
