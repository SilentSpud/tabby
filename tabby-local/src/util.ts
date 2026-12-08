import { Backend } from 'tabby-core'

/**
 * Returns `true` only if `path` exists *and* is a directory.
 *
 * A plain existence check is not enough for anything that will be used as a
 * process' working directory: `CreateProcessW` fails with `ERROR_DIRECTORY`
 * (267) when `lpCurrentDirectory` points at a file.
 */
export async function isDirectory (backend: Backend, path: string|null|undefined): Promise<boolean> {
    if (!path) {
        return false
    }
    try {
        return (await backend.fs.stat(path)).isDirectory
    } catch {
        return false
    }
}
