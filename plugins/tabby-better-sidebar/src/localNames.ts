import { Backend, hostPath, resolveInsideBase } from 'tabby-core'

/**
 * A path in `folder` that nothing occupies, suffixed the way Explorer does.
 *
 * Checked on disk rather than remembered: the folder belongs to the user,
 * and anything may have appeared in it between the choice and this call.
 * Shared by every route that writes into a folder of the user's choosing,
 * so they cannot drift apart on how a collision is avoided.
 */
export async function freeLocalName (backend: Backend, folder: string, name: string): Promise<string> {
    // `name` may come from a server listing: it must not leave `folder`
    let candidate = resolveInsideBase(folder, name)
    if (!await backend.fs.exists(candidate)) {
        return candidate
    }
    const extension = hostPath.extname(name)
    const base = name.slice(0, name.length - extension.length)
    for (let n = 2; ; n++) {
        candidate = resolveInsideBase(folder, `${base} (${n})${extension}`)
        if (!await backend.fs.exists(candidate)) {
            return candidate
        }
    }
}
