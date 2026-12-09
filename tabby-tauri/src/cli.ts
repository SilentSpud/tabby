/**
 * Turns command lines and `tabby://` URLs into the yargs-style `argv` object Tabby's
 * `CLIHandler`s expect (`{ _: [command], ...options }`). The app shell already parses argv in
 * Rust (src-tauri `cli.rs`); this TS port is the fallback for raw command lines and is used by
 * tests and non-Tauri hosts.
 */
import { parse as parseShellCommand } from 'shell-quote'

type OptionType = 'string'|'number'|'boolean'|'array'

interface CommandSpec {
    name: string
    aliases?: string[]
    /** Positional parameters in order; a trailing `...` one takes the rest */
    positionals: { name: string, type: OptionType, variadic?: boolean, required?: boolean }[]
    options?: Record<string, { type: OptionType, alias?: string }>
    defaults?: (cwd: string) => Record<string, any>
}

const COMMANDS: CommandSpec[] = [
    {
        name: 'open',
        positionals: [{ name: 'directory', type: 'string' }],
        defaults: cwd => ({ directory: cwd }),
    },
    {
        name: 'run',
        aliases: ['/k'],
        positionals: [{ name: 'command', type: 'array', variadic: true }],
    },
    {
        name: 'profile',
        positionals: [{ name: 'profileName', type: 'string' }],
    },
    {
        name: 'paste',
        positionals: [{ name: 'text', type: 'string' }],
        options: { escape: { type: 'boolean', alias: 'e' } },
    },
    {
        name: 'recent',
        positionals: [{ name: 'index', type: 'number' }],
        options: { profileNumber: { type: 'number' } },
    },
    {
        name: 'quickConnect',
        positionals: [{ name: 'providerId', type: 'string', required: true }, { name: 'query', type: 'string', required: true }],
    },
]

const GLOBAL_OPTIONS: Record<string, { type: OptionType, alias?: string }> = {
    debug: { type: 'boolean', alias: 'd' },
    hidden: { type: 'boolean' },
}

export interface CLIArgv {
    _: (string|number)[]
    [key: string]: any
}

function coerce (value: string, type: OptionType): any {
    switch (type) {
        case 'number': {
            const n = Number(value)
            return isNaN(n) ? value : n
        }
        case 'boolean':
            return value === '' || value === 'true'
        case 'array':
            return parseShellCommand(value).filter(item => typeof item === 'string')
        default:
            return value
    }
}

function findCommand (name: string|undefined): CommandSpec|undefined {
    if (!name) {
        return undefined
    }
    const lower = name.toLowerCase()
    return COMMANDS.find(c => c.name.toLowerCase() === lower || c.aliases?.includes(name))
}

/** `recent N` from the jump list fills `index`; the handler reads `profileNumber` */
function finish (argv: CLIArgv): CLIArgv {
    if (argv._[0] === 'recent' && argv.profileNumber === undefined && typeof argv.index === 'number') {
        argv.profileNumber = argv.index
    }
    return argv
}

/**
 * Parses command-line arguments (without the executable) like the Electron build's yargs setup.
 */
export function parseTabbyArgs (args: string[], cwd: string): CLIArgv {
    const argv: CLIArgv = { _: [] }
    const positionals: string[] = []
    let command: CommandSpec|undefined
    let rest = false

    const optionSpecs = (): Record<string, { type: OptionType, alias?: string }> => ({ ...GLOBAL_OPTIONS, ...command?.options ?? {} })

    for (let i = 0; i < args.length; i++) {
        const arg = args[i]
        if (!rest && !command && !positionals.length) {
            const spec = findCommand(arg)
            if (spec) {
                command = spec
                argv._.push(spec.name)
                continue
            }
        }
        if (!rest && command?.positionals.some(p => p.variadic) && positionals.length >= command.positionals.length - 1) {
            // everything after a variadic positional's start belongs to it, flags included
            positionals.push(arg)
            continue
        }
        if (!rest && arg === '--') {
            rest = true
            continue
        }
        if (!rest && arg.startsWith('-') && arg.length > 1) {
            const body = arg.replace(/^--?/, '')
            const eq = body.indexOf('=')
            const rawKey = eq === -1 ? body : body.substring(0, eq)
            const inlineValue = eq === -1 ? undefined : body.substring(eq + 1)
            const negated = rawKey.startsWith('no-')
            const key = negated ? rawKey.substring(3) : rawKey
            const specs = optionSpecs()
            const name = Object.keys(specs).find(k => k === key || specs[k].alias === key) ?? key
            const type = specs[name]?.type ?? (inlineValue !== undefined ? 'string' : 'boolean')
            let value: any
            if (type === 'boolean') {
                value = negated ? false : inlineValue === undefined ? true : coerce(inlineValue, 'boolean')
            } else if (inlineValue !== undefined) {
                value = coerce(inlineValue, type)
            } else if (i + 1 < args.length) {
                value = coerce(args[++i], type)
            } else {
                value = ''
            }
            argv[name] = value
            if (specs[name]?.alias) {
                argv[specs[name].alias!] = value
            }
            continue
        }
        positionals.push(arg)
    }

    Object.assign(argv, command?.defaults?.(cwd) ?? {})
    if (command) {
        command.positionals.forEach((p, index) => {
            if (p.variadic) {
                const values = positionals.slice(index)
                if (values.length) {
                    argv[p.name] = values
                }
            } else if (index < positionals.length) {
                argv[p.name] = coerce(positionals[index], p.type)
            }
        })
        if (!command.positionals.some(p => p.variadic)) {
            argv._.push(...positionals.slice(command.positionals.length).map(x => coerce(x, 'number')))
        }
    } else {
        argv._.push(...positionals)
    }
    for (const [name, spec] of Object.entries(optionSpecs())) {
        if (spec.type === 'boolean' && argv[name] === undefined) {
            argv[name] = false
            if (spec.alias) {
                argv[spec.alias] = false
            }
        }
    }
    return finish(argv)
}

export function isTabbyURL (arg: string): boolean {
    return arg.toLowerCase().startsWith('tabby://')
}

/** `tabby://<command>?<option>=<value>`; returns null for unknown commands */
export function parseTabbyURL (url: string, cwd: string): CLIArgv|null {
    try {
        if (!isTabbyURL(url)) {
            return null
        }
        // The host may be lowercased (xdg-open), so match case-insensitively
        const urlInstance = new URL(url)
        const name = urlInstance.host || urlInstance.pathname.replace(/^\/+/, '')
        const command = findCommand(name)
        if (!command) {
            console.error(`Unknown command in tabby:// URL: ${name}`)
            return null
        }
        const argv: CLIArgv = { _: [command.name], ...command.defaults?.(cwd) ?? {} }
        for (const [key, value] of urlInstance.searchParams.entries()) {
            const type = command.options?.[key]?.type ?? command.positionals.find(p => p.name === key)?.type
            argv[key] = type ? coerce(value, type) : value
        }
        // After the query, so a link can't clear it (see `CLIEvent.argv.fromUrl`)
        argv.fromUrl = true
        return finish(argv)
    } catch (e) {
        console.error('Failed to parse tabby:// URL:', e)
        return null
    }
}

/** Parses a full command line from the single-instance plugin: `argv[0]` is the executable */
export function parseCommandLine (argv: string[], cwd: string): CLIArgv|null {
    const args = argv.slice(1)
    const url = args.find(isTabbyURL)
    if (url) {
        return parseTabbyURL(url, cwd)
    }
    return parseTabbyArgs(args, cwd)
}

/**
 * A CLI event as the app shell sends it: the `cli` event payload or `app_ready().cli`.
 * `argv` is normally the argv object src-tauri already parsed (`cli.rs`, `url_handler.rs`);
 * a raw command line (`string[]`, `argv[0]` the executable) is parsed here.
 */
export interface RawCLIEvent {
    argv: CLIArgv|string[]
    cwd?: string
    secondInstance?: boolean
}

/** Turns a {@link RawCLIEvent} into the `CLIEvent` fields; null when there is nothing to do */
export function normalizeCLIEvent (raw: RawCLIEvent|null|undefined, fallbackCwd: string, secondInstance: boolean): { argv: CLIArgv, cwd: string, secondInstance: boolean }|null {
    if (!raw?.argv) {
        return null
    }
    const cwd = raw.cwd || fallbackCwd
    const argv = Array.isArray(raw.argv) ? parseCommandLine(raw.argv, cwd) : raw.argv
    if (!argv || !Array.isArray(argv._)) {
        return null
    }
    return { argv, cwd, secondInstance: raw.secondInstance ?? secondInstance }
}
