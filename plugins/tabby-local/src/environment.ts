import { Backend, hostInfo } from 'tabby-core'

let cachedEnvironment: Record<string, string>|null = null

/**
 * Resolves a variable name to its actual key in `env`. Lookups are
 * case-insensitive on Windows, where environment variable names are.
 */
export function findKey (env: Record<string, string>, name: string): string|undefined {
    if (name in env) {
        return name
    }
    if (hostInfo.platform !== 'win32') {
        return undefined
    }
    const lower = name.toLowerCase()
    return Object.keys(env).find(k => k.toLowerCase() === lower)
}

/**
 * The app's environment block. On Windows `refreshFromRegistry` rebuilds it from the registry
 * like Windows Terminal does (the backend implements that in `env_vars`).
 */
export async function getEnvironment (backend: Backend, refreshFromRegistry = false): Promise<Record<string, string>> {
    if (hostInfo.platform === 'win32' && refreshFromRegistry) {
        cachedEnvironment = await backend.system.envVars({ refresh: true })
    } else {
        cachedEnvironment ??= await backend.system.envVars()
    }
    return cachedEnvironment
}

/** Expands `%VAR%` (Windows) / `$VAR` (POSIX) references using `base`. */
export function substituteEnv (env: Record<string, string>, base: Record<string, string>): Record<string, string> {
    env = { ...env }
    const pattern = hostInfo.platform === 'win32' ? /%(\w+)%/g : /\$(\w+)\b/g
    for (const [key, value] of Object.entries(env)) {
        env[key] = value.toString().replace(pattern, (substring, p1) => {
            const found = findKey(base, p1)
            return found !== undefined ? base[found] : ''
        })
    }
    return env
}
