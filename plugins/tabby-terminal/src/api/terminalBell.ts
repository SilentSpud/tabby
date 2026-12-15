import type { ConfigService, HostWindowService } from 'tabby-core'
import bellSound from '../bell.ogg?url'

/** Rings the bell the way `terminal.bell` and `terminal.bellFlashFrame` say */
export class TerminalBell {
    private player: HTMLAudioElement

    constructor (
        private config: ConfigService,
        private hostWindow: HostWindowService,
    ) {
        this.player = document.createElement('audio')
        this.player.src = bellSound
        this.player.preload = 'auto'
    }

    ring (visualBell: () => void): void {
        if (this.config.store.terminal.bell === 'visual') {
            visualBell()
        }
        if (this.config.store.terminal.bell === 'audible') {
            this.player.play().catch(() => null)
        }
        if (this.config.store.terminal.bellFlashFrame) {
            this.hostWindow.flashFrame()
        }
    }
}
