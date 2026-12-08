const COMMANDS: &[&str] = &["plugins_search", "plugins_list_installed", "plugin_install", "plugin_uninstall"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).build();
}
