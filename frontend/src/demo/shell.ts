/**
 * A pretend shell for the demo's terminals: line editing, history, completion and a few dozen
 * commands over the host's in-memory filesystem, so the SFTP panel and `ls` agree.
 */
import { accessLogLine, formatSize, syslogLine, type Host } from './hosts'
import type { StreamEndpoint, StreamSink } from './streams'
import { VFSError, type VNode } from './vfs'

export type ShellFlavor = 'bash'|'zsh'|'fish'|'pwsh'|'cmd'

export interface ShellOptions {
    host: Host
    flavor: ShellFlavor
    cwd?: string
    /** Printed before the first prompt */
    banner?: string
    /** Reports the working directory (the PTY's `cwd` event) */
    onCwd?: (path: string) => void
    cols?: number
    rows?: number
}

interface Job {
    input? (text: string): void
    stop (): void
    /** Printed on Ctrl+C in place of `^C` */
    summary? (): string
}

const decoder = new TextDecoder()

const c = {
    reset: '\x1b[0m',
    bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
    dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
    red: (s: string) => `\x1b[31m${s}\x1b[0m`,
    green: (s: string) => `\x1b[32m${s}\x1b[0m`,
    yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
    blue: (s: string) => `\x1b[34m${s}\x1b[0m`,
    magenta: (s: string) => `\x1b[35m${s}\x1b[0m`,
    cyan: (s: string) => `\x1b[36m${s}\x1b[0m`,
    boldBlue: (s: string) => `\x1b[1;34m${s}\x1b[0m`,
    boldGreen: (s: string) => `\x1b[1;32m${s}\x1b[0m`,
    boldCyan: (s: string) => `\x1b[1;36m${s}\x1b[0m`,
    boldRed: (s: string) => `\x1b[1;31m${s}\x1b[0m`,
}

/** Visible width, ignoring escape sequences */
function width (s: string): number {
    // eslint-disable-next-line no-control-regex -- strips escape sequences on purpose
    return s.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g, '').length
}

function pad (s: string, n: number, right = false): string {
    const fill = ' '.repeat(Math.max(0, n - width(s)))
    return right ? fill + s : s + fill
}

function modeString (node: VNode): string {
    const type = node.type === 'dir' ? 'd' : node.type === 'symlink' ? 'l' : '-'
    let out = type
    for (let shift = 6; shift >= 0; shift -= 3) {
        const bits = node.mode >> shift & 7
        out += (bits & 4 ? 'r' : '-') + (bits & 2 ? 'w' : '-') + (bits & 1 ? 'x' : '-')
    }
    if (node.mode & 0o1000) {
        out = out.slice(0, 9) + 't'
    }
    return out
}

function lsDate (mtime: number): string {
    const d = new Date(mtime)
    const month = d.toLocaleString('en-US', { month: 'short' })
    const recent = Date.now() - mtime < 180 * 86400_000
    const tail = recent ? `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : ` ${d.getFullYear()}`
    return `${month} ${String(d.getDate()).padStart(2)} ${tail.padStart(5)}`
}

/** Splits a command line on whitespace, honouring quotes */
function parseArgs (line: string): string[] {
    const out: string[] = []
    let current = ''
    let quote: string|null = null
    let any = false
    for (const ch of line) {
        if (quote) {
            if (ch === quote) {
                quote = null
            } else {
                current += ch
            }
        } else if (ch === '"' || ch === '\'') {
            quote = ch
            any = true
        } else if (/\s/.test(ch)) {
            if (current || any) {
                out.push(current)
            }
            current = ''
            any = false
        } else {
            current += ch
        }
    }
    if (current || any) {
        out.push(current)
    }
    return out
}

const PROCESSES = [
    ['root', 1, 'systemd'], ['root', 412, 'sshd: /usr/sbin/sshd -D'], ['www-data', 1022, 'nginx: worker process'],
    ['deploy', 2211, 'node /var/www/app/current/server/index.js'], ['postgres', 2290, 'postgres: 16/main: checkpointer'],
    ['root', 2304, 'containerd'], ['root', 2311, 'dockerd -H fd://'], ['deploy', 3120, '-bash'],
] as const

export class FakeShell implements StreamEndpoint {
    private host: Host
    private cwd: string
    private oldCwd: string
    private line = ''
    private cursor = 0
    private history: string[] = []
    private historyIndex = 0
    private job: Job|null = null
    private pendingEscape = ''
    private cols: number
    private rows: number
    private secretPrompt: ((value: string) => void)|null = null
    private env: Record<string, string>

    constructor (private sink: StreamSink, private options: ShellOptions) {
        this.host = options.host
        this.cwd = options.cwd && this.host.fs.exists(options.cwd) ? this.host.fs.normalize(options.cwd) : this.host.home
        this.oldCwd = this.cwd
        this.cols = options.cols ?? 80
        this.rows = options.rows ?? 24
        this.env = {
            USER: this.host.user,
            HOME: this.host.home,
            SHELL: `/bin/${options.flavor}`,
            TERM: 'xterm-256color',
            LANG: 'en_US.UTF-8',
            HOSTNAME: this.host.hostname,
            PATH: '/usr/local/bin:/usr/bin:/bin',
        }
        if (options.banner) {
            this.print(options.banner)
        }
        this.history = (this.host.fs.exists(`${this.host.home}/.bash_history`) && this.isUnix)
            ? decoder.decode(this.host.fs.read(`${this.host.home}/.bash_history`)).split('\n').filter(Boolean)
            : []
        this.historyIndex = this.history.length
        this.prompt()
    }

    private get isUnix (): boolean {
        return this.options.flavor !== 'pwsh' && this.options.flavor !== 'cmd'
    }

    // --- output ---

    private print (text: string): void {
        this.sink.write(text.replace(/\r?\n/g, '\r\n'))
    }

    private println (text = ''): void {
        this.print(text + '\n')
    }

    private displayCwd (): string {
        if (!this.isUnix) {
            return this.cwd
        }
        if (this.cwd === this.host.home) {
            return '~'
        }
        return this.cwd.startsWith(this.host.home + '/') ? '~' + this.cwd.slice(this.host.home.length) : this.cwd
    }

    private promptText (): string {
        const where = this.displayCwd()
        switch (this.options.flavor) {
            case 'pwsh':
                return `PS ${where}> `
            case 'cmd':
                return `${where}>`
            case 'zsh':
                return `${c.boldGreen('➜')}  ${c.boldCyan(where.split('/').pop() || '/')} ${this.gitBranch() ? c.boldBlue('git:(') + c.red(this.gitBranch()!) + c.boldBlue(')') + ' ' : ''}`
            case 'fish':
                return `${c.green(this.host.user)}@${this.host.hostname} ${c.green(where)}> `
            default:
                return `${c.boldGreen(`${this.host.user}@${this.host.hostname}`)}:${c.boldBlue(where)}$ `
        }
    }

    private prompt (): void {
        const url = this.isUnix ? this.cwd : '/' + this.cwd.replace(/\\/g, '/')
        // OSC 7 for the SFTP panel's starting folder, OSC 0 for the tab title
        const title = this.options.flavor === 'pwsh' ? 'PowerShell' : this.options.flavor === 'cmd' ? 'Command Prompt' : `${this.host.user}@${this.host.hostname}: ${this.displayCwd()}`
        this.sink.write(`\x1b]7;file://${this.host.hostname}${encodeURI(url)}\x07\x1b]0;${title}\x07`)
        this.options.onCwd?.(this.cwd)
        this.sink.write(this.promptText())
        this.line = ''
        this.cursor = 0
    }

    private redraw (): void {
        this.sink.write(`\r${this.promptText()}${this.line}\x1b[K`)
        const back = this.line.length - this.cursor
        if (back > 0) {
            this.sink.write(`\x1b[${back}D`)
        }
    }

    // --- input ---

    resize (cols: number, rows: number): void {
        this.cols = cols
        this.rows = rows
    }

    dispose (): void {
        this.job?.stop()
        this.job = null
    }

    input (data: Uint8Array): void {
        let text = this.pendingEscape + decoder.decode(data)
        this.pendingEscape = ''
        if (this.job) {
            if (text.includes('\x03')) {
                this.finishJob(this.job.summary?.() ?? '^C\n')
                return
            }
            this.job.input?.(text)
            return
        }
        if (this.secretPrompt) {
            for (const ch of text) {
                if (ch === '\r' || ch === '\n') {
                    const done = this.secretPrompt
                    this.secretPrompt = null
                    this.println()
                    done(this.line)
                    return
                } else if (ch === '\x03') {
                    this.secretPrompt = null
                    this.println('^C')
                    this.prompt()
                    return
                } else if (ch === '\x7f') {
                    this.line = this.line.slice(0, -1)
                } else {
                    this.line += ch
                }
            }
            return
        }
        while (text) {
            // eslint-disable-next-line no-control-regex -- parses escape sequences on purpose
            const escape = /^\x1b(\[[0-9;]*[A-Za-z~]|O[A-Za-z])/.exec(text)
            if (escape) {
                this.onEscape(escape[1])
                text = text.slice(escape[0].length)
                continue
            }
            // eslint-disable-next-line no-control-regex -- an escape sequence split across writes
            if (text === '\x1b' || /^\x1b\[[0-9;]*$/.test(text)) {
                this.pendingEscape = text
                return
            }
            const ch = text[0]
            text = text.slice(1)
            this.onChar(ch)
            if (this.job || this.secretPrompt) {
                return
            }
        }
    }

    private onEscape (seq: string): void {
        switch (seq) {
            case '[A': case 'OA':
                if (this.historyIndex > 0) {
                    this.historyIndex--
                    this.line = this.history[this.historyIndex]
                    this.cursor = this.line.length
                    this.redraw()
                }
                break
            case '[B': case 'OB':
                if (this.historyIndex < this.history.length) {
                    this.historyIndex++
                    this.line = this.history[this.historyIndex] ?? ''
                    this.cursor = this.line.length
                    this.redraw()
                }
                break
            case '[C': case 'OC':
                if (this.cursor < this.line.length) {
                    this.cursor++
                    this.sink.write('\x1b[C')
                }
                break
            case '[D': case 'OD':
                if (this.cursor > 0) {
                    this.cursor--
                    this.sink.write('\x1b[D')
                }
                break
            case '[H': case 'OH': case '[1~':
                this.cursor = 0
                this.redraw()
                break
            case '[F': case 'OF': case '[4~':
                this.cursor = this.line.length
                this.redraw()
                break
            case '[3~':
                if (this.cursor < this.line.length) {
                    this.line = this.line.slice(0, this.cursor) + this.line.slice(this.cursor + 1)
                    this.redraw()
                }
                break
        }
    }

    private onChar (ch: string): void {
        switch (ch) {
            case '\r': case '\n': {
                const line = this.line
                this.println()
                if (line.trim()) {
                    this.history.push(line)
                }
                this.historyIndex = this.history.length
                this.execute(line)
                return
            }
            case '\x7f': case '\b':
                if (this.cursor > 0) {
                    this.line = this.line.slice(0, this.cursor - 1) + this.line.slice(this.cursor)
                    this.cursor--
                    this.redraw()
                }
                return
            case '\x03':
                this.println('^C')
                this.prompt()
                return
            case '\x04':
                if (!this.line) {
                    this.exit()
                }
                return
            case '\x0c':
                this.sink.write('\x1b[H\x1b[2J')
                this.redraw()
                return
            case '\x01':
                this.cursor = 0
                this.redraw()
                return
            case '\x05':
                this.cursor = this.line.length
                this.redraw()
                return
            case '\x15':
                this.line = this.line.slice(this.cursor)
                this.cursor = 0
                this.redraw()
                return
            case '\x17': {
                const before = this.line.slice(0, this.cursor).replace(/\S+\s*$/, '')
                this.line = before + this.line.slice(this.cursor)
                this.cursor = before.length
                this.redraw()
                return
            }
            case '\t':
                this.complete()
                return
        }
        if (ch < ' ') {
            return
        }
        this.line = this.line.slice(0, this.cursor) + ch + this.line.slice(this.cursor)
        this.cursor++
        if (this.cursor === this.line.length) {
            this.sink.write(ch)
        } else {
            this.redraw()
        }
    }

    private complete (): void {
        const before = this.line.slice(0, this.cursor)
        const word = /(\S*)$/.exec(before)![1]
        const sep = this.isUnix ? '/' : '\\'
        const slash = Math.max(word.lastIndexOf('/'), word.lastIndexOf('\\'))
        const dirPart = slash >= 0 ? word.slice(0, slash + 1) : ''
        const prefix = word.slice(slash + 1)
        let entries: [string, VNode][]
        try {
            entries = this.host.fs.list(this.resolve(dirPart || '.'))
        } catch {
            return
        }
        const matches = entries.filter(([name]) => name.startsWith(prefix) && (prefix.startsWith('.') || !name.startsWith('.')))
        if (!matches.length) {
            return
        }
        if (matches.length === 1) {
            const [name, node] = matches[0]
            const insert = name.slice(prefix.length) + (node.type === 'dir' ? sep : ' ')
            this.line = before + insert + this.line.slice(this.cursor)
            this.cursor += insert.length
            this.redraw()
            return
        }
        let common = matches[0][0]
        for (const [name] of matches) {
            while (!name.startsWith(common)) {
                common = common.slice(0, -1)
            }
        }
        if (common.length > prefix.length) {
            const insert = common.slice(prefix.length)
            this.line = before + insert + this.line.slice(this.cursor)
            this.cursor += insert.length
            this.redraw()
            return
        }
        this.println()
        this.println(this.columns(matches.map(([name, node]) => this.colorName(name, node))))
        this.redraw()
    }

    // --- execution ---

    private resolve (path: string): string {
        if (!path || path === '~') {
            return this.host.home
        }
        if (path.startsWith('~/')) {
            return this.host.fs.join(this.host.home, path.slice(2))
        }
        if (path.startsWith('/') || /^[a-z]:/i.test(path)) {
            return this.host.fs.normalize(path)
        }
        return this.host.fs.join(this.cwd, path)
    }

    private exit (): void {
        this.println(this.isUnix ? 'logout' : '')
        this.sink.exit(0)
    }

    private runJob (job: Job): void {
        this.job = job
    }

    private finishJob (message = ''): void {
        this.job?.stop()
        this.job = null
        if (message) {
            this.print(message)
        }
        this.prompt()
    }

    private gitBranch (): string|null {
        const parts = this.host.fs.split(this.cwd)
        for (let i = parts.length; i > 0; i--) {
            if (this.host.fs.exists(this.host.fs.format([...parts.slice(0, i), '.git', 'HEAD']))) {
                return 'main'
            }
        }
        return null
    }

    private expand (arg: string): string {
        return arg.replace(/\$(\w+)|\$\{(\w+)\}/g, (_, a, b) => this.env[a ?? b] ?? '')
    }

    private execute (line: string): void {
        const trimmed = line.trim()
        if (!trimmed || trimmed.startsWith('#')) {
            this.prompt()
            return
        }
        const [rawCommand, ...rawArgs] = parseArgs(trimmed)
        const args = rawArgs.map(a => this.expand(a))
        const command = this.isUnix ? rawCommand : rawCommand.toLowerCase()
        try {
            const result = this.run(command, args, trimmed)
            if (result !== 'async') {
                this.prompt()
            }
        } catch (error) {
            const message = error instanceof VFSError ? error.message.replace(/: .*$/, '') : String((error as Error)?.message ?? error)
            this.println(this.isUnix ? `${rawCommand}: ${args.find(a => !a.startsWith('-')) ?? ''}: ${message}` : c.red(`${rawCommand}: ${message}`))
            this.prompt()
        }
    }

    private notFound (command: string): void {
        if (this.options.flavor === 'pwsh') {
            this.println(c.red(`${command}: The term '${command}' is not recognized as a name of a cmdlet, function, script file, or executable program.`))
        } else if (this.options.flavor === 'cmd') {
            this.println(`'${command}' is not recognized as an internal or external command,\noperable program or batch file.`)
        } else if (this.options.flavor === 'zsh') {
            this.println(`zsh: command not found: ${command}`)
        } else {
            this.println(`${this.options.flavor === 'fish' ? 'fish: Unknown command' : 'bash'}: ${command}${this.options.flavor === 'fish' ? '' : ': command not found'}`)
        }
    }

    /** Returns `'async'` when a job took over the terminal */
    private run (command: string, args: string[], line: string): 'async'|void {
        const flags = args.filter(a => /^-\w/.test(a)).join('')
        const paths = args.filter(a => !a.startsWith('-'))
        switch (command) {
            case 'help':
                this.println(c.bold('Tabby demo shell') + ' - a pretend shell over an in-memory filesystem.\n')
                this.println('  ls [-la]   cd   pwd   cat   head   tail [-f]   mkdir   touch   rm   mv   cp   tree')
                this.println('  echo   env   whoami   id   hostname   uname [-a]   date   uptime   history   clear   exit')
                this.println('  top / htop   ping   ps   df [-h]   free [-h]   ip a   neofetch   git   docker   systemctl   sudo   curl\n')
                this.println(c.dim('Files you change here are visible in the SFTP panel, and the other way round.'))
                return
            case 'clear': case 'cls': case 'clear-host':
                this.sink.write('\x1b[H\x1b[2J\x1b[3J')
                return
            case 'exit': case 'logout':
                this.exit()
                return 'async'
            case 'pwd': case 'get-location':
                this.println(this.cwd)
                return
            case 'cd': case 'chdir': case 'set-location': {
                let target = paths[0]
                if (target === '-') {
                    target = this.oldCwd
                    this.println(target)
                }
                if (!target && !this.isUnix) {
                    this.println(this.cwd)
                    return
                }
                const resolved = this.resolve(target ?? '~')
                const node = this.host.fs.get(resolved)
                if (node.type !== 'dir') {
                    throw new VFSError('notADirectory', 'Not a directory')
                }
                this.oldCwd = this.cwd
                this.cwd = resolved
                return
            }
            case 'ls': case 'dir': case 'get-childitem': case 'gci': case 'll': case 'la':
                this.ls(paths, command === 'll' ? flags + 'la' : command === 'la' ? flags + 'a' : flags, command)
                return
            case 'tree':
                this.tree(this.resolve(paths[0] ?? '.'), '', 0)
                return
            case 'cat': case 'type': case 'get-content': case 'gc': case 'less': case 'more': case 'bat':
                for (const path of paths) {
                    this.print(this.readText(this.resolve(path)))
                }
                return
            case 'head': case 'tail': {
                if (command === 'tail' && args.includes('-f')) {
                    return this.tailFollow(this.resolve(paths[0] ?? this.host.logFile ?? '/var/log/syslog'))
                }
                const nIndex = args.indexOf('-n')
                const count = nIndex >= 0 ? parseInt(args[nIndex + 1]) || 10 : 10
                const files = paths.filter((_, i) => nIndex < 0 || args.indexOf(paths[i]) !== nIndex + 1)
                const lines = this.readText(this.resolve(files[0] ?? '')).replace(/\n$/, '').split('\n')
                this.println((command === 'head' ? lines.slice(0, count) : lines.slice(-count)).join('\n'))
                return
            }
            case 'mkdir': case 'md':
                for (const path of paths) {
                    this.host.fs.mkdir(this.resolve(path), flags.includes('p'))
                }
                return
            case 'touch': case 'new-item': case 'ni':
                for (const path of paths) {
                    const resolved = this.resolve(path)
                    if (this.host.fs.exists(resolved)) {
                        this.host.fs.get(resolved).mtime = Date.now()
                    } else {
                        this.host.fs.write(resolved, new Uint8Array(0))
                    }
                }
                return
            case 'rm': case 'del': case 'remove-item': case 'rmdir': case 'rd':
                for (const path of paths) {
                    this.host.fs.remove(this.resolve(path), flags.includes('r') || command === 'rmdir' || command === 'remove-item')
                }
                return
            case 'mv': case 'move': case 'move-item':
                this.host.fs.rename(this.resolve(paths[0]), this.targetPath(paths[0], paths[1]))
                return
            case 'cp': case 'copy': case 'copy-item':
                this.host.fs.write(this.targetPath(paths[0], paths[1]), this.host.fs.read(this.resolve(paths[0])))
                return
            case 'echo': case 'write-output': case 'write-host': {
                const text = line.replace(/^\S+\s*/, '').replace(/^(["'])(.*)\1$/, '$2')
                const redirect = /^(.*?)\s*(>>?)\s*(\S+)$/.exec(text)
                if (redirect) {
                    this.host.fs.write(this.resolve(redirect[3]), new TextEncoder().encode(this.expand(redirect[1]).replace(/^(["'])(.*)\1$/, '$2') + '\n'), { append: redirect[2] === '>>' })
                } else {
                    this.println(this.expand(text))
                }
                return
            }
            case 'env': case 'printenv': case 'set':
                this.println(Object.entries(this.env).map(([k, v]) => `${k}=${v}`).join('\n'))
                return
            case 'export': {
                const [k, v] = (paths[0] ?? '').split('=')
                if (k) {
                    this.env[k] = v ?? ''
                }
                return
            }
            case 'whoami':
                this.println(this.isUnix ? this.host.user : `${this.host.hostname.toLowerCase()}\\${this.host.user}`)
                return
            case 'id':
                this.println(`uid=${this.host.uid}(${this.host.user}) gid=${this.host.uid}(${this.host.user}) groups=${this.host.uid}(${this.host.user}),27(sudo),998(docker)`)
                return
            case 'hostname':
                this.println(this.host.hostname)
                return
            case 'uname':
                this.println(flags.includes('a')
                    ? `Linux ${this.host.hostname} ${this.host.kernel} #52-Ubuntu SMP PREEMPT_DYNAMIC ${this.host.arch} GNU/Linux`
                    : 'Linux')
                return
            case 'date': case 'get-date':
                this.println(new Date().toString())
                return
            case 'uptime':
                this.println(` ${new Date().toTimeString().slice(0, 8)} up 23 days,  4:12,  1 user,  load average: 0.42, 0.37, 0.31`)
                return
            case 'history':
                this.println(this.history.map((h, i) => `${String(i + 1).padStart(5)}  ${h}`).join('\n'))
                return
            case 'ps':
                this.println('USER         PID %CPU %MEM    VSZ   RSS TTY      STAT START   TIME COMMAND')
                for (const [user, pid, cmd] of PROCESSES) {
                    this.println(`${user.padEnd(10)} ${String(pid).padStart(5)}  ${(Math.random() * 3).toFixed(1)}  ${(Math.random() * 5).toFixed(1)} ${String(10000 + pid * 37).padStart(6)} ${String(3000 + pid * 11).padStart(5)} ?        Ss   Nov20   0:${String(pid % 60).padStart(2, '0')} ${cmd}`)
                }
                return
            case 'df':
                this.println('Filesystem      Size  Used Avail Use% Mounted on')
                this.println('/dev/root        79G   48G   31G  61% /')
                this.println('tmpfs           3.9G     0  3.9G   0% /dev/shm')
                this.println('/dev/sda15      105M  6.1M   99M   6% /boot/efi')
                this.println('/dev/sdb1       492G  301G  166G  65% /srv')
                return
            case 'free':
                this.println('               total        used        free      shared  buff/cache   available')
                this.println('Mem:           7.8Gi       3.6Gi       1.1Gi        12Mi       3.1Gi       3.9Gi')
                this.println('Swap:          2.0Gi          0B       2.0Gi')
                return
            case 'ip': case 'ifconfig': case 'ipconfig':
                if (!this.isUnix) {
                    this.println('\nWindows IP Configuration\n\nEthernet adapter Ethernet:\n\n   IPv4 Address. . . . . . . . . . . : ' + this.host.ip + '\n   Subnet Mask . . . . . . . . . . . : 255.255.255.0\n   Default Gateway . . . . . . . . . : 192.168.1.1\n')
                    return
                }
                this.println('1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536 qdisc noqueue state UNKNOWN\n    inet 127.0.0.1/8 scope host lo')
                this.println(`2: eth0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc fq_codel state UP\n    link/ether 52:54:00:12:34:56 brd ff:ff:ff:ff:ff:ff\n    inet ${this.host.ip}/24 brd ${this.host.ip.replace(/\d+$/, '255')} scope global eth0`)
                return
            case 'neofetch': case 'fastfetch':
                this.neofetch()
                return
            case 'git':
                this.git(args)
                return
            case 'docker':
                if (args[0] === 'ps') {
                    this.println('CONTAINER ID   IMAGE                       COMMAND                  CREATED       STATUS                 PORTS                    NAMES')
                    this.println('3f2a91c0d8e1   grafana/grafana:11.4.0      "/run.sh"                3 days ago    Up 3 days              0.0.0.0:3000->3000/tcp   grafana')
                    this.println('a81be4f29c3d   prom/prometheus:v3.0.1      "/bin/prometheus --c…"   3 days ago    Up 3 days              0.0.0.0:9090->9090/tcp   prometheus')
                    this.println('c04d7e52a9b6   redis:7.4-alpine            "docker-entrypoint.s…"   12 days ago   Up 12 days (healthy)   6379/tcp                 redis')
                } else {
                    this.println('Usage:  docker [OPTIONS] COMMAND\n\nTry: docker ps')
                }
                return
            case 'systemctl': {
                const unit = paths[1] ?? 'nginx'
                this.println(`${c.green('●')} ${unit}.service - ${unit === 'nginx' ? 'A high performance web server and a reverse proxy server' : unit}`)
                this.println(`     Loaded: loaded (/usr/lib/systemd/system/${unit}.service; enabled; preset: enabled)`)
                this.println(`     Active: ${c.boldGreen('active (running)')} since ${new Date(Date.now() - 23 * 86400_000).toUTCString()}; 3 weeks 2 days ago`)
                this.println('   Main PID: 1022 (' + unit + ')\n      Tasks: 5 (limit: 9387)\n     Memory: 18.4M (peak: 41.2M)')
                return
            }
            case 'sudo':
                if (!args.length) {
                    this.println('usage: sudo command')
                    return
                }
                this.print(`[sudo] password for ${this.host.user}: `)
                this.secretPrompt = () => {
                    this.execute(args.join(' '))
                }
                return 'async'
            case 'top': case 'htop': case 'btop':
                return this.top()
            case 'ping':
                return this.ping(paths[0] ?? 'example.com')
            case 'watch':
                return this.watch(args.join(' '))
            case 'curl': case 'wget': case 'invoke-webrequest':
                this.println(paths[0]?.includes('healthz') ? '{"status":"ok","uptime":1987211}' : '<!doctype html><html><head><title>App</title></head><body><div id="root"></div></body></html>')
                return
            case 'vim': case 'vi': case 'nano': case 'emacs': case 'code': case 'notepad':
                this.println(c.yellow(`${command}: editors are not part of the demo. Edit files from the SFTP panel instead.`))
                return
            case 'ssh': case 'telnet': case 'mosh':
                this.println(c.yellow('Open a profile from the profile list (or the sidebar) to connect in a new tab.'))
                return
            case 'wc': {
                const text = this.readText(this.resolve(paths[0] ?? ''))
                this.println(`${String(text.split('\n').length - 1).padStart(4)} ${String(text.split(/\s+/).filter(Boolean).length).padStart(5)} ${String(text.length).padStart(6)} ${paths[0]}`)
                return
            }
            case 'du': {
                const total = this.du(this.resolve(paths[0] ?? '.'))
                this.println(`${formatSize(total)}\t${paths[0] ?? '.'}`)
                return
            }
            case 'true': case ':':
                return
            default:
                this.notFound(command)
        }
    }

    private targetPath (source: string, target: string): string {
        const resolved = this.resolve(target)
        if (this.host.fs.exists(resolved) && this.host.fs.get(resolved).type === 'dir') {
            return this.host.fs.join(resolved, this.host.fs.split(source).pop()!)
        }
        return resolved
    }

    private readText (path: string): string {
        const node = this.host.fs.get(path)
        if (node.type === 'dir') {
            throw new VFSError('isADirectory', 'Is a directory')
        }
        if (!node.data) {
            return c.dim(`(${formatSize(node.size ?? 0)} of binary data)`) + '\n'
        }
        return decoder.decode(node.data)
    }

    private du (path: string): number {
        const node = this.host.fs.get(path)
        if (node.type !== 'dir') {
            return this.host.fs.sizeOf(node)
        }
        return this.host.fs.list(path).reduce((sum, [name]) => sum + this.du(this.host.fs.join(path, name)), 4096)
    }

    private colorName (name: string, node: VNode): string {
        if (!this.isUnix) {
            return name
        }
        if (node.type === 'dir') {
            return c.boldBlue(name)
        }
        if (node.type === 'symlink') {
            return c.boldCyan(name)
        }
        if (/\.(gz|zst|tar|zip|xz|iso|dmg)$/.test(name)) {
            return c.boldRed(name)
        }
        if (/\.(png|jpe?g|svg|gif)$/.test(name)) {
            return c.magenta(name)
        }
        if (node.mode & 0o111) {
            return c.boldGreen(name)
        }
        return name
    }

    private columns (items: string[]): string {
        if (!items.length) {
            return ''
        }
        const colWidth = Math.max(...items.map(width)) + 2
        const perRow = Math.max(1, Math.floor(this.cols / colWidth))
        const rows = Math.ceil(items.length / perRow)
        const out: string[] = []
        for (let r = 0; r < rows; r++) {
            let line = ''
            for (let col = 0; col < perRow; col++) {
                const item = items[col * rows + r]
                if (item) {
                    line += pad(item, colWidth)
                }
            }
            out.push(line.trimEnd())
        }
        return out.join('\n')
    }

    private ls (paths: string[], flags: string, command: string): void {
        const targets = paths.length ? paths : ['.']
        for (const target of targets) {
            const resolved = this.resolve(target)
            const node = this.host.fs.get(resolved)
            let entries: [string, VNode][] = node.type === 'dir' ? this.host.fs.list(resolved) : [[target, node]]
            if (!flags.includes('a') && this.isUnix) {
                entries = entries.filter(([name]) => !name.startsWith('.'))
            }
            if (targets.length > 1) {
                this.println(`${target}:`)
            }
            if (!this.isUnix || command === 'get-childitem' || command === 'gci') {
                this.windowsListing(resolved, entries)
                continue
            }
            if (!flags.includes('l')) {
                this.println(this.columns(entries.map(([name, n]) => this.colorName(name, n))))
                continue
            }
            const sizeOf = (n: VNode) => flags.includes('h') ? formatSize(this.host.fs.sizeOf(n)) : String(this.host.fs.sizeOf(n))
            const sizeWidth = Math.max(0, ...entries.map(([, n]) => sizeOf(n).length))
            const total = entries.reduce((sum, [, n]) => sum + Math.ceil(this.host.fs.sizeOf(n) / 4096) * 4, 0)
            this.println(`total ${total}`)
            for (const [name, n] of entries) {
                const link = n.type === 'symlink' ? ` -> ${n.target}` : ''
                this.println(`${modeString(n)} 1 ${n.user.padEnd(8)} ${n.group.padEnd(8)} ${sizeOf(n).padStart(sizeWidth)} ${lsDate(n.mtime)} ${this.colorName(name, n)}${link}`)
            }
        }
    }

    private windowsListing (path: string, entries: [string, VNode][]): void {
        const date = (n: VNode) => {
            const d = new Date(n.mtime)
            return `${d.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' })}  ${d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}`
        }
        if (this.options.flavor === 'cmd') {
            this.println(` Volume in drive C is Windows\n Volume Serial Number is 6A2F-91C4\n\n Directory of ${path}\n`)
            for (const [name, n] of entries) {
                this.println(`${date(n)}    ${n.type === 'dir' ? '<DIR>         ' : String(this.host.fs.sizeOf(n)).padStart(14)} ${name}`)
            }
            const files = entries.filter(([, n]) => n.type !== 'dir')
            this.println(`${String(files.length).padStart(16)} File(s) ${String(files.reduce((s, [, n]) => s + this.host.fs.sizeOf(n), 0)).padStart(14)} bytes`)
            return
        }
        this.println(`\n    Directory: ${path}\n`)
        this.println(c.green('Mode                 LastWriteTime         Length Name'))
        this.println(c.green('----                 -------------         ------ ----'))
        for (const [name, n] of entries) {
            const mode = n.type === 'dir' ? 'd----' : '-a---'
            this.println(`${mode}          ${date(n).padStart(20)} ${n.type === 'dir' ? ''.padStart(14) : String(this.host.fs.sizeOf(n)).padStart(14)} ${n.type === 'dir' ? c.boldBlue(name) : name}`)
        }
        this.println()
    }

    private tree (path: string, indent: string, depth: number): void {
        if (depth === 0) {
            this.println(c.boldBlue(path))
        }
        if (depth > 3) {
            return
        }
        const entries = this.host.fs.list(path).filter(([name]) => !name.startsWith('.'))
        entries.forEach(([name, node], i) => {
            const last = i === entries.length - 1
            this.println(`${indent}${last ? '└── ' : '├── '}${this.colorName(name, node)}`)
            if (node.type === 'dir') {
                this.tree(this.host.fs.join(path, name), indent + (last ? '    ' : '│   '), depth + 1)
            }
        })
    }

    private neofetch (): void {
        const logo = [
            '            .-/+oossssoo+/-.',
            '        `:+ssssssssssssssssss+:`',
            '      -+ssssssssssssssssssyyssss+-',
            '    .ossssssssssssssssssdMMMNysssso.',
            '   /ssssssssssshdmmNNmmyNMMMMhssssss/',
            '  +ssssssssshmydMMMMMMMNddddyssssssss+',
            ' /sssssssshNMMMyhhyyyyhmNMMMNhssssssss/',
            '.ssssssssdMMMNhsssssssssshNMMMdssssssss.',
            '+sssshhhyNMMNyssssssssssssyNMMMysssssss+',
            'ossyNMMMNyMMhsssssssssssssshmmmhssssssso',
            '+sssshhhyNMMNyssssssssssssyNMMMysssssss+',
            '.ssssssssdMMMNhsssssssssshNMMMdssssssss.',
            ' /sssssssshNMMMyhhyyyyhdNMMMNhssssssss/',
            '  +sssssssssdmydMMMMMMMMddddyssssssss+',
            '   /ssssssssssshdmNNNNmyNMMMMhssssss/',
            '    .ossssssssssssssssssdMMMNysssso.',
            '      -+sssssssssssssssssyyyssss+-',
        ]
        const info = [
            c.boldRed(`${this.host.user}@${this.host.hostname}`),
            '-'.repeat(this.host.user.length + this.host.hostname.length + 1),
            `${c.boldRed('OS')}: ${this.host.pretty || 'Linux'} ${this.host.arch}`,
            `${c.boldRed('Kernel')}: ${this.host.kernel}`,
            `${c.boldRed('Uptime')}: 23 days, 4 hours, 12 mins`,
            `${c.boldRed('Packages')}: 1734 (dpkg), 12 (snap)`,
            `${c.boldRed('Shell')}: ${this.options.flavor} 5.2.21`,
            `${c.boldRed('Terminal')}: Tabby`,
            `${c.boldRed('CPU')}: AMD EPYC 7B13 (4) @ 3.049GHz`,
            `${c.boldRed('Memory')}: 3712MiB / 7958MiB`,
            '',
            [41, 42, 43, 44, 45, 46, 47].map(n => `\x1b[${n}m   `).join('') + c.reset,
        ]
        for (let i = 0; i < logo.length; i++) {
            this.println(`\x1b[31m${logo[i].padEnd(42)}${c.reset}${info[i] ?? ''}`)
        }
    }

    private git (args: string[]): void {
        if (!this.gitBranch()) {
            this.println('fatal: not a git repository (or any of the parent directories): .git')
            return
        }
        switch (args[0]) {
            case 'status':
                this.println('On branch main\nYour branch is up to date with \'origin/main\'.\n')
                this.println('Changes not staged for commit:\n  (use "git add <file>..." to update what will be committed)')
                this.println(`\t${c.red('modified:   src/main.ts')}`)
                this.println(`\nUntracked files:\n  (use "git add <file>..." to include in what will be committed)\n\t${c.red('notes.txt')}\n`)
                return
            case 'log':
                for (const [hash, msg, age] of [['b5b1ab9', 'Wait for the pty test\'s child to exec sleep', '2 hours'], ['18f8297', 'Fix two flaky tests on CI', '5 hours'], ['2213cf9', 'Move the translated READMEs into docs/', '1 day'], ['33edfed', 'Publish the Tabby Web image from this repository', '2 days']]) {
                    this.println(`${c.yellow(hash)} ${msg} ${c.green(`(${age} ago)`)}`)
                }
                return
            case 'branch':
                this.println(`* ${c.green('main')}\n  feat/demo-mode\n  fix/sftp-resume`)
                return
            default:
                this.println('usage: git [status | log | branch]')
        }
    }

    // --- jobs ---

    private tailFollow (path: string): 'async' {
        const lines = this.readText(path).replace(/\n$/, '').split('\n')
        this.println(lines.slice(-10).join('\n'))
        let timer: ReturnType<typeof setTimeout>
        const next = () => {
            const line = path.includes('nginx') ? accessLogLine() : syslogLine(this.host.hostname)
            this.println(line)
            timer = setTimeout(next, 250 + Math.random() * 1500)
        }
        timer = setTimeout(next, 600)
        this.runJob({ stop: () => clearTimeout(timer) })
        return 'async'
    }

    private ping (target: string): 'async' {
        const ip = /^\d/.test(target) ? target : `93.184.215.${(target.length * 7) % 250}`
        this.println(`PING ${target} (${ip}) 56(84) bytes of data.`)
        let seq = 0
        const times: number[] = []
        const timer = setInterval(() => {
            seq++
            const time = 8 + Math.random() * 14
            times.push(time)
            this.println(`64 bytes from ${ip}: icmp_seq=${seq} ttl=56 time=${time.toFixed(1)} ms`)
        }, 1000)
        this.runJob({
            stop: () => clearInterval(timer),
            summary: () => {
                const avg = times.reduce((a, b) => a + b, 0) / Math.max(1, times.length)
                const min = times.length ? Math.min(...times) : 0
                const max = times.length ? Math.max(...times) : 0
                return `^C\n--- ${target} ping statistics ---\n${seq} packets transmitted, ${seq} received, 0% packet loss\nrtt min/avg/max = ${min.toFixed(1)}/${avg.toFixed(1)}/${max.toFixed(1)} ms\n`
            },
        })
        return 'async'
    }

    private watch (command: string): 'async' {
        const draw = () => {
            this.sink.write('\x1b[H\x1b[2J')
            this.println(`Every 2.0s: ${command}${' '.repeat(Math.max(1, this.cols - command.length - 45))}${this.host.hostname}: ${new Date().toTimeString().slice(0, 8)}\n`)
            this.run(command.split(' ')[0], command.split(' ').slice(1), command)
        }
        this.sink.write('\x1b[?1049h')
        draw()
        const timer = setInterval(draw, 2000)
        this.runJob({
            stop: () => {
                clearInterval(timer)
                this.sink.write('\x1b[?1049l')
            },
        })
        return 'async'
    }

    private top (): 'async' {
        const procs = [
            ['2211', 'deploy', 'node'], ['1022', 'www-data', 'nginx'], ['2290', 'postgres', 'postgres'], ['2311', 'root', 'dockerd'],
            ['2304', 'root', 'containerd'], ['412', 'root', 'sshd'], ['1', 'root', 'systemd'], ['3120', this.host.user, 'bash'],
            ['781', 'root', 'systemd-journal'], ['902', 'systemd+', 'systemd-resolve'], ['1204', 'root', 'cron'], ['1290', 'syslog', 'rsyslogd'],
        ]
        const bar = (pct: number, w: number) => {
            const filled = Math.round(pct / 100 * w)
            return '[' + c.green('|'.repeat(Math.max(0, filled - 3))) + c.red('|'.repeat(Math.min(3, filled))) + ' '.repeat(w - filled) + `${pct.toFixed(1)}%]`.padStart(7)
        }
        const draw = () => {
            const w = Math.max(20, Math.floor(this.cols / 2) - 12)
            let out = '\x1b[H\x1b[2J'
            for (let cpu = 0; cpu < 4; cpu++) {
                out += `  ${cpu} ${bar(Math.random() * 60 + 2, w)}\r\n`
            }
            out += `  Mem${bar(47, w - 2)}   Tasks: 213, 412 thr; 2 running\r\n`
            out += `  Swp${bar(0, w - 2)}   Load average: 0.42 0.37 0.31\r\n\r\n`
            out += '\x1b[30;42m    PID USER       PRI  NI  VIRT   RES   SHR S  CPU% MEM%   TIME+  Command' + ' '.repeat(Math.max(0, this.cols - 77)) + '\x1b[0m\r\n'
            const rows = procs.map(([pid, user, cmd]) => ({ pid, user, cmd, cpu: Math.random() * (cmd === 'node' ? 30 : 6), mem: Math.random() * 4 }))
                .sort((a, b) => b.cpu - a.cpu)
            for (const p of rows.slice(0, Math.max(1, this.rows - 9))) {
                out += `${p.pid.padStart(7)} ${p.user.padEnd(10)}  20   0  ${(Math.random() * 900 + 100).toFixed(0).padStart(4)}M ${(Math.random() * 200 + 10).toFixed(0).padStart(4)}M  ${(Math.random() * 40 + 5).toFixed(0).padStart(3)}M S ${p.cpu.toFixed(1).padStart(5)} ${p.mem.toFixed(1).padStart(4)}  ${Math.floor(Math.random() * 90)}:${String(Math.floor(Math.random() * 60)).padStart(2, '0')}.${Math.floor(Math.random() * 99)}  ${c.boldBlue(p.cmd)}\r\n`
            }
            out += `\x1b[${this.rows};1H\x1b[30;46mF1\x1b[0mHelp  \x1b[30;46mF10\x1b[0mQuit  ${c.dim('(q or Ctrl+C to quit)')}`
            this.sink.write(out)
        }
        this.sink.write('\x1b[?1049h\x1b[?25l')
        draw()
        const timer = setInterval(draw, 1500)
        this.runJob({
            input: text => {
                if (text.includes('q') || text.includes('\x1b[21~')) {
                    this.finishJob()
                }
            },
            stop: () => {
                clearInterval(timer)
                this.sink.write('\x1b[?25h\x1b[?1049l')
            },
        })
        return 'async'
    }
}
