#!/usr/bin/env bash
# Type-checks and lints src-tauri/src/platform/{macos,windows}.rs for their targets on any OS.
# The full app can't be cross-checked without the macOS SDK / a Windows C toolchain (ring,
# objc2-exception-helper), but these two files only use pure-Rust crates, so they are compiled
# in a throwaway crate under target/. Needs `rustup target add aarch64-apple-darwin
# x86_64-pc-windows-msvc`. Keep the dependency lists in sync with src-tauri/Cargo.toml.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CRATE="$ROOT/target/platform-check"
mkdir -p "$CRATE/src"
cp "$ROOT/Cargo.lock" "$CRATE/Cargo.lock"
cat > "$CRATE/Cargo.toml" <<'EOF'
[package]
name = "platform-check"
version = "0.0.0"
edition = "2021"

[workspace]

[target.'cfg(target_os = "macos")'.dependencies]
objc2 = "0.6"
objc2-app-kit = { version = "0.3", default-features = false, features = ["std", "NSApplication", "NSButton", "NSControl", "NSResponder", "NSView", "NSWindow"] }
objc2-foundation = { version = "0.3", default-features = false, features = ["std", "NSGeometry"] }
muda = { version = "0.22", default-features = false }

[target.'cfg(windows)'.dependencies]
windows = { version = "0.62", features = ["Win32_Foundation", "Win32_Storage_EnhancedStorage", "Win32_System_Com", "Win32_System_Com_StructuredStorage", "Win32_System_Console", "Win32_System_Variant", "Win32_UI_Shell", "Win32_UI_Shell_Common", "Win32_UI_Shell_PropertiesSystem", "Win32_UI_WindowsAndMessaging"] }
EOF
cat > "$CRATE/src/lib.rs" <<EOF
#[cfg(target_os = "macos")]
#[path = "$ROOT/src-tauri/src/platform/macos.rs"]
pub mod macos;
#[cfg(windows)]
#[path = "$ROOT/src-tauri/src/platform/windows.rs"]
pub mod windows;
EOF
cd "$CRATE"
for target in aarch64-apple-darwin x86_64-pc-windows-msvc; do
    echo "== $target"
    cargo clippy --quiet --target "$target" -- -D warnings
done
echo "platform modules: ok"
