import { ConfigProvider, Platform } from 'tabby-core'

/** @hidden */
export class SettingsConfigProvider extends ConfigProvider {
    defaults = {
        /** The first-start offer to import upstream Tabby's (Electron) config was answered */
        electronImportOffered: false,
        configSync: {
            /** `tabby-web` or `webdav` */
            target: 'tabby-web',
            host: null,
            token: null,
            configID: null,
            /** The password is kept in the system keychain */
            webdav: {
                url: null,
                username: null,
            },
            auto: false,
            parts: {
                hotkeys: true,
                appearance: true,
                vault: true,
                highlighting: true,
            },
        },
        hotkeys: {
            'settings-tab': {
                __nonStructural: true,
            },
        },
    }

    platformDefaults = {
        [Platform.macOS]: {
            hotkeys: {
                settings: ['⌘-,'],
            },
        },
        [Platform.Windows]: {
            hotkeys: {
                settings: ['Ctrl-,'],
            },
        },
        [Platform.Linux]: {
            hotkeys: {
                settings: ['Ctrl-,'],
            },
        },
    }
}
