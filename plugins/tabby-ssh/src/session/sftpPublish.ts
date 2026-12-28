// Kept free of imports so that the test runs without module hooks
function splitRemotePath (path: string): [string, string] {
    const trimmed = path.length > 1 ? path.replace(/\/+$/, '') : path
    const slash = trimmed.lastIndexOf('/')
    if (slash < 0) {
        return ['.', trimmed]
    }
    return [trimmed.substring(0, slash) || '/', trimmed.substring(slash + 1)]
}

/** The SFTP operations publishing needs - kept minimal so that it can be tested without a server */
export interface PublishTarget {
    rename: (oldPath: string, newPath: string) => Promise<void>
    stat: (path: string) => Promise<{ isDirectory: boolean }>
    readdir: (path: string) => Promise<{ name: string }[]>
    unlink: (path: string) => Promise<void>
}

/**
 * Moves a finished upload from `tempPath` to `path` without ever deleting the
 * file already at `path` before its replacement is in place.
 * On failure, the error says where the original and the upload ended up.
 */
export async function publishUpload (
    fs: PublishTarget,
    tempPath: string,
    path: string,
    backupPath: string,
    warn: (...args: unknown[]) => void = () => null,
): Promise<void> {
    try {
        await fs.rename(tempPath, path)
        return
    } catch (e) {
        // Most servers (OpenSSH included) refuse to rename over an existing file.
        // Only go on if that is clearly what happened: the destination is a file and the
        // upload is still where it was. Anything else - a lost reply after a rename that
        // did go through, a directory in the way, a dead connection - stops here.
        const [existing, temp] = await Promise.all([
            fs.stat(path).catch(() => null),
            fs.stat(tempPath).catch(() => null),
        ])
        if (!existing || existing.isDirectory || !temp) {
            throw new Error(`Could not publish upload to ${path}. Check ${tempPath} for the uploaded file. ${e}`, { cause: e })
        }
    }

    try {
        await fs.rename(path, backupPath)
    } catch (e) {
        throw new Error(`Could not move ${path} aside, so it was not replaced. Check ${tempPath} for the upload (and ${backupPath} if ${path} is gone). ${e}`, { cause: e })
    }
    try {
        await fs.rename(tempPath, path)
    } catch (e) {
        // A second client may have created the destination, or the rename may have
        // succeeded before its reply was lost. Only restore the original when the
        // destination is known to be free; otherwise leave both recovery paths untouched.
        const [directory, name] = splitRemotePath(path)
        const entries = await fs.readdir(directory).catch(() => null)
        if (entries && !entries.some(entry => entry.name === name)) {
            try {
                await fs.rename(backupPath, path)
            } catch (restoreError) {
                throw new Error(`Could not replace or restore ${path}. Check ${backupPath} for the original and ${tempPath} for the upload. ${e}; ${restoreError}`, { cause: restoreError })
            }
            throw new Error(`Could not replace ${path}. The original was restored. Check ${tempPath} for the upload. ${e}`, { cause: e })
        }
        throw new Error(`Could not confirm replacement of ${path}. Check ${backupPath} for the original and ${tempPath} for the upload. ${e}`, { cause: e })
    }
    await fs.unlink(backupPath).catch(e => warn('Could not remove upload backup', backupPath, e))
}

const S_IFMT = 0o170000
const S_IFREG = 0o100000

/**
 * The permission bits an upload replacing `existing` should get, or null when there is nothing to
 * keep: not a regular file, or the server sent no mode (`mode` 0). Setuid, setgid and sticky are
 * dropped - new content should not inherit them. Servers that leave the file type out of the mode
 * are taken at their `isDirectory` word.
 */
export function preservedPermissions (existing: { mode: number, isDirectory: boolean }): number | null {
    const type = existing.mode & S_IFMT
    if (!existing.mode || existing.isDirectory || type !== 0 && type !== S_IFREG) {
        return null
    }
    return existing.mode & 0o777
}

/** The SFTP operations keeping permissions needs */
export interface PermissionsTarget {
    stat: (path: string) => Promise<{ mode: number, isDirectory: boolean }>
    chmod: (path: string, mode: number) => Promise<void>
}

/**
 * The permissions of the file an upload to `path` will replace (see {@link preservedPermissions}).
 * Any stat error counts as "nothing there": usually there is not, and otherwise the upload
 * just gets the server's default permissions, as it did before.
 */
export async function destinationPermissions (fs: PermissionsTarget, path: string): Promise<number | null> {
    const existing = await fs.stat(path).catch(() => null)
    return existing ? preservedPermissions(existing) : null
}

/**
 * Gives the upload at `tempPath` exactly `permissions`. The open request already asked for them,
 * but servers apply their umask to it, or ignore it. A server that refuses chmod (chrooted or
 * restricted SFTP) leaves the server default; that is logged and the upload goes on.
 */
export async function applyPermissions (
    fs: PermissionsTarget,
    tempPath: string,
    permissions: number,
    warn: (...args: unknown[]) => void = () => null,
): Promise<void> {
    try {
        await fs.chmod(tempPath, permissions)
    } catch (e) {
        warn(`Could not set the permissions of ${tempPath} to ${permissions.toString(8)}; the upload keeps the server default`, e)
    }
}
