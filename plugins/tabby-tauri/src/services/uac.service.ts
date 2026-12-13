import { Injectable, Backend, WIN_BUILD_CONPTY_SUPPORTED, isWindowsBuild } from 'tabby-core'
import { SessionOptions, UACService } from 'tabby-local'
import { TauriBackend } from '../backend'

/**
 * Elevated tabs open their PTY with `elevated: true`. The app shell then starts its own
 * executable as administrator (after the UAC prompt), which runs the shell and relays it over
 * named pipes; there is no separate helper program. `uac_spawn` is the detached
 * `ProcessAPI.uacSpawn`, not used for tabs.
 */
@Injectable()
export class TauriUACService extends UACService {
    constructor (backend: Backend) {
        super()
        this.isAvailable = isWindowsBuild(WIN_BUILD_CONPTY_SUPPORTED)
        if (this.isAvailable && backend instanceof TauriBackend) {
            backend.invoke<boolean>('uac_available').then(available => {
                this.isAvailable = available
            }, () => null)
        }
    }

    patchSessionOptionsForUAC (sessionOptions: SessionOptions): SessionOptions {
        return { ...sessionOptions, elevated: true }
    }
}
