/**
 * Static facts about the host OS, replacing `process.platform`, `process.arch` and `os.release()`
 * in frontend code. The platform adapter (`tabby-tauri`, `tabby-web`) fills
 * this in when its module is imported, before any service is created. Until then the values
 * are guessed from `navigator`.
 */

/** Node-style platform names, so existing comparisons keep reading naturally */
export type HostOSPlatform = 'win32'|'darwin'|'linux'|'web'

/** Facts about the machine, readable synchronously. */
export interface HostInfo {
    platform: HostOSPlatform
    arch: string
    /** Kernel release as `os.release()` reports it, e.g. `10.0.22631` on Windows */
    release: string
    /** The user's home directory (empty until the platform adapter knows it) */
    homedir: string
}

function detectPlatform (): HostOSPlatform {
    if (typeof navigator === 'undefined') {
        return 'web'
    }
    const nav = navigator as Navigator & { userAgentData?: { platform?: string } }
    const value = `${nav.userAgentData?.platform ?? ''} ${nav.platform || ''} ${nav.userAgent || ''}`.toLowerCase()
    if (value.includes('win')) {
        return 'win32'
    }
    if (value.includes('mac')) {
        return 'darwin'
    }
    if (value.includes('linux') || value.includes('x11')) {
        return 'linux'
    }
    return 'web'
}

/** The current {@link HostInfo}. Mutated in place, so keep the object rather than copies of its fields. */
export const hostInfo: HostInfo = {
    platform: detectPlatform(),
    arch: '',
    release: '',
    homedir: '',
}

/** Merges values into {@link hostInfo}; for the platform adapter. */
export function setHostInfo (info: Partial<HostInfo>): void {
    Object.assign(hostInfo, info)
}

/** Maps Rust's `std::env::consts::OS` names onto Node's */
export function normalizeHostPlatform (platform: string): HostOSPlatform {
    return ({
        windows: 'win32',
        win32: 'win32',
        macos: 'darwin',
        darwin: 'darwin',
        linux: 'linux',
    } as Record<string, HostOSPlatform|undefined>)[platform.toLowerCase()] ?? 'web'
}
