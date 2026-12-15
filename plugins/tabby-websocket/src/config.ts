import { ConfigProvider } from 'tabby-core'

/** @hidden */
export class WebSocketConfigProvider extends ConfigProvider {
    defaults = {
        hotkeys: {
            'restart-websocket-session': [],
        },
    }

    platformDefaults = { }
}
