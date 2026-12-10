/**
 * Follows what the user runs in a session, to tell whether a sudo prompt comes from the
 * session's own host. Everything here errs on the side of "not sure": a wrong guess only means
 * the saved password isn't offered.
 */

const MAX_LINE_LENGTH = 4096

/**
 * The current line of the terminal as shown on screen, from the session output: enough of a VT
 * model to follow a line editor's redraws (cursor left/right, erase, insert, delete), so that a
 * command recalled from history or edited in place reads as it is shown.
 */
export class ScreenLine {
    private cells: string[] = []
    private cursor = 0
    private state: 'ground'|'escape'|'csi'|'string'|'stringEscape' = 'ground'
    private params = ''

    /** Feeds decoded output; returns the lines that ended in it */
    feed (text: string): string[] {
        const finished: string[] = []
        for (const char of text) {
            switch (this.state) {
                case 'ground':
                    this.ground(char, finished)
                    break
                case 'escape':
                    if (char === '[') {
                        this.state = 'csi'
                        this.params = ''
                    } else if (char === ']' || char === 'P' || char === 'X' || char === '^' || char === '_') {
                        this.state = 'string'
                    } else {
                        this.state = 'ground'
                    }
                    break
                case 'csi':
                    if (char >= '@' && char <= '~') {
                        this.csi(char)
                        this.state = 'ground'
                    } else if (this.params.length < 32) {
                        this.params += char
                    }
                    break
                case 'string':
                    if (char === '\x07') {
                        this.state = 'ground'
                    } else if (char === '\x1b') {
                        this.state = 'stringEscape'
                    }
                    break
                case 'stringEscape':
                    this.state = char === '\\' ? 'ground' : 'string'
                    break
            }
        }
        return finished
    }

    text (): string {
        return this.cells.join('').trimEnd()
    }

    reset (): void {
        this.cells = []
        this.cursor = 0
        this.state = 'ground'
    }

    private ground (char: string, finished: string[]): void {
        if (char === '\x1b') {
            this.state = 'escape'
        } else if (char === '\n') {
            finished.push(this.text())
            this.cells = []
            this.cursor = 0
        } else if (char === '\r') {
            this.cursor = 0
        } else if (char === '\b') {
            this.cursor = Math.max(0, this.cursor - 1)
        } else if (char === '\t') {
            this.moveTo((Math.floor(this.cursor / 8) + 1) * 8)
        } else if (char >= ' ' && char !== '\x7f' && this.cursor < MAX_LINE_LENGTH) {
            this.moveTo(this.cursor)
            this.cells[this.cursor++] = char
        }
    }

    /** Moves the cursor, padding the line with spaces up to it */
    private moveTo (column: number): void {
        this.cursor = Math.min(column, MAX_LINE_LENGTH)
        while (this.cells.length < this.cursor) {
            this.cells.push(' ')
        }
    }

    private csi (final: string): void {
        if (this.params.startsWith('?') || this.params.startsWith('>') || this.params.startsWith('=')) {
            return // private modes, device attributes: no effect on the line
        }
        const values = this.params.split(';').map(x => parseInt(x, 10))
        const n = Math.max(1, values[0] || 1)
        switch (final) {
            case 'D':
                this.cursor = Math.max(0, this.cursor - n)
                break
            case 'C':
                this.moveTo(this.cursor + n)
                break
            case 'G':
                this.moveTo(n - 1)
                break
            case 'K': {
                const mode = values[0] || 0
                if (mode === 0) {
                    this.cells.length = Math.min(this.cells.length, this.cursor)
                } else if (mode === 1) {
                    for (let i = 0; i <= this.cursor && i < this.cells.length; i++) {
                        this.cells[i] = ' '
                    }
                } else {
                    this.cells = []
                }
                break
            }
            case 'P':
                this.cells.splice(this.cursor, n)
                break
            case '@':
                this.moveTo(this.cursor)
                this.cells.splice(this.cursor, 0, ...new Array<string>(Math.min(n, MAX_LINE_LENGTH)).fill(' '))
                this.cells.length = Math.min(this.cells.length, MAX_LINE_LENGTH)
                break
            case 'X':
                for (let i = this.cursor; i < this.cursor + n && i < this.cells.length; i++) {
                    this.cells[i] = ' '
                }
                break
            case 'A': case 'B': case 'E': case 'F': case 'H': case 'f': case 'J': case 'd':
                // The cursor left this line (a redraw of a multi-line prompt or a full-screen
                // program): start over with whatever is written next
                this.cells = []
                this.cursor = final === 'H' || final === 'f' ? Math.max(0, (values[1] || 1) - 1) : 0
                break
        }
    }
}

/** Commands that run a shell, or another program's terminal, on another machine or in a container */
const REMOTE_COMMANDS = new Set([
    'ssh', 'slogin', 'autossh', 'mosh', 'mosh-client', 'telnet', 'rlogin', 'rsh', 'tsh',
])
/** Commands that reach another machine or container only with one of these subcommands */
const CONTAINER_COMMANDS: Record<string, Set<string>> = {
    docker: new Set(['exec', 'run', 'attach', 'debug']),
    podman: new Set(['exec', 'run', 'attach']),
    nerdctl: new Set(['exec', 'run', 'attach']),
    kubectl: new Set(['exec', 'run', 'attach', 'debug']),
    oc: new Set(['exec', 'run', 'attach', 'debug', 'rsh']),
    lxc: new Set(['exec', 'shell', 'console']),
    incus: new Set(['exec', 'shell', 'console']),
    multipass: new Set(['exec', 'shell']),
    machinectl: new Set(['shell', 'login']),
    'systemd-nspawn': new Set(['']),
    distrobox: new Set(['enter']),
    toolbox: new Set(['enter', 'run']),
    vagrant: new Set(['ssh']),
}
/** Terminal multiplexers: their panes may run anything, anywhere */
const MULTIPLEXERS = new Set(['tmux', 'screen', 'zellij', 'byobu', 'abduco', 'dtach'])
/** Arguments of a multiplexer that only query it, without attaching */
const MULTIPLEXER_QUERIES = new Set(['ls', 'list-sessions', '-ls', '-list', 'list', 'kill-server', 'kill-session', '-v', '-V', '--version'])
/** Shells, and sudo/su options that start one */
const SHELLS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'mksh', 'tcsh', 'csh', 'nu', 'xonsh', 'elvish', 'su', 'login', 'pwsh'])
const SUDO_SHELL_OPTIONS = new Set(['-i', '-s', '--login', '--shell'])
const SUDO_COMMANDS = new Set(['sudo', 'sudo-rs', 'sudoedit'])
/** ssh options that take a value (OpenSSH 9) */
const SSH_OPTIONS_WITH_VALUE = new Set('BbcDEeFIiJLlmOoPpQRSWw'.split(''))

/** How a command line relates to other hosts */
export interface CommandAnalysis {
    /** It runs sudo */
    runsSudo: boolean
    /** It runs something on another host or in a container, at least while it runs */
    remote: boolean
    /** It leaves the user in an interactive session there, after which every command runs there */
    entersSession: boolean
}

function basename (token: string): string {
    return token.substring(token.lastIndexOf('/') + 1)
}

/**
 * Words of a command line, split at blanks and shell operators. A quoted string only contributes
 * its first word: that is the command when the string is a script (`sh -c "ssh host"`,
 * `rsync -e "ssh -p 2222"`), while the words of a message (`git commit -m "fix screen"`) are not
 * commands.
 */
export function words (line: string): string[] {
    return line
        .replace(/"([^"]*)"|'([^']*)'/g, (_, double?: string, single?: string) => ` ${(double ?? single ?? '').trim().split(/\s+/)[0]} `)
        .replace(/["'\\]/g, '')
        .split(/[\s;&|()`<>]+|\$\(/)
        .filter(x => x)
}

/** Whether ssh's arguments (after `ssh`) include a remote command, which makes it non-interactive */
function sshRunsCommand (args: string[]): boolean {
    let forcedTty = false
    for (let i = 0; i < args.length; i++) {
        const arg = args[i]
        if (arg === '--') {
            return i + 2 < args.length && !forcedTty
        }
        if (arg.startsWith('-') && arg.length > 1) {
            for (let j = 1; j < arg.length; j++) {
                if (arg[j] === 't') {
                    forcedTty = true
                }
                if (SSH_OPTIONS_WITH_VALUE.has(arg[j])) {
                    if (j === arg.length - 1) {
                        i++
                    }
                    break
                }
            }
            continue
        }
        // the destination; anything after it is the remote command
        return i + 1 < args.length && !forcedTty
    }
    return false
}

/**
 * Looks at every word, not just the first one of each command: the line usually starts with the
 * shell's own prompt, and a remote command hidden in an argument (`rsync -e ssh`, `sudo ssh`)
 * should count too.
 */
export function analyzeCommandLine (line: string): CommandAnalysis {
    const tokens = words(line)
    const result: CommandAnalysis = { runsSudo: false, remote: false, entersSession: false }
    for (let i = 0; i < tokens.length; i++) {
        const name = basename(tokens[i])
        const rest = tokens.slice(i + 1)
        if (SUDO_COMMANDS.has(name)) {
            result.runsSudo = true
        }
        if (REMOTE_COMMANDS.has(name)) {
            result.remote = true
            if (name !== 'ssh' && name !== 'slogin' && name !== 'autossh' || !sshRunsCommand(rest)) {
                result.entersSession = true
            }
        } else if (name in CONTAINER_COMMANDS) {
            const subcommands = CONTAINER_COMMANDS[name]
            if (subcommands.has('') || rest.some(x => subcommands.has(x))) {
                result.remote = true
                result.entersSession = true
            }
        } else if (MULTIPLEXERS.has(name)) {
            if (!rest.some(x => MULTIPLEXER_QUERIES.has(x))) {
                result.remote = true
                result.entersSession = true
            }
        }
    }
    return result
}

/** sudo options that take a value (sudo 1.9) */
const SUDO_OPTIONS_WITH_VALUE = new Set('CDghpRrTtUuc'.split(''))

/**
 * Whether a sudo process with these arguments may be the one asking for a password on this host:
 * not when it starts a shell (which could have gone elsewhere since) or a remote command.
 */
export function isPlainSudoInvocation (args: string[]): boolean {
    if (!args.length) {
        return false // arguments unknown (the backend couldn't read them)
    }
    let i = 0
    for (; i < args.length; i++) {
        const arg = args[i]
        if (arg === '--') {
            i++
            break
        }
        if (!arg.startsWith('-') || arg === '-') {
            break
        }
        if (arg.startsWith('--')) {
            if (SUDO_SHELL_OPTIONS.has(arg)) {
                return false
            }
            continue
        }
        for (let j = 1; j < arg.length; j++) {
            if (arg[j] === 'i' || arg[j] === 's') {
                return false
            }
            if (SUDO_OPTIONS_WITH_VALUE.has(arg[j])) {
                if (j === arg.length - 1) {
                    i++
                }
                break
            }
        }
    }
    const command = args.slice(i)
    if (command.length && SHELLS.has(basename(command[0]))) {
        return false
    }
    return !analyzeCommandLine(command.join(' ')).remote
}

/** Whether a process (`command` is its name or path) is sudo */
export function isSudoProcess (command: string): boolean {
    return SUDO_COMMANDS.has(basename(command))
}

/** Whether a process may connect the terminal to another host or a container */
export function isRemoteProcess (command: string): boolean {
    const name = basename(command)
    return REMOTE_COMMANDS.has(name) || name in CONTAINER_COMMANDS || MULTIPLEXERS.has(name) || SHELLS.has(name)
}

const ALT_SCREEN_MODES = new Set(['1049', '1047', '47'])

/**
 * Whether this output switches the terminal to the alternate screen (true), back (false), or
 * neither (null): full-screen programs (editors, pagers) use it, and Enter there submits no
 * command line.
 */
export function altScreenSwitch (data: Uint8Array): boolean|null {
    let result: boolean|null = null
    for (let i = data.indexOf(0x1b); i >= 0 && i + 3 < data.length; i = data.indexOf(0x1b, i + 1)) {
        if (data[i + 1] !== 0x5b || data[i + 2] !== 0x3f) { // ESC [ ?
            continue
        }
        let j = i + 3
        let mode = ''
        while (j < data.length && j < i + 12 && (data[j] >= 0x30 && data[j] <= 0x39 || data[j] === 0x3b)) {
            mode += String.fromCharCode(data[j++])
        }
        if ((data[j] === 0x68 || data[j] === 0x6c) && mode.split(';').some(x => ALT_SCREEN_MODES.has(x))) {
            result = data[j] === 0x68 // h
        }
    }
    return result
}

/** Lines programs print when the session they opened ends */
const SESSION_CLOSED = [
    /^Connection to \S+ closed(?: by remote host)?\.$/, // OpenSSH
    /^\[mosh is exiting\.\]$/,
    /^Connection closed by foreign host\.$/, // telnet
    /^\[(?:detached|exited)(?: .*)?\]$/, // tmux
    /^\[screen is terminating\]$/,
    /^\[detached from .+\]$/, // screen
]

/**
 * Whether commands still run on the session's own host. Interactive sessions on other hosts are
 * counted as the user enters them and only uncounted by the message their client prints when they
 * end; a session left some other way (a container shell, `exit` from a multiplexer) keeps the
 * count up until the session is reconnected.
 */
export class NestingTracker {
    private depth = 0
    private lastCommand: CommandAnalysis|null = null

    /** Whether a session on another host may have been entered and is not known to have ended */
    get nested (): boolean {
        return this.depth > 0
    }

    /** A command line was submitted */
    submit (line: string): void {
        this.lastCommand = analyzeCommandLine(line)
        if (this.lastCommand.entersSession) {
            this.depth++
        }
    }

    /** A line of output ended */
    outputLine (line: string): void {
        if (this.depth > 0 && SESSION_CLOSED.some(x => x.test(line.trim()))) {
            this.depth--
        }
    }

    /** Whether a sudo prompt is the session host's: the last command line ran sudo there, directly */
    sudoRunsHere (): boolean {
        return this.depth === 0 && !!this.lastCommand?.runsSudo && !this.lastCommand.remote
    }
}
