import { Backend, hostInfo, posixPath, win32Path } from 'tabby-core'

/**
 * The local files the user copied in the file manager of the system.
 *
 * The list comes from the app command `clipboard_read_files` (tabby-system,
 * arboard: `text/uri-list` on Linux, CF_HDROP on Windows, NSFilenames on
 * macOS). Only formats that a file manager writes for a file copy are read,
 * never plain text, because a path typed or copied as text is not a file the
 * user copied. Nothing here runs a program.
 */

/** App command (tabby-system) answering the absolute paths of copied files */
export const CLIPBOARD_FILES_COMMAND = 'clipboard_read_files'

function tauriInvoke (): ((cmd: string, args?: unknown) => Promise<unknown>)|null {
    const internals = (globalThis as any).__TAURI_INTERNALS__
    return typeof internals?.invoke === 'function' ? internals.invoke.bind(internals) : null
}

/** What the system clipboard holds, as far as files are concerned. */
export interface OsClipboardFiles {
    /**
     * Every path the clipboard names, before the existence check. Used as the
     * fingerprint of the clipboard, because a file deleted after the copy must not
     * make an old copy look new.
     */
    listed: string[]
    /** The listed paths that are absolute and still exist locally. */
    existing: string[]
}

const NO_FILES: OsClipboardFiles = { listed: [], existing: [] }

/**
 * Keeps the paths a paste may upload: absolute (a relative one would resolve
 * against Tabby's working directory, which the user never chose), existing,
 * and each one once.
 */
export async function usablePaths (paths: string[], exists: (p: string) => boolean|Promise<boolean>): Promise<string[]> {
    const flavor = hostInfo.platform === 'win32' ? win32Path : posixPath
    const seen = new Set<string>()
    const out: string[] = []
    for (const candidate of paths) {
        if (!candidate || !flavor.isAbsolute(candidate) || seen.has(candidate)) {
            continue
        }
        seen.add(candidate)
        let present = false
        try {
            present = await exists(candidate)
        } catch {
            present = false
        }
        if (present) {
            out.push(candidate)
        }
    }
    return out
}

/**
 * The local files on the system clipboard right now. Empty when it holds
 * anything else (text, an image, a format this module does not know).
 */
export async function readOsClipboardFiles (backend: Backend): Promise<OsClipboardFiles> {
    try {
        const invoke = tauriInvoke()
        if (!invoke) {
            return NO_FILES
        }
        const listed = await invoke(CLIPBOARD_FILES_COMMAND) as string[]|null
        if (!Array.isArray(listed) || !listed.length) {
            return NO_FILES
        }
        return { listed, existing: await usablePaths(listed, p => backend.fs.exists(p)) }
    } catch {
        return NO_FILES
    }
}

/** The fingerprint `pickPasteSource()` compares. Empty when no file is listed. */
export function osClipboardFingerprint (files: OsClipboardFiles): string {
    return files.listed.join('\n')
}
