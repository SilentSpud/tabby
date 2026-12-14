/** What `mosh-server new` prints for the client. `key` is the session secret: never log it */
export interface MoshConnectInfo {
    port: number
    key: string
}

export interface MoshServerCommandOptions {
    /** Run as given, unquoted, like mosh's `--server`, so `~/bin/mosh-server` works */
    server?: string|null
    /** Run instead of the login shell, through the user's `$SHELL -c` */
    command?: string|null
    /** `NAME=value` locale variables, used by the server only if its own locale isn't UTF-8 */
    locale: string[]
}

export const DEFAULT_MOSH_SERVER = 'mosh-server'
export const DEFAULT_MOSH_CLIENT = 'mosh-client'
const LOCALE_VARIABLES = ['LANG', 'LC_ALL', 'LC_CTYPE']

/** Same pattern as mosh's own wrapper script: a 128-bit key in unpadded base64 */
const CONNECT_LINE = /^MOSH CONNECT (\d{1,5}) ([A-Za-z0-9/+]{22})\s*$/m
const SSH_CONNECTION_LINE = /^MOSH SSH_CONNECTION (\S+) (\d+) (\S+) (\d+)\s*$/m

export function shellQuote (value: string): string {
    return /^[\w@%+=:,./~-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`
}

export function parseMoshConnect (output: string): MoshConnectInfo|null {
    const match = CONNECT_LINE.exec(output)
    if (!match) {
        return null
    }
    const port = parseInt(match[1])
    if (port < 1 || port > 65535) {
        return null
    }
    return { port, key: match[2] }
}

/** The server's own address from `$SSH_CONNECTION`, for when the client didn't connect directly */
export function parseSSHConnectionAddress (output: string): string|null {
    return SSH_CONNECTION_LINE.exec(output)?.[3] ?? null
}

/** Bootstrap output safe to show the user: mosh-server's own messages, without the key */
export function redactMoshOutput (output: string): string {
    return output.split(/\r?\n/).filter(line => !line.startsWith('MOSH ')).join('\n').trim()
}

function utf8LocaleVariables (env: Record<string, string|undefined>): string[] {
    return LOCALE_VARIABLES.filter(name => /utf-?8/i.test(env[name] ?? ''))
}

export function hasUTF8Locale (env: Record<string, string|undefined>): boolean {
    return utf8LocaleVariables(env).length > 0
}

/** UTF-8 locale variables of the local environment to hand to mosh-server, with a fallback */
export function moshLocaleVariables (env: Record<string, string|undefined>): string[] {
    const result = utf8LocaleVariables(env).map(name => `${name}=${env[name]}`)
    return result.length ? result : ['LANG=C.UTF-8']
}

/**
 * The exec request that starts mosh-server, as mosh's wrapper script does it: `-s` binds the server
 * to the address SSH came in on, and `$SSH_CONNECTION` is printed for when we don't know that address.
 * Wrapped in `sh -c` so it doesn't depend on the login shell's syntax.
 */
export function buildMoshServerCommand (options: MoshServerCommandOptions): string {
    const server = options.server?.trim() || DEFAULT_MOSH_SERVER
    const args = ['new', '-s', '-c', '256']
    for (const variable of options.locale) {
        args.push('-l', variable)
    }
    let script = `[ -n "$SSH_CONNECTION" ] && printf '\\nMOSH SSH_CONNECTION %s\\n' "$SSH_CONNECTION"; exec ${server} ${args.map(shellQuote).join(' ')}`
    const command = options.command?.trim()
    if (command) {
        script += ` -- "$SHELL" -c ${shellQuote(command)}`
    }
    return `sh -c ${shellQuote(script)}`
}

export interface MoshClientSpawn {
    command: string
    args: string[]
    env: Record<string, string>
}

/** mosh-client only takes a numeric address; it reads the key from `MOSH_KEY` and unsets it */
export function moshClientSpawn (client: string, address: string, info: MoshConnectInfo, env: Record<string, string>): MoshClientSpawn {
    return {
        command: client,
        args: [address.replace(/^\[(.*)\]$/, '$1'), String(info.port)],
        env: { ...env, MOSH_KEY: info.key },
    }
}

export interface ExecutableLookup {
    platform: 'windows'|'other'
    env: Record<string, string|undefined>
    isFile: (path: string) => Promise<boolean>
}

/** `which`: a name with a path separator is taken as a path; otherwise searched in `PATH` */
export async function findExecutable (name: string, lookup: ExecutableLookup): Promise<string|null> {
    const windows = lookup.platform === 'windows'
    const separator = windows ? /[\\/]/ : /\//
    const pathValue = Object.entries(lookup.env).find(([key]) => windows ? key.toUpperCase() === 'PATH' : key === 'PATH')?.[1] ?? ''
    const extensions = windows
        ? ['', ...(lookup.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(x => x)]
        : ['']
    const candidates = separator.test(name)
        ? [name]
        : pathValue.split(windows ? ';' : ':').filter(x => x).map(dir => `${dir.replace(/[\\/]+$/, '')}${windows ? '\\' : '/'}${name}`)
    for (const candidate of candidates) {
        for (const extension of extensions) {
            if (await lookup.isFile(candidate + extension)) {
                return candidate + extension
            }
        }
    }
    return null
}
