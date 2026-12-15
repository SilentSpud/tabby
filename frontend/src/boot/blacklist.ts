/** Ported from app/src/pluginBlacklist.ts: packages that are never loaded */
export const PLUGIN_BLACKLIST = [
    'terminus-shell-selector', // superseded by profiles
    'terminus-scrollbar', // now useless
    'terminus-clickable-links', // now bundled with Tabby
    'tabby-clickable-links', // now bundled with Tabby
    'terminus-clickable-ips', // broken, functionality now bundled with Tabby
    'terminus-elastic-quick-commands', // broken and abandoned, fork of quick-commands
    'terminus-elastic-quick-cmds', // broken and abandoned, fork of quick-commands
    'tabby-fig', // abandoned,
    'tabby-plugin-fig-integration', // abandoned,
    'tabby-better-sidebar', // now bundled with Tabby as tabby-sidebar
    'tabby-better-sidebar-miller', // fork of tabby-better-sidebar
]

/**
 * Packages built into the app. A copy installed by the user (old npm
 * releases) must never load next to the built-in one. Ported from
 * `builtinOnlyPlugins` in app/src/plugins.ts.
 */
export const BUILTIN_ONLY_PLUGINS = [
    'tabby-core',
    'tabby-local',
    'tabby-settings',
    'tabby-terminal',
    'tabby-ssh',
    'tabby-serial',
    'tabby-telnet',
    'tabby-websocket',
    'tabby-community-color-schemes',
    'tabby-plugin-manager',
    'tabby-linkifier',
    'tabby-auto-sudo-password',
    'tabby-electron',
    'tabby-tauri',
    'tabby-web',
    'tabby-sidebar',
]
