const COMMANDS: &[&str] = &["set_buttons"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).build();
}
