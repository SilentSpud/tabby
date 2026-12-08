const COMMANDS: &[&str] = &["tcp_connect", "tcp_listen", "tcp_unlisten", "tcp_accept", "tcp_reject"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).build();
}
