import { Injectable } from 'tabby-core'
import { Backend, WIN_BUILD_CONPTY_SUPPORTED, hostPath, isWindowsBuild } from 'tabby-core'
import { SessionOptions, UACService } from 'tabby-local'
import { TauriBackend } from '../backend'
import { tauriHost } from '../host'

/**
 * Elevated tabs run the bundled UAC helper as the PTY command through `pty_spawn` (same as
 * tabby-electron). The helper's path comes from `app_info().uacHelperPath`, which the app shell
 * resolves with the same lookup as `uac_available` / `uac_spawn` (loaded by `prepareTauriHost`
 * at boot). `uac_spawn` itself is the detached `ProcessAPI.uacSpawn`, not used for tabs.
 */
@Injectable()
export class TauriUACService extends UACService {
    constructor (backend: Backend) {
        super()
        this.isAvailable = isWindowsBuild(WIN_BUILD_CONPTY_SUPPORTED)
        if (this.isAvailable && backend instanceof TauriBackend) {
            // Also false when the helper isn't installed
            backend.invoke<boolean>('uac_available').then(available => {
                this.isAvailable = available
            }, () => null)
        }
    }

    patchSessionOptionsForUAC (sessionOptions: SessionOptions): SessionOptions {
        const options = { ...sessionOptions }
        options.args = [options.command, ...options.args]
        options.command = this.helperPath()
        return options
    }

    private helperPath (): string {
        const info = tauriHost.appInfo
        if (info?.uacHelperPath) {
            return info.uacHelperPath
        }
        if (info?.resourcesDir) {
            return hostPath.join(info.resourcesDir, 'extras', 'UAC.exe')
        }
        if (info?.executable) {
            return hostPath.join(hostPath.dirname(info.executable), 'resources', 'extras', 'UAC.exe')
        }
        return 'UAC.exe'
    }
}
