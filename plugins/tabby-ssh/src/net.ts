// The Node `net`-like socket API over crates/tabby-net (forwards, X11, the SOCKS server), from the
// shim in plugins/tabby-tauri/src/net. Like `./russh`, this is tabby-ssh's one entry into the tabby-tauri
// shims: imported by relative path because tabby-tauri itself imports tabby-ssh, and the shims are
// compiled with tabby-ssh (plugins/tabby-tauri/tsconfig.shims.json).
export * from '../../tabby-tauri/src/net'
