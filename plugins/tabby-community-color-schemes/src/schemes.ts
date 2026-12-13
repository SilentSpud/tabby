import { parseXresourcesScheme, type ParsedColorScheme } from './parse'

/**
 * The bundled scheme files, inlined by Vite at build time (replaces webpack's
 * `require.context` + `asset/source`). This module is loaded lazily by
 * `ColorSchemes.getSchemes()`, so the ~190 schemes stay in their own chunk.
 */
const files = import.meta.glob<string>('../schemes/*', { query: '?raw', import: 'default', eager: true })

export function loadBundledSchemes (): ParsedColorScheme[] {
    return Object.keys(files)
        .sort((a, b) => a.localeCompare(b))
        .map(file => parseXresourcesScheme(file.substring(file.lastIndexOf('/') + 1), files[file]))
}
