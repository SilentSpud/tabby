/**
 * Turns command lines, `tabby://` URLs and `tauri-plugin-cli` matches into the yargs-style
 * `argv` object Tabby's `CLIHandler`s expect (`{ _: [command], ...options }`), replacing the
 * yargs parser that ran in Electron's main process (app/lib/cli.ts, app/lib/urlHandler.ts).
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

/** Subset of `@tauri-apps/plugin-cli`'s `CliMatches` */
export interface CliMatchesLike {
    args: Record<string, { value: string|boolean|string[]|null, occurrences: number }>
    subcommand: { name: string, matches: CliMatchesLike }|null
}

/**
 * Converts `getMatches()` from `tauri-plugin-cli` (configured with the same subcommands, see
 * the notes) into yargs-style argv.
 */
export function cliMatchesToArgv (matches: CliMatchesLike, cwd: string): CLIArgv {
    const args: string[] = []
    const push = (m: CliMatchesLike, spec?: CommandSpec) => {
        for (const p of spec?.positionals ?? []) {
            const v = m.args[p.name]?.value
            if (Array.isArray(v)) {
                args.push(...v)
            } else if (typeof v === 'string') {
                args.push(v)
            }
        }
        for (const [name, { value }] of Object.entries(m.args)) {
            if (spec?.positionals.some(p => p.name === name) || value === null || value === false) {
                continue
            }
            if (value === true) {
                args.push(`--${name}`)
            } else if (Array.isArray(value)) {
                args.push(...value.flatMap(v => [`--${name}`, v]))
            } else {
                args.push(`--${name}=${value}`)
            }
        }
    }
    const sub = matches.subcommand
    const url = Object.values(matches.args).map(a => a.value).find((v): v is string => typeof v === 'string' && isTabbyURL(v))
    if (url) {
        return parseTabbyURL(url, cwd) ?? { _: [] }
    }
    // Global flags first: everything after `run` belongs to its command
    push({ args: matches.args, subcommand: null })
    if (sub) {
        args.push(sub.name)
        push(sub.matches, findCommand(sub.name))
    }
    return parseTabbyArgs(args, cwd)
}
