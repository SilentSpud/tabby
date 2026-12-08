const COMMANDS: &[&str] = &["serial_list", "serial_open"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).build();
}
