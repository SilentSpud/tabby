// The pages' decisions as plain functions, so the F-fixes (plan §4.6) are testable without a browser.
import { tr } from './i18n'
import type { Config, UserUpdate, Version } from './types'

export interface VersionChoice {
    version: Version | null
    /** The config's own version when the server no longer has it (F1) */
    missing: string | null
}

/** The config's own version if the server has it, else the newest, remembering what was missing (F1). */
export function resolveVersion (config: Config | undefined, versions: Version[]): VersionChoice {
    if (!config) {
        return { version: null, missing: null }
    }
    const wanted = config.last_used_with_version || null
    const found = versions.find(v => v.version === wanted)
    return found ? { version: found, missing: null } : { version: versions[0] ?? null, missing: wanted }
}

/** The user's active config if it still exists, else the first one, else none (F4). */
export function defaultConfig (configs: Config[], active: number | null): number | null {
    return (configs.find(c => c.id === active) ?? configs[0])?.id ?? null
}

export const isTemporary = (config: Config) => config.id < 0

const nextTemporaryId = (configs: Config[]) => Math.min(0, ...configs.map(c => c.id)) - 1

/** An anonymous visitor's in-page config. Ids are negative so they can't collide with saved ones. */
export function newTemporary (configs: Config[], version: string | null): Config {
    const n = configs.filter(isTemporary).length
    return {
        id: nextTemporaryId(configs),
        name: n ? tr('config.temporary_n', { n: n + 1 }) : tr('config.temporary'),
        last_used_with_version: version,
        created_at: '',
        modified_at: '',
    }
}

/** An anonymous duplicate gets its own id and a distinct name (F10). */
export function temporaryCopy (source: Config, configs: Config[]): Config {
    return { ...source, id: nextTemporaryId(configs), name: tr('config.copy_name', { name: source.name }) }
}

/** Settings → Apply: switching the custom gateway off clears both fields (F9). */
export function gatewayUpdate (enabled: boolean, address: string, token: string): UserUpdate {
    if (!enabled || !address.trim()) {
        return { custom_connection_gateway: null, custom_connection_gateway_token: null }
    }
    return { custom_connection_gateway: address.trim(), custom_connection_gateway_token: token.trim() || null }
}

/** `1 connection`, `unlimited connections` */
export function limitText (limit: number | null) {
    return limit === null ? tr('limit.unlimited') : limit === 1 ? tr('limit.one') : tr('limit.many', { n: limit })
}

export type ProfileField = 'host' | 'port' | 'user' | 'url'

/** A shared profile's options as its form shows them: the usual ones in fields, the rest as JSON */
export type ProfileForm = Record<ProfileField | 'more', string>

/** The fields a type has, by option name */
export function profileFields (kind: string): ProfileField[] {
    return kind === 'ssh' ? ['host', 'port', 'user'] : kind === 'telnet' ? ['host', 'port'] : ['url']
}

export function splitProfileOptions (kind: string, options: Record<string, unknown>): ProfileForm {
    const form: ProfileForm = { host: '', port: '', user: '', url: '', more: '' }
    const more = { ...options }
    for (const field of profileFields(kind)) {
        const value = more[field]
        delete more[field]
        form[field] = value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value)
    }
    if (Object.keys(more).length) {
        form.more = JSON.stringify(more, null, 2)
    }
    return form
}

/** The reverse; throws what to tell the administrator. Fields the type lacks are dropped; the server checks the rest. */
export function joinProfileOptions (kind: string, form: ProfileForm): Record<string, unknown> {
    let options: Record<string, unknown> = {}
    if (form.more.trim()) {
        let more: unknown
        try {
            more = JSON.parse(form.more)
        } catch { /* refused below */ }
        if (typeof more !== 'object' || more === null || Array.isArray(more)) {
            throw new Error(tr('admin.profiles.more_invalid'))
        }
        options = more as Record<string, unknown>
    }
    for (const field of profileFields(kind)) {
        const value = form[field].trim()
        if (value) {
            options[field] = field === 'port' ? parsePort(value, tr('admin.profiles.port_invalid')) : value
        }
    }
    return options
}

/** A port number, or throws `message` */
export function parsePort (text: string, message: string) {
    const port = /^\d+$/.test(text.trim()) ? Number(text) : 0
    if (port < 1 || port > 65535) {
        throw new Error(message)
    }
    return port
}

/** `2026-11-02T09:14:00.000000Z` → `2026-11-02 09:14` */
export const shortTime = (time: string) => time.slice(0, 16).replace('T', ' ')
