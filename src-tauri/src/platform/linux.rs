//! Linux: make the GTK dark preference reach native widgets (context menus, dialogs).
//!
//! Tabby asks GTK for its dark variant (`gtk-application-prefer-dark-theme`, set by tao from
//! `window.setTheme`), so native context menus follow the app's color scheme as on macOS and
//! Windows. GTK only honours that preference for an installed theme: when `gtk-theme-name`
//! names a theme that is not installed (common on servers and minimal installs, e.g. `Yaru`
//! from `/etc/gtk-3.0/settings.ini` without the `yaru-theme-gtk` package), GTK falls back to
//! light Adwaita and drops the variant. In that case we switch to the built-in Adwaita, which
//! has a dark variant. Installed themes, and `GTK_THEME`, are left alone.

use std::path::{Path, PathBuf};

/// Themes compiled into GTK 3.
const BUILTIN_THEMES: &[&str] = &["Adwaita", "HighContrast", "HighContrastInverse"];

/// Where GTK 3 looks for `<name>/gtk-3.x/gtk.css`.
pub fn theme_dirs() -> Vec<PathBuf> {
    let mut dirs = vec![];
    if let Some(data_home) = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).or_else(|| {
        std::env::var_os("HOME").map(|h| Path::new(&h).join(".local/share"))
    }) {
        dirs.push(data_home.join("themes"));
    }
    if let Some(home) = std::env::var_os("HOME") {
        dirs.push(Path::new(&home).join(".themes"));
    }
    let data_dirs = std::env::var("XDG_DATA_DIRS")
        .ok()
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "/usr/local/share:/usr/share".into());
    dirs.extend(data_dirs.split(':').filter(|d| !d.is_empty()).map(|d| Path::new(d).join("themes")));
    if let Some(prefix) = std::env::var_os("GTK_DATA_PREFIX") {
        dirs.push(Path::new(&prefix).join("share/themes"));
    }
    dirs
}

/// Whether GTK 3 can load the theme `name` (built in, or a folder with a `gtk-3.*` subfolder).
pub fn theme_installed(name: &str, dirs: &[PathBuf]) -> bool {
    if BUILTIN_THEMES.contains(&name) {
        return true;
    }
    dirs.iter().any(|dir| {
        std::fs::read_dir(dir.join(name)).is_ok_and(|entries| {
            entries
                .flatten()
                .any(|e| e.file_name().to_string_lossy().starts_with("gtk-3."))
        })
    })
}

/// Switches GTK to Adwaita when the configured theme is missing. Main thread only.
pub fn ensure_gtk_theme_installed() {
    use gtk::prelude::GtkSettingsExt;
    if std::env::var_os("GTK_THEME").is_some_and(|v| !v.is_empty()) {
        return;
    }
    let Some(settings) = gtk::Settings::default() else {
        return;
    };
    let name = settings.gtk_theme_name().map(|n| n.to_string()).unwrap_or_default();
    if name.is_empty() || theme_installed(&name, &theme_dirs()) {
        return;
    }
    log::info!("GTK theme {name:?} is not installed; using Adwaita so the dark variant applies");
    settings.set_gtk_theme_name(Some("Adwaita"));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_installed_and_builtin_themes() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("Yaru/gtk-3.20")).unwrap();
        std::fs::create_dir_all(dir.path().join("Gtk2Only/gtk-2.0")).unwrap();
        let dirs = vec![dir.path().to_path_buf(), dir.path().join("missing")];
        assert!(theme_installed("Yaru", &dirs));
        assert!(theme_installed("Adwaita", &[]));
        assert!(!theme_installed("Gtk2Only", &dirs));
        assert!(!theme_installed("Nope", &dirs));
    }
}
