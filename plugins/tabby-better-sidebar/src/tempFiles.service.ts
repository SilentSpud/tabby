import { Injectable, Backend, bytesToHex, hostPath, randomBytes } from 'tabby-core'

/** Name of the directory under the system temp directory that holds everything this plugin writes. */
const ROOT_NAME = 'tabby-better-sidebar'

/** File inside a session directory whose mtime says the owning window is still alive. */
const HEARTBEAT_FILE = '.alive'

/** How often a live window touches its heartbeat. */
const HEARTBEAT_INTERVAL_MS = 60 * 1000

/**
 * A session directory whose heartbeat is older than this belongs to a window
 * that is gone. Several missed beats, so a briefly suspended machine or a
 * busy event loop does not get its copies deleted from under it.
 */
const STALE_AFTER_MS = 10 * HEARTBEAT_INTERVAL_MS

/**
 * Temporary copies: where they go, and when they are removed.
 *
 * Both the remote editor and the drag-out keep local copies of remote files.
 * Two mechanisms, deliberately unequal:
 *
 *   - **On startup**, anything left by a window that is no longer running is
 *     deleted. This is the one that matters: it is the only one that catches a
 *     run which ended without executing a single line of our code.
 *   - **On `beforeunload`**, this window's own directory goes. Not on
 *     `windowCloseRequest$`, which fires *before* the close is confirmed — a
 *     cancelled close would have deleted the copy of a file still open in the
 *     user's editor.
 *
 * Per-window directories keep one window's copies apart from another's. The
 * purge used to ask whether the pid named in a directory was still running,
 * which needs a pid liveness probe; without Node in the frontend, each
 * window instead touches a heartbeat file in its own directory, and a directory
 * whose heartbeat stopped long ago is the one that is fair game. The trade is
 * the same as before: errs towards keeping a directory one run too long, never
 * towards deleting one in use.
 */
@Injectable({ providedIn: 'root' })
export class SidebarPlusTempFilesService {
    private sessionName = `${Date.now()}-${bytesToHex(randomBytes(6))}`
    private root: Promise<string>
    private sessionDir: Promise<string>
    private counter = 0

    constructor (private backend: Backend) {
        // The name is fixed and the system temp directory may be shared (`/tmp`): another user
        // could create it first. A private directory is 0700 and must be ours, or nothing is
        // written (and nothing purged) at all.
        this.root = backend.fs.tempDir().then(async tmp => {
            const root = hostPath.join(tmp, ROOT_NAME)
            await backend.fs.mkdir(root, { private: true })
            return root
        })
        this.sessionDir = this.root.then(root => hostPath.join(root, this.sessionName))
        // Awaited, and their errors handled, where they're used; without a filesystem (the web
        // platform) they reject at once and must not count as unhandled meanwhile
        this.root.catch(() => null)
        this.sessionDir.catch(() => null)
        // Swallowed: a missing temp directory only means nothing to clean up yet.
        void this.purgeStale().catch(() => null)
        void this.heartbeat().catch(() => null)
        const timer = setInterval(() => void this.heartbeat().catch(() => null), HEARTBEAT_INTERVAL_MS)
        window.addEventListener('beforeunload', () => {
            clearInterval(timer)
            this.purgeSession()
        })
    }

    /** A fresh, empty directory for one file, one drag-out copy, or one remote to remote paste. */
    async makeDir (kind: 'drag'|'edit'|'copy'): Promise<string> {
        const dir = hostPath.join(await this.sessionDir, kind, String(this.counter++))
        await this.backend.fs.mkdir(dir, { recursive: true })
        return dir
    }

    /** Drops a directory handed out by `makeDir()`; missing is not an error. */
    async remove (dir: string): Promise<void> {
        await this.backend.fs.remove(dir, { recursive: true }).catch(() => null)
    }

    private async heartbeat (): Promise<void> {
        const dir = await this.sessionDir
        await this.backend.fs.mkdir(dir, { recursive: true })
        await this.backend.fs.writeFile(hostPath.join(dir, HEARTBEAT_FILE), String(Date.now()))
    }

    /**
     * Removes what runs that are over left behind.
     *
     * Our own directory is skipped explicitly rather than relying on its
     * heartbeat looking fresh: it is the one case where being wrong would
     * delete the copies of the window doing the deleting.
     */
    private async purgeStale (): Promise<void> {
        const root = await this.root
        const entries = await this.backend.fs.readDir(root).catch(() => [])
        const now = Date.now()
        for (const entry of entries) {
            if (!entry.isDirectory || entry.name === this.sessionName) {
                continue
            }
            const dir = hostPath.join(root, entry.name)
            // A directory without a heartbeat was written by a version that
            // named directories after a pid; its age stands in for the beat.
            const beat = await this.backend.fs.stat(hostPath.join(dir, HEARTBEAT_FILE))
                .catch(() => this.backend.fs.stat(dir))
                .catch(() => null)
            if (beat && now - beat.mtime > STALE_AFTER_MS) {
                await this.remove(dir)
            }
        }
    }

    /**
     * `beforeunload` does not wait for a promise, so this is fire and forget:
     * the request is handed to the backend before the window goes, and a copy
     * still held open by an external editor (EBUSY on Windows) is left for the
     * next startup purge.
     */
    private purgeSession (): void {
        void this.sessionDir.then(dir => this.remove(dir)).catch(() => null)
    }
}
