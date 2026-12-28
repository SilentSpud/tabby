/**
 * Settings that the app shell (Rust, `src-tauri/` and `crates/tabby-system`) reads from
 * `config.yaml` itself, before or without the frontend. With an encrypted config the whole
 * config sits inside the vault, so the shell could not see them: it built every window without an
 * OS frame, ignored `hideTray`, `electronFlags`, docking, `hacks.*` and the language.
 *
 * An encrypted `config.yaml` therefore keeps a plaintext copy of these keys next to `vault`,
 * `encrypted` and `configSync`. None of them is a secret. The decrypted config always wins when the
 * frontend loads it; the copy only exists for the shell. See
 * `docs/migration/notes/encrypted-config-shell-settings.md`.
 *
 * Keep this list in sync with every `ConfigState::get*` call in Rust (grep for `get_str(`,
 * `get_bool(`, `get_f64(` and `.get("`).
 */
export const SHELL_SETTING_PATHS: readonly string[] = [
    // src-tauri/src/windows.rs: OS frame (Windows, Linux) or title bar style (macOS)
    'appearance.frame',
    // src-tauri/src/windows.rs, on first load (the frontend re-applies them after unlock)
    'appearance.vibrancy',
    'appearance.vibrancyType',
    'appearance.colorSchemeMode',
    // src-tauri/src/docking.rs
    'appearance.dock',
    'appearance.dockScreen',
    'appearance.dockFill',
    'appearance.dockSpace',
    'appearance.dockAlwaysOnTop',
    'appearance.dockHideOnBlur',
    // src-tauri/src/tray.rs
    'hideTray',
    'alwaysShowTray',
    'minimizeToTray',
    'hideOnBlur',
    // src-tauri/src/windows.rs (Windows): WebView2 switches, only read when a window is created
    'electronFlags',
    // src-tauri/src/lib.rs (Linux), read at startup only
    'hacks.disableGPU',
    // src-tauri/src/hotkey.rs
    'hacks.globalHotkey',
    // src-tauri/src/i18n.rs: native menus and dialogs
    'language',
    // crates/tabby-system/src/commands.rs: `shells_detect`
    'terminal.identification',
]

function getPath (obj: any, path: string): any {
    let cur = obj
    for (const part of path.split('.')) {
        if (cur === null || typeof cur !== 'object' || Array.isArray(cur)) {
            return undefined
        }
        cur = cur[part]
    }
    return cur
}

/**
 * The {@link SHELL_SETTING_PATHS} that are set in `store`, as a nested object (only the keys that are
 * present: absent keys mean the default on both sides).
 */
export function pickShellSettings (store: any): Record<string, any> {
    const result: Record<string, any> = {}
    for (const path of SHELL_SETTING_PATHS) {
        const value = getPath(store, path)
        if (value === undefined || value === null) {
            continue
        }
        const parts = path.split('.')
        let target = result
        for (const part of parts.slice(0, -1)) {
            target[part] ??= {}
            target = target[part]
        }
        target[parts[parts.length - 1]] = JSON.parse(JSON.stringify(value))
    }
    return result
}

/**
 * What an encrypted config looks like on disk: the encrypted vault, the sync settings (never
 * encrypted, as upstream) and the plaintext shell settings of the decrypted config.
 */
export function encryptedConfigEnvelope (vault: any, configSync: any, decrypted: any): Record<string, any> {
    return {
        ...pickShellSettings(decrypted),
        vault,
        encrypted: true,
        configSync,
    }
}
