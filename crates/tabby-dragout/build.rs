const COMMANDS: &[&str] = &["drag_out_start"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).build();
}
