/**
 * Framework-free part of the OpenSSH config importer: file reading goes through a small
 * [[SSHConfigFS]] (backed by `Backend.fs` in the app, by a map in tests), `Include` globs are
 * expanded in JS. Ported from tabby-electron/src/sshImporters.ts.
 */
import SSHConfig, { Directive, LineType } from 'ssh-config'
import { PathFlavor, hostPath } from 'tabby-core'
import type { ForwardedPortConfig, SSHProfile, PortForwardType } from 'tabby-ssh'
import type { PartialProfile } from 'tabby-core'

export interface SSHConfigFS {
    readTextFile (path: string): Promise<string>
    stat (path: string): Promise<{ isDirectory: boolean, mtime: number }>
    readDir (path: string): Promise<{ name: string }[]>
}

// Same values as tabby-ssh's PortForwardType; only the type is imported so this module
// loads without tabby-ssh (unit tests).
const FORWARD_TYPES: Record<string, PortForwardType> = {
    localforward: 'Local' as PortForwardType,
    remoteforward: 'Remote' as PortForwardType,
    dynamicforward: 'Dynamic' as PortForwardType,
}

enum SSHProfilePropertyNames {
    Host = 'host',
    Port = 'port',
    User = 'user',
    X11 = 'x11',
    PrivateKeys = 'privateKeys',
    KeepaliveInterval = 'keepaliveInterval',
    KeepaliveCountMax = 'keepaliveCountMax',
    ReadyTimeout = 'readyTimeout',
    JumpHost = 'jumpHost',
    AgentForward = 'agentForward',
    ProxyCommand = 'proxyCommand',
    ForwardedPorts = 'forwardedPorts',
    RemoteCommand = 'remoteCommand',
}

const decodeFields: Record<string, SSHProfilePropertyNames> = {
    hostname: SSHProfilePropertyNames.Host,
    user: SSHProfilePropertyNames.User,
    port: SSHProfilePropertyNames.Port,
    forwardx11: SSHProfilePropertyNames.X11,
    serveraliveinterval: SSHProfilePropertyNames.KeepaliveInterval,
    serveralivecountmax: SSHProfilePropertyNames.KeepaliveCountMax,
    connecttimeout: SSHProfilePropertyNames.ReadyTimeout,
    proxyjump: SSHProfilePropertyNames.JumpHost,
    forwardagent: SSHProfilePropertyNames.AgentForward,
    identityfile: SSHProfilePropertyNames.PrivateKeys,
    proxycommand: SSHProfilePropertyNames.ProxyCommand,
    localforward: SSHProfilePropertyNames.ForwardedPorts,
    remoteforward: SSHProfilePropertyNames.ForwardedPorts,
    dynamicforward: SSHProfilePropertyNames.ForwardedPorts,
    remotecommand: SSHProfilePropertyNames.RemoteCommand,
}

function decodeTarget (property: string): string {
    return decodeFields[property.toLowerCase()] ?? ''
}

function convertSSHConfigValuesToString (arg: string | string[] | object[]): string {
    if (typeof arg === 'string') {
        return arg
    }
    if ((arg as unknown[]).every(item => typeof item === 'string')) {
        return (arg as string[]).join(' ')
    }
    return (arg as object[])
        .filter(obj => typeof obj === 'object' && 'val' in obj)
        .map(obj => (obj as { val: string }).val)
        .join(' ')
}

// ---------------------------------------------------------------------------------------------
// Glob
// ---------------------------------------------------------------------------------------------

function hasGlobMagic (segment: string): boolean {
    return /[*?[]/.test(segment)
}

/** fnmatch-style pattern for one path segment: `*`, `?`, `[...]` / `[!...]`; dotfiles need an explicit dot */
export function globSegmentToRegExp (segment: string, caseInsensitive = false): RegExp {
    let re = ''
    for (let i = 0; i < segment.length; i++) {
        const c = segment[i]
        if (c === '*') {
            re += '[^/\\\\]*'
        } else if (c === '?') {
            re += '[^/\\\\]'
        } else if (c === '[') {
            const end = segment.indexOf(']', i + 2)
            if (end === -1) {
                re += '\\['
                continue
            }
            let body = segment.slice(i + 1, end)
            let negate = false
            if (body.startsWith('!') || body.startsWith('^')) {
                negate = true
                body = body.slice(1)
            }
            body = body.replace(/[\\\]^]/g, m => '\\' + m)
            re += `[${negate ? '^' : ''}${body}]`
            i = end
        } else {
            re += c.replace(/[.+^${}()|\\/]/g, m => '\\' + m)
        }
    }
    return new RegExp(`^${re}$`, caseInsensitive ? 'i' : '')
}

function splitPath (p: string, flavor: PathFlavor): { root: string, segments: string[] } {
    const separators = flavor.sep === '/' ? /\// : /[\\/]/
    let root = ''
    if (flavor.sep !== '/') {
        const m = /^([a-zA-Z]:)?[\\/]?/.exec(p)!
        root = m[0]
    } else if (p.startsWith('/')) {
        root = '/'
    }
    return { root, segments: p.slice(root.length).split(separators).filter(x => x) }
}

/** Expands a glob over the file system. Patterns without magic are returned as they are (if they exist) */
export async function expandGlob (pattern: string, fs: SSHConfigFS, flavor: PathFlavor = hostPath): Promise<string[]> {
    const { root, segments } = splitPath(pattern, flavor)
    const caseInsensitive = flavor.sep !== '/'
    let current: string[] = [root]
    for (const [index, segment] of segments.entries()) {
        const last = index === segments.length - 1
        const next: string[] = []
        for (const base of current) {
            if (!hasGlobMagic(segment)) {
                next.push(base ? flavor.join(base, segment) : segment)
                continue
            }
            const re = globSegmentToRegExp(segment, caseInsensitive)
            let entries: { name: string }[] = []
            try {
                entries = await fs.readDir(base || '.')
            } catch {
                continue
            }
            for (const entry of entries) {
                if (entry.name.startsWith('.') && !segment.startsWith('.')) {
                    continue
                }
                if (re.test(entry.name)) {
                    next.push(base ? flavor.join(base, entry.name) : entry.name)
                }
            }
            if (!last) {
                next.sort()
            }
        }
        current = next
    }
    const results: string[] = []
    for (const p of current) {
        try {
            await fs.stat(p)
            results.push(p)
        } catch { }
    }
    return results.sort()
}

// ---------------------------------------------------------------------------------------------
// Config parsing
// ---------------------------------------------------------------------------------------------

/** ssh_config(5): relative Include paths are in ~/.ssh for user configs */
export function resolveSSHIncludePath (value: string, home: string, flavor: PathFlavor = hostPath): string {
    if (flavor.isAbsolute(value)) {
        return value
    }
    if (value.startsWith('~')) {
        return flavor.join(home, value.slice(1))
    }
    return flavor.join(home, '.ssh', value)
}

export interface ParsedSSHConfig {
    config: SSHConfig
    /** Newest mtime among the config and every file it includes */
    mtime: number
}

export async function parseSSHConfigFile (
    filePath: string,
    fs: SSHConfigFS,
    home: string,
    flavor: PathFlavor = hostPath,
    visited = new Set<string>(),
): Promise<ParsedSSHConfig> {
    if (visited.has(filePath)) {
        return { config: SSHConfig.parse(''), mtime: 0 }
    }
    visited.add(filePath)

    let raw = ''
    let mtime = 0
    try {
        mtime = (await fs.stat(filePath)).mtime
        raw = await fs.readTextFile(filePath)
    } catch (err) {
        console.error(`Error reading SSH config file: ${filePath}`, err)
        return { config: SSHConfig.parse(''), mtime: 0 }
    }

    const parsed = SSHConfig.parse(raw)
    const merged = SSHConfig.parse('')
    for (const entry of parsed) {
        if (entry.type === LineType.DIRECTIVE && entry.param.toLowerCase() === 'include') {
            const directive = entry as Directive
            const values = typeof directive.value === 'string'
                ? [directive.value]
                : Array.isArray(directive.value) ? directive.value.map(x => x.val) : []
            for (const value of values) {
                const matches = await expandGlob(resolveSSHIncludePath(value, home, flavor), fs, flavor)
                for (const match of matches) {
                    try {
                        if ((await fs.stat(match)).isDirectory) {
                            continue
                        }
                    } catch {
                        continue
                    }
                    const included = await parseSSHConfigFile(match, fs, home, flavor, visited)
                    mtime = Math.max(mtime, included.mtime)
                    merged.push(...included.config)
                }
            }
        } else {
            merged.push(entry)
        }
    }
    return { config: merged, mtime }
}

export async function hashSSHProfileName (name: string): Promise<string> {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(name))
    return Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, '0')).join('')
}

function convertToForwardedPortDescriptor (forwardType: PortForwardType, details: string): ForwardedPortConfig {
    const detailsParts = details.split(/\s/)
    const bindParts = detailsParts[0].trim().split(':')
    if (bindParts.length === 1) {
        bindParts.unshift('127.0.0.1')
    }
    let tgtParts = ['', '22']
    if (detailsParts.length > 1) {
        tgtParts = detailsParts[1].trim().split(':')
    }
    return {
        host: bindParts[0],
        port: parseInt(bindParts[1]),
        targetAddress: tgtParts[0],
        targetPort: parseInt(tgtParts[1]),
        type: forwardType,
        description: details,
    }
}

async function convertHostToSSHProfile (
    host: string,
    settings: Record<string, string | string[] | object[]>,
    home: string,
    flavor: PathFlavor,
): Promise<PartialProfile<SSHProfile>> {
    const deriveID = async (name: string) => 'openssh-config:' + await hashSSHProfileName(name)

    const profile: PartialProfile<SSHProfile> = {
        id: await deriveID(host),
        name: `${host} (.ssh/config)`,
        type: 'ssh',
        group: 'Imported from .ssh/config',
    }
    const options: Record<string, any> = {}

    for (const key in settings) {
        const targetName = decodeTarget(key)
        const value = settings[key]

        switch (targetName) {
            case SSHProfilePropertyNames.User:
            case SSHProfilePropertyNames.Host:
            case SSHProfilePropertyNames.JumpHost:
                if (typeof value === 'string') {
                    options[targetName] = targetName === SSHProfilePropertyNames.JumpHost ? await deriveID(value) : value
                } else {
                    console.log('Unexpected value in settings for ' + key)
                }
                break

            case SSHProfilePropertyNames.Port:
            case SSHProfilePropertyNames.KeepaliveCountMax:
                if (typeof value === 'string') {
                    options[targetName] = parseInt(value, 10)
                } else {
                    console.log('Unexpected value in settings for ' + key)
                }
                break

            // Seconds in ssh_config, milliseconds in Tabby
            case SSHProfilePropertyNames.KeepaliveInterval:
            case SSHProfilePropertyNames.ReadyTimeout:
                if (typeof value === 'string') {
                    const seconds = parseInt(value, 10)
                    if (!isNaN(seconds) && seconds >= 0) {
                        options[targetName] = seconds * 1000
                    } else {
                        console.log(`Invalid value for ${key}: "${value}"`)
                    }
                } else {
                    console.log('Unexpected value in settings for ' + key)
                }
                break

            case SSHProfilePropertyNames.X11:
            case SSHProfilePropertyNames.AgentForward: {
                const b = typeof value === 'string' ? value.toLowerCase() : ''
                if (b === 'yes' || b === 'no') {
                    options[targetName] = b === 'yes'
                } else {
                    console.log('Unexpected value in settings for ' + key)
                }
                break
            }

            case SSHProfilePropertyNames.ProxyCommand:
                options[targetName] = convertSSHConfigValuesToString(value)
                break

            case SSHProfilePropertyNames.RemoteCommand: {
                const command = convertSSHConfigValuesToString(value).trim()
                // `none` cancels a command a later `Host *` block would supply, as in OpenSSH
                if (command && command.toLowerCase() !== 'none') {
                    options[targetName] = command
                }
                break
            }

            case SSHProfilePropertyNames.PrivateKeys:
                options[targetName] = (Array.isArray(value) ? value : [value]).map(s => {
                    const str = s as string
                    return str.startsWith('~/') ? flavor.join(home, str.slice(2)) : str
                })
                break

            case SSHProfilePropertyNames.ForwardedPorts: {
                const forwardType = FORWARD_TYPES[key.toLowerCase()] as PortForwardType|undefined
                if (forwardType) {
                    options[targetName] ??= []
                    for (const details of Array.isArray(value) ? value : [value]) {
                        if (typeof details === 'string') {
                            options[targetName].push(convertToForwardedPortDescriptor(forwardType, details))
                        }
                    }
                }
                break
            }
        }
    }
    profile.options = options
    return profile
}

export async function convertToSSHProfiles (config: SSHConfig, home: string, flavor: PathFlavor = hostPath): Promise<PartialProfile<SSHProfile>[]> {
    const profiles = new Map<string, PartialProfile<SSHProfile>>()

    for (const entry of config) {
        if (entry.type !== LineType.DIRECTIVE || entry.param !== 'Host') {
            continue
        }
        const hostList: string[] = []
        if (typeof entry.value === 'string') {
            hostList.push(entry.value)
        } else if (Array.isArray(entry.value)) {
            for (const item of entry.value) {
                hostList.push(item.val)
            }
        }
        for (const host of hostList) {
            if (/[?*]/.test(host) || profiles.has(host)) {
                continue
            }
            // NOTE: SSHConfig.compute() lies about the return types
            const configuration: Record<string, string | string[] | object[]> = config.compute(host) as any
            if (!Object.keys(configuration).some(key => key.toLowerCase() === 'hostname')) {
                // OpenSSH defaults HostName to the Host alias
                configuration.HostName = host
            }
            profiles.set(host, await convertHostToSSHProfile(host, configuration, home, flavor))
        }
    }
    return [...profiles.keys()].sort().map(key => profiles.get(key)!)
}
