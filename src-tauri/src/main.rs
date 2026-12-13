// Prevents an additional console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `tabby --uac-host ...`: the elevated half of a "Run as administrator" tab. It runs
    // before anything else, so it never opens a window or touches the config.
    if let Some(code) = tabby_pty::elevated::run_host_if_requested() {
        std::process::exit(code);
    }
    tabby_app_lib::run()
}
