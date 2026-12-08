import * as path from 'path'
import * as fs from 'fs/promises'
import * as fsSync from 'fs'
import * as os from 'os'
import { spawn } from 'child_process'
import { execFile } from 'mz/child_process'
import { Inject, Injectable } from '@angular/core'
import promiseIpc, { RendererProcessType } from 'electron-promise-ipc'
import {
    AppInfo, Backend, BackendError, BackendNotSupportedError, BOOTSTRAP_DATA, BootstrapData, ConfigAPI, DetectedShell, DirEntry,
    EnvVarsOptions, FileStat, FsAPI, InstalledPluginInfo, KeychainAPI, OSInfo, PluginSearchResult, PluginsAPI, ProcessAPI,
    PtySpawnOptions, PtyStream, ReadFileOptions, SerialOpenOptions, SpawnDetachedOptions, StreamsAPI, SystemAPI,
    TcpConnectOptions, TcpListenOptions, WriteFileOptions, asPlainBytes,
} from 'tabby-core'
import { ElectronService } from './services/electron.service'
import { configPath } from '../../app/lib/config'
import { restorePty, spawnPty } from './pty'
import { connectTcp, listenTcp, listSerialPorts, openSerial } from './nodeStreams'
import { getEnvironment } from './environment'

function rethrow (error: unknown): never {
    throw BackendError.from(error)
}

function osPlatform (): string {
    return {
        win32: 'windows',
        darwin: 'macos',
    }[process.platform] ?? process.platform
}

/** Implements the Backend contract inside the Electron renderer, on Node APIs and the existing IPC */
@Injectable()
export class ElectronBackend extends Backend {
    streams: StreamsAPI = {
        openPty: (options: PtySpawnOptions): Promise<PtyStream> => spawnPty(options),
        restorePty: (restoreToken: string) => restorePty(restoreToken),
        openTcp: (options: TcpConnectOptions) => connectTcp(options),
        listenTcp: (options: TcpListenOptions) => listenTcp(options),
        listSerialPorts: () => listSerialPorts().catch(rethrow),
        openSerial: (options: SerialOpenOptions) => openSerial(options),
    }

    config: ConfigAPI = {
        path: async () => configPath,
        dir: async () => path.dirname(configPath),
        read: async () => {
            if (!fsSync.existsSync(configPath)) {
                return ''
            }
            return fs.readFile(configPath, 'utf8')
        },
        write: async (content: string) => {
            await this.electron.ipcRenderer.invoke('app:save-config', content)
        },
    }

    keychain: KeychainAPI = {
        get: async (service, account) => (await this.keytar()).getPassword(service, account),
        set: async (service, account, password) => (await this.keytar()).setPassword(service, account, password),
        delete: async (service, account) => (await this.keytar()).deletePassword(service, account),
    }

    system: SystemAPI = {
        osInfo: async (): Promise<OSInfo> => ({
            platform: osPlatform(),
            arch: os.arch(),
            release: os.release(),
            version: os.version(),
            hostname: os.hostname(),
            homedir: os.homedir(),
        }),
        listFonts: () => this.listFonts(),
        detectShells: async (): Promise<DetectedShell[]> => [],
        envVars: async (options?: EnvVarsOptions) => getEnvironment(options?.refresh ?? false),
        appInfo: async (): Promise<AppInfo> => ({
            version: this.electron.app.getVersion(),
            portable: !!process.env.PORTABLE_EXECUTABLE_FILE,
            configDir: path.dirname(configPath),
            userPluginsDir: this.bootstrapData.userPluginsPath,
            executable: this.bootstrapData.executable,
            resourcesDir: process.resourcesPath,
            dataDir: this.electron.app.getPath('userData'),
            dev: process.env.TABBY_DEV === '1',
        }),
    }

    fs: FsAPI = {
        stat: async (p: string): Promise<FileStat> => {
            const lstat = await fs.lstat(p).catch(rethrow)
            const stat = lstat.isSymbolicLink() ? await fs.stat(p).catch(() => lstat) : lstat
            return {
                isFile: stat.isFile(),
                isDirectory: stat.isDirectory(),
                isSymlink: lstat.isSymbolicLink(),
                size: stat.size,
                mode: stat.mode,
                mtime: stat.mtimeMs,
            }
        },
        readDir: async (p: string): Promise<DirEntry[]> => {
            const entries = await fs.readdir(p, { withFileTypes: true }).catch(rethrow)
            return Promise.all(entries.map(async entry => {
                let isFile = entry.isFile()
                let isDirectory = entry.isDirectory()
                if (entry.isSymbolicLink()) {
                    try {
                        const target = await fs.stat(path.join(p, entry.name))
                        isFile = target.isFile()
                        isDirectory = target.isDirectory()
                    } catch { }
                }
                return { name: entry.name, isFile, isDirectory, isSymlink: entry.isSymbolicLink() }
            }))
        },
        readFile: async (p: string, options?: ReadFileOptions): Promise<Uint8Array> => {
            if (options?.offset === undefined && options?.length === undefined) {
                return asPlainBytes(await fs.readFile(p).catch(rethrow))
            }
            const handle = await fs.open(p, 'r').catch(rethrow)
            try {
                const offset = options.offset ?? 0
                const length = options.length ?? Math.max(0, (await handle.stat()).size - offset)
                const buffer = new Uint8Array(length)
                const { bytesRead } = await handle.read(buffer, 0, length, offset)
                return buffer.slice(0, bytesRead)
            } finally {
                await handle.close()
            }
        },
        readTextFile: (p: string) => fs.readFile(p, 'utf8').catch(rethrow),
        writeFile: async (p: string, data: Uint8Array|string, options?: WriteFileOptions) => {
            await fs.writeFile(p, data, {
                flag: options?.append ? 'a' : 'w',
                mode: options?.mode,
            }).catch(rethrow)
        },
        mkdir: async (p, options) => {
            await fs.mkdir(p, { recursive: options?.recursive ?? false }).catch(rethrow)
        },
        remove: async (p, options) => {
            await fs.rm(p, { recursive: options?.recursive ?? false }).catch(rethrow)
        },
        exists: async (p: string) => fsSync.existsSync(p),
        tempDir: async () => os.tmpdir(),
    }

    process: ProcessAPI = {
        spawnDetached: async (options: SpawnDetachedOptions) => {
            await new Promise<void>((resolve, reject) => {
                const child = spawn(options.command, options.args ?? [], {
                    cwd: options.cwd ?? undefined,
                    detached: true,
                    stdio: 'ignore',
                })
                child.once('error', error => reject(BackendError.from(error)))
                child.once('spawn', () => {
                    child.unref()
                    resolve()
                })
            })
        },
        openPath: async (p: string) => {
            const error = await this.electron.shell.openPath(p)
            if (error) {
                throw new BackendError('io', error)
            }
        },
        uacSpawn: async () => {
            throw new BackendNotSupportedError('uacSpawn')
        },
    }

    plugins: PluginsAPI = {
        listInstalled: async (): Promise<InstalledPluginInfo[]> => this.bootstrapData.installedPlugins.map(plugin => ({
            ...plugin,
            name: plugin.packageName,
        })),
        search: async (): Promise<PluginSearchResult[]> => {
            throw new BackendNotSupportedError('Plugin search')
        },
        install: async (name: string, version: string) => {
            await (promiseIpc as RendererProcessType).send('plugin-manager:install', name, version)
        },
        uninstall: async (name: string) => {
            await (promiseIpc as RendererProcessType).send('plugin-manager:uninstall', name)
        },
    }

    constructor (
        private electron: ElectronService,
        @Inject(BOOTSTRAP_DATA) private bootstrapData: BootstrapData,
    ) {
        super()
    }

    private async keytar (): Promise<any> {
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            return require('keytar')
        } catch (error) {
            throw new BackendNotSupportedError('The system keychain')
        }
    }

    private async listFonts (): Promise<string[]> {
        if (process.platform === 'win32' || process.platform === 'darwin') {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const fontManager = require('fontmanager-redux')
            const fonts = await new Promise<any[]>(resolve => fontManager.getAvailableFonts(resolve))
            return fonts.map(x => x.family.trim())
        }
        if (process.platform === 'linux') {
            const stdout = (await execFile('fc-list', [':spacing=mono']))[0]
            const fonts = stdout.toString()
                .split('\n')
                .filter(x => !!x)
                .map(x => x.split(':')[1].trim())
                .map(x => x.split(',')[0].trim())
            fonts.sort()
            return fonts
        }
        return []
    }
}
