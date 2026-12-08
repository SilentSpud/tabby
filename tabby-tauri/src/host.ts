/**
 * Static host facts for the synchronous parts of the platform API (`getAppVersion`,
 * `getOSRelease`, `Platform`, UAC helper path, ...), from the app shell's `app_info` and
 * `os_info` commands (no `@tauri-apps/plugin-os`). The frontend awaits `prepareTauriHost()`
 * (`prepareTauriBoot`) before it creates any service.
 */
import { AppInfo, Backend, OSInfo, normalizeHostPlatform, setHostInfo } from 'tabby-core'

export interface TauriHostState {
    appInfo: AppInfo|null
    osInfo: OSInfo|null
}

export const tauriHost: TauriHostState = {
    appInfo: null,
    osInfo: null,
}

let preparing: Promise<void>|null = null

/** Loads `app_info` and `os_info` once. Safe to call repeatedly */
export function prepareTauriHost (backend: Backend): Promise<void> {
    preparing ??= (async () => {
        const [appInfo, osInfo] = await Promise.all([
            backend.system.appInfo().catch(error => {
                console.error('app_info failed', error)
                return null
            }),
            backend.system.osInfo().catch(error => {
                console.error('os_info failed', error)
                return null
            }),
        ])
        tauriHost.appInfo = appInfo
        tauriHost.osInfo = osInfo
        if (osInfo) {
            setHostInfo({ platform: normalizeHostPlatform(osInfo.platform) })
            if (osInfo.arch) {
                setHostInfo({ arch: osInfo.arch })
            }
            if (osInfo.release) {
                setHostInfo({ release: osInfo.release })
            }
            if (osInfo.homedir) {
                setHostInfo({ homedir: osInfo.homedir })
            }
        }
    })()
    return preparing
}
