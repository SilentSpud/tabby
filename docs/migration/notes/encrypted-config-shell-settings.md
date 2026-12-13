# Encrypted config and the settings the app shell reads

Fork-specific counterpart of upstream Tabby #11996 (#11539).

## Problem

The Rust app shell reads some settings from `config.yaml` itself, before the frontend has loaded
the config. With an encrypted config (`encrypted: true`), the whole config sits inside `vault`,
so the shell saw only defaults:

- `appearance.frame`: the shell built every window without an OS frame (`windows.rs`). After the
  unlock the frontend saw `frame: native` and drew no buttons either, so on Windows and Linux the
  window had **no frame and no buttons**.
- `hideTray`, `electronFlags` (WebView2 switches), `hacks.disableGPU`, `hacks.globalHotkey`,
  docking (`appearance.dock*`), `language` (native menus), `terminal.identification`
  (`shells_detect`), and the first-load `appearance.vibrancy*` and `colorSchemeMode` were ignored too.

Every key the shell reads (grep for `get_str(`, `get_bool(`, `get_f64(` and `.get("` on
`ConfigState` in `src-tauri/src` and `crates/tabby-system/src`) is listed in
`plugins/tabby-core/src/services/shellSettings.ts` (`SHELL_SETTING_PATHS`). A test
(`shellSettings.test.ts`) scans the Rust sources and fails when a new key is missing from that list.

## Decision

Option (b), stored in `config.yaml` itself rather than in a sidecar file, plus a guard in the renderer.

1. **Plaintext copy in the encrypted file.** When the frontend saves an encrypted config,
   `config.yaml` now holds `vault`, `encrypted`, `configSync` (unchanged) **and** the shell settings
   that are set, in plaintext (`encryptedConfigEnvelope`). The shell reads them through its
   existing `ConfigState`, so Rust needed no change. The `on_change` listener re-applies docking and
   the language on save. When the config is decrypted, the decrypted values always win, and the
   copy is only read by the shell. Upstream Tabby ignores the extra keys when it loads such a file.
   A sidecar file would have needed a new path, new Rust reading code, and its own backup and
   config-sync handling, so I didn't use one.
2. **Self-repair at load.** If the copy on disk is missing or stale (a config encrypted by an older
   version or by upstream, or edited by hand), `ConfigService.load()` rewrites `config.yaml` with
   the *same* vault blob and a fresh copy. Nothing is re-encrypted. The shell picks up the settings
   at once (tray, docking, hotkey policy, language), and the next start creates the window with the
   right frame.
3. **A frameless window always has buttons.** `HostWindowService.decorated` reports the actual frame
   (Tauri `isDecorated()`). The app root lays itself out with `effectiveFrame()`: on Windows and
   Linux, `native` with a frameless window becomes `thin`, which draws the window buttons. This also
   covers switching the frame from thin to native in the settings, which waits for a restart. Before
   this change, that window had no buttons until the restart.
4. **Adding the frame after unlock.** After the config is ready, `TauriWindowController` calls
   `setDecorations(true)` once when the config says `native` and the window is frameless
   (Windows and Linux). If that fails, point 3 keeps the buttons. The opposite mismatch (an OS frame
   on a `thin` or `full` window) still has working OS buttons. I left it alone, and the next start
   fixes it.

Option (a), where the renderer pushes settings to Rust, alone would not fix `electronFlags` or
`hacks.disableGPU`, which only apply when the process or a window is created. It would also
duplicate the existing config snapshot path. With this design those two apply from the next start.

## Not secret, and what this means

None of the copied keys is a credential: window frame, docking, tray, the GPU and hotkey hacks,
language, terminal identification (`wt`/`cygwin`), and Chromium switches (`electronFlags`). They
are visible in plaintext in an encrypted `config.yaml` and its `.backup`. Profiles, hosts,
passwords, hotkeys and everything else stay only inside the vault. A test checks that a profile's
host and password never appear in the plaintext part.

## Limits

- **macOS:** the window always has traffic lights, so the only failure is cosmetic. A `native`
  config whose copy is missing gets the overlay title bar for one session. The copy is written at
  that load, so the next start is correct. macOS gets no runtime title-bar change.
- `electronFlags` and `hacks.disableGPU` take effect from the start after the copy was written. They
  can't change in a running process.

## Tests

- `plugins/tabby-core/src/services/shellSettings.test.ts` (vitest): picking, the envelope (no secrets),
  `maybeEncryptConfig`, the load-time self-repair (rewrites only when stale, keeps the vault, never
  for plain or erased configs, and a failed write doesn't block loading), `effectiveFrame`, and the
  Rust key-list sync check.
- `plugins/tabby-tauri/src/windowController.test.ts` (vitest): the frame is added only for `native` and a
  frameless window on Windows and Linux. `setDecorated` reports the resulting state, also when the
  platform refuses.
- `crates/tabby-system/src/config.rs`: `encrypted_config_exposes_plaintext_shell_settings`.

## Needs hardware verification

These have not run on real windows. I developed this on Windows, and the Linux real-app probes
(`docs/migration/TESTING.md`) need Xvfb.

- Windows 10 and 11: an encrypted config with `frame: native` from an old version gets the OS frame
  after unlock (`setDecorations(true)` on a transparent WebView2 window), and has native buttons at
  the next start. With `frame: thin`, the drawn buttons appear as before.
- Linux (GNOME and KDE, X11 and Wayland): the same, including runtime `setDecorations(true)` on a
  transparent GTK window.
- macOS: the encrypted `native` config shows the standard title bar from the second start.
