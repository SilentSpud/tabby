/**
 * Static host facts for the synchronous parts of the platform API (`getAppVersion`,
 * `getOSRelease`, `Platform`, UAC helper path, ...). `@tauri-apps/plugin-os` exposes platform,
 * arch and version synchronously, so `hostInfo` is filled in when this module is imported.
 * The rest comes from `app_info` / `os_info`: the bootstrap should `await prepareTauriHost()`
 * before creating services; until then the getters return what is known.
 */
import { platform as osPlatform, arch as osArch, version as osVersion } from '@tauri-apps/plugin-os'
import { AppInfo, Backend, OSInfo, normalizeHostPlatform, setHostInfo } from 'tabby-core'

function detectFromOSPlugin (): void {
    try {
        setHostInfo({
            platform: normalizeHostPlatform(osPlatform()),
            arch: osArch(),
            release: osVersion(),
        })
    } catch (error) {
        // Not running inside Tauri (tests, plain browser)
        console.debug('tabby-tauri: OS plugin unavailable', error)
    }
}

detectFromOSPlugin()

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
