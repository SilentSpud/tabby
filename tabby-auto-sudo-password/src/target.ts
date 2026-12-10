/** Where a sudo prompt asks for a password: an account on one host */
export interface SudoTarget {
    user: string
    /** `ssh://host:port` (the SSH profile's host) or `local://hostname` */
    host: string
}

/** The host part of {@link SudoTarget} for an SSH profile's host */
export function sshHostId (host: string, port?: number|null): string {
    const name = host.trim().toLowerCase()
    return `ssh://${name.includes(':') && !name.startsWith('[') ? `[${name}]` : name}:${port || 22}`
}

/** The host part of {@link SudoTarget} for this machine */
export function localHostId (hostname: string): string {
    return `local://${hostname.trim().toLowerCase()}`
}

/** `user@host` for messages: the port only when it isn't 22, local hosts by name */
export function describeTarget (target: SudoTarget): string {
    const host = target.host.replace(/^(ssh|local):\/\//, '').replace(/:22$/, '')
    return `${target.user}@${host}`
}
