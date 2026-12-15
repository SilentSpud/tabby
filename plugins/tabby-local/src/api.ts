import { BaseTerminalProfile } from 'tabby-terminal'

export type ShellType = 'unix' | 'powershell' | 'cmd'

export interface Shell {
    id: string
    name: string
    command: string
    args?: string[]
    env: Record<string, string>

    /**
     * Base path to which shell's internal FS is relative
     * Currently used for WSL only
     */
    fsBase?: string

    cwd?: string

    /**
     * Args that make the shell start in its own home directory (e.g. WSL's `--cd ~`).
     * Only applied when the session has no working directory of its own, since these
     * would otherwise override it.
     */
    homeDirArgs?: string[]

    /**
     * SVG icon
     */
    icon?: string

    shellType?: ShellType

    hidden?: boolean
}

/**
 * Extend to add support for more shells
 */
export abstract class ShellProvider {
    abstract provide (): Promise<Shell[]>

    /** Drops what a caching provider remembers, so the next `provide()` detects again */
    invalidate (): void { }
}


export interface SessionOptions {
    restoreFromPTYID: string | null
    command: string
    args: string[]
    /** See {@link Shell.homeDirArgs} */
    homeDirArgs: string[]
    cwd: string | null
    env: Record<string, string>
    width: number | null
    height: number | null
    shellType: ShellType | null
    pauseAfterExit: boolean
    runAsAdministrator: boolean
    /** Set by {@link UACService.patchSessionOptionsForUAC}: open the PTY elevated */
    elevated?: boolean

    /**
     * Base path to which cwd is relative, e.g. `\\wsl$\Ubuntu` for WSL shells.
     * Used to translate a POSIX cwd reported by the guest shell into a real Windows path.
     */
    fsBase: string | null
}

export interface LocalProfile extends BaseTerminalProfile {
    options: SessionOptions
}

export interface ChildProcess {
    pid: number
    ppid: number
    command: string
    /** The remaining command-line arguments, where the backend can read them */
    arguments?: string[]
}

export abstract class UACService {
    isAvailable = false

    abstract patchSessionOptionsForUAC (sessionOptions: SessionOptions): SessionOptions
}
