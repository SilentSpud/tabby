fn main() {
    // rust-i18n reads the locale files at compile time
    println!("cargo:rerun-if-changed=locales");
    tauri_build::build()
}
