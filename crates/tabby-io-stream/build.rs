const COMMANDS: &[&str] = &[
    "stream_write",
    "stream_ack",
    "stream_end",
    "stream_close",
    "stream_kill",
    "stream_resize",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).build();
}
