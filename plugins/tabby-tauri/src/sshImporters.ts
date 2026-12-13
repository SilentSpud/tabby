import * as yaml from 'js-yaml'
import { Injectable, Backend, PartialProfile, hostInfo, hostPath } from 'tabby-core'
import { SSHProfileImporter, SSHProfile, AutoPrivateKeyLocator } from 'tabby-ssh'
import { SSHConfigFS, convertToSSHProfiles, hashSSHProfileName, parseSSHConfigFile } from './sshConfig'

function backendConfigFS (backend: Backend): SSHConfigFS {
    return {
        readTextFile: path => backend.fs.readTextFile(path),
        stat: path => backend.fs.stat(path),
        readDir: path => backend.fs.readDir(path),
    }
}

async function homeDir (backend: Backend): Promise<string> {
    if (hostInfo.homedir) {
        return hostInfo.homedir
    }
    return (await backend.system.osInfo()).homedir
}

/** Where Electron kept `userData` files: the app's data dir, or the config dir */
async function dataDir (backend: Backend): Promise<string> {
    const info = await backend.system.appInfo()
    return info.dataDir ?? info.configDir
}

let openSSHCache: PartialProfile<SSHProfile>[] | null = null
let openSSHCacheMtime: number | null = null
let openSSHCachePromise: Promise<PartialProfile<SSHProfile>[]> | null = null

// Bump when the imported directives change, so caches keyed only by mtime are rebuilt
const DISK_CACHE_VERSION = 2

interface SSHProfileDiskCache {
    version?: number
    mtime: number
    profiles: PartialProfile<SSHProfile>[]
}

@Injectable({ providedIn: 'root' })
export class TauriOpenSSHImporter extends SSHProfileImporter {
    constructor (private backend: Backend) {
        super()
    }

    async getProfiles (): Promise<PartialProfile<SSHProfile>[]> {
        if (openSSHCachePromise) {
            return openSSHCachePromise
        }

        openSSHCachePromise = (async () => {
            try {
                const home = await homeDir(this.backend)
                const configPath = hostPath.join(home, '.ssh', 'config')
                if (!await this.backend.fs.exists(configPath)) {
                    return []
                }
                const { config, mtime } = await parseSSHConfigFile(configPath, backendConfigFS(this.backend), home)

                if (openSSHCache && openSSHCacheMtime === mtime) {
                    return openSSHCache
                }

                const diskCachePath = hostPath.join(await dataDir(this.backend), 'ssh-profiles-cache.json')
                try {
                    const diskCache: SSHProfileDiskCache = JSON.parse(await this.backend.fs.readTextFile(diskCachePath))
                    if (diskCache.version === DISK_CACHE_VERSION && diskCache.mtime === mtime) {
                        openSSHCache = diskCache.profiles
                        openSSHCacheMtime = mtime
                        return openSSHCache
                    }
                } catch { /* no cache or invalid */ }

                openSSHCache = await convertToSSHProfiles(config, home)
                openSSHCacheMtime = mtime

                this.backend.fs.writeFile(diskCachePath, JSON.stringify({ version: DISK_CACHE_VERSION, mtime, profiles: openSSHCache }))
                    .catch(() => { /* ignore write errors */ })

                return openSSHCache
            } finally {
                openSSHCachePromise = null
            }
        })()

        return openSSHCachePromise
    }
}

@Injectable({ providedIn: 'root' })
export class TauriStaticFileImporter extends SSHProfileImporter {
    constructor (private backend: Backend) {
        super()
    }

    async getProfiles (): Promise<PartialProfile<SSHProfile>[]> {
        const deriveID = async (name: string) => 'file-config:' + await hashSSHProfileName(name)
        const configPath = hostPath.join(await dataDir(this.backend), 'ssh-profiles.yaml')

        if (!await this.backend.fs.exists(configPath)) {
            return []
        }
        const content = await this.backend.fs.readTextFile(configPath)
        if (!content) {
            return []
        }

        return Promise.all((yaml.load(content) as PartialProfile<SSHProfile>[]).map(async item => ({
            ...item,
            id: await deriveID(item.name),
            type: 'ssh',
        })))
    }
}

@Injectable({ providedIn: 'root' })
export class TauriPrivateKeyLocator extends AutoPrivateKeyLocator {
    constructor (private backend: Backend) {
        super()
    }

    async getKeys (): Promise<[string, Uint8Array][]> {
        const results: [string, Uint8Array][] = []
        const keysPath = hostPath.join(await homeDir(this.backend), '.ssh')
        if (!await this.backend.fs.exists(keysPath)) {
            return results
        }
        for (const entry of await this.backend.fs.readDir(keysPath)) {
            if (/^id_[\w\d]+$/.test(entry.name)) {
                try {
                    results.push([entry.name, await this.backend.fs.readFile(hostPath.join(keysPath, entry.name))])
                } catch (error) {
                    console.warn('Could not read private key', entry.name, error)
                }
            }
        }
        return results
    }
}
