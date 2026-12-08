const COMMANDS: &[&str] = &["serial_list", "serial_open", "serial_update"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).build();
}
