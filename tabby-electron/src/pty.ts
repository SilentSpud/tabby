import { ipcRenderer } from 'electron'
import { Observable, Subject, AsyncSubject } from 'rxjs'
import { BackendError, ChildProcessInfo, PtySpawnOptions, PtyStream, StreamEvent, asPlainBytes, toBytes } from 'tabby-core'
import { getLinuxChildProcesses } from './linuxProcess'

/* eslint-disable @typescript-eslint/no-var-requires */

let nextStreamId = 1

/** Native helpers are loaded lazily so this module also loads where they aren't built (tests) */
function tryRequire (name: string): any {
    try {
        return require(name)
    } catch {
        return null
    }
}

/**
 * A PTY that lives in Electron's main process (app/lib/pty.ts), driven over the `pty:*` IPC.
 * `id` is local to this renderer; `restoreToken` is the main process' uuid.
 */
export class ElectronPtyStream implements PtyStream {
    readonly id = nextStreamId++
    pid = 0
    readonly output$: Observable<Uint8Array>
    readonly events$: Observable<StreamEvent>
    readonly closed$: Observable<void>

    private output = new Subject<Uint8Array>()
    private events = new Subject<StreamEvent>()
    private closed = new AsyncSubject<void>()
    private isClosed = false
    private listeners = new Map<string, (...args: any[]) => void>()
    private truePID: Promise<number>

    constructor (readonly restoreToken: string) {
        this.output$ = this.output.asObservable()
        this.events$ = this.events.asObservable()
        this.closed$ = this.closed.asObservable()

        this.listen('data', (data: Uint8Array) => {
            this.output.next(asPlainBytes(toBytes(data)))
        })
        this.listen('exit', (code?: number, signal?: number|string) => {
            this.events.next({ event: 'exit', data: { code: code ?? null, signal: signal !== undefined && signal !== null ? String(signal) : null } })
        })
        this.listen('close', () => this.markClosed())

        this.truePID = new Promise(async resolve => {
            await new Promise(r => setTimeout(r, 2000))
            // Read the PID only now: on Windows, node-pty connects ConPTY asynchronously
            // and reports PID 0 until it has, which would hide every child process (#11810)
            let pid = await this.getPid()
            try {
                // Retrieve any possible single children now that shell has fully started
                let processes = await getChildProcessesOf(pid)
                while (pid && processes.length === 1) {
                    if (!processes[0].pid) {
                        break
                    }
                    pid = processes[0].pid
                    processes = await getChildProcessesOf(pid)
                }
            } finally {
                resolve(pid)
            }
        })
        this.truePID = this.truePID.catch(() => this.getPid())
    }

    async write (data: Uint8Array): Promise<void> {
        ipcRenderer.send('pty:write', this.restoreToken, data)
    }

    async resize (cols: number, rows: number): Promise<void> {
        ipcRenderer.send('pty:resize', this.restoreToken, cols, rows)
    }

    ack (bytes: number): void {
        ipcRenderer.send('pty:ack-data', this.restoreToken, bytes)
    }

    async close (): Promise<void> {
        await this.kill()
    }

    async kill (signal?: string): Promise<void> {
        ipcRenderer.send('pty:kill', this.restoreToken, signal)
    }

    async getPid (): Promise<number> {
        const pid = ipcRenderer.sendSync('pty:get-pid', this.restoreToken)
        if (pid) {
            this.pid = pid
        }
        return pid ?? this.pid
    }

    getTruePID (): Promise<number> {
        return this.truePID
    }

    async getCwd (): Promise<string|null> {
        const npwd = tryRequire('native-process-working-directory')
        if (!npwd) {
            return null
        }
        return npwd.getWorkingDirectoryFromPID(await this.getTruePID())
    }

    async hasChildren (): Promise<boolean> {
        return (await this.getChildProcesses()).length > 0
    }

    async getChildProcesses (): Promise<ChildProcessInfo[]> {
        return getChildProcessesOf(await this.getTruePID())
    }

    private listen (event: string, handler: (...args: any[]) => void) {
        const key = `pty:${this.restoreToken}:${event}`
        const wrapped = (_event: any, ...args: any[]) => handler(...args)
        this.listeners.set(key, wrapped)
        ipcRenderer.on(key, wrapped)
    }

    private markClosed () {
        if (this.isClosed) {
            return
        }
        this.isClosed = true
        this.events.next({ event: 'closed' })
        for (const [key, handler] of this.listeners) {
            ipcRenderer.off(key, handler)
        }
        this.listeners.clear()
        this.output.complete()
        this.events.complete()
        this.closed.next()
        this.closed.complete()
    }
}

export async function spawnPty (options: PtySpawnOptions): Promise<ElectronPtyStream> {
    const ptyOptions = {
        name: 'xterm-256color',
        cols: options.cols,
        rows: options.rows,
        encoding: null,
        cwd: options.cwd ?? undefined,
        env: options.env,
        useConptyDll: options.useConptyDll ?? false,
    }
    const result = ipcRenderer.sendSync('pty:spawn', options.command, options.args, ptyOptions)
    if (!result || result.error) {
        throw new BackendError('spawn_failed', result?.error ?? 'Could not spawn the PTY')
    }
    const stream = new ElectronPtyStream(result.id)
    await stream.getPid()
    return stream
}

export async function restorePty (restoreToken: string): Promise<ElectronPtyStream|null> {
    if (!restoreToken || !ipcRenderer.sendSync('pty:exists', restoreToken)) {
        return null
    }
    const stream = new ElectronPtyStream(restoreToken)
    await stream.getPid()
    return stream
}

export async function getChildProcessesOf (pid: number): Promise<ChildProcessInfo[]> {
    if (process.platform === 'darwin') {
        const processList = tryRequire('macos-native-processlist')
        if (!processList) {
            return []
        }
        const processes = await processList.getProcessList()
        return processes.filter(x => x.ppid === pid).map(p => ({
            pid: p.pid,
            ppid: p.ppid,
            command: p.name,
        }))
    }
    if (process.platform === 'win32') {
        const windowsProcessTree = tryRequire('@tabby-gang/windows-process-tree')
        if (!windowsProcessTree) {
            return []
        }
        return new Promise<ChildProcessInfo[]>(resolve => {
            windowsProcessTree.getProcessTree(pid, tree => {
                resolve(tree ? tree.children.map(child => ({
                    pid: child.pid,
                    ppid: tree.pid,
                    command: child.name,
                })) : [])
            })
        })
    }
    try {
        return await getLinuxChildProcesses(pid)
    } catch (error) {
        // Not every Linux ps knows --ppid (busybox); closing a tab must
        // still work there.
        console.warn('Could not list child processes:', error)
        return []
    }
}
