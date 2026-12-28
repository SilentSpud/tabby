import { posixPath as path } from 'tabby-core'
import type { SFTPFile } from '../session/sftp'

/** How long a directory listing is shown again without asking the server */
export const SFTP_LISTING_MAX_AGE_MS = 2 * 60 * 1000

interface Listing {
    files: SFTPFile[]
    readAt: number
}

/**
 * Directory listings of one connection, kept while it lives so that reopening the SFTP drawer
 * doesn't read the directory again. Changes made through Tabby drop the listings they touch;
 * the rest age out after {@link SFTP_LISTING_MAX_AGE_MS}.
 */
export class SFTPListingCache {
    private listings = new Map<string, Listing>()

    constructor (private now: () => number = Date.now) { }

    get (directory: string): SFTPFile[]|null {
        const listing = this.listings.get(directory)
        if (!listing) {
            return null
        }
        if (this.now() - listing.readAt >= SFTP_LISTING_MAX_AGE_MS) {
            this.listings.delete(directory)
            return null
        }
        return listing.files
    }

    set (directory: string, files: SFTPFile[]): void {
        this.listings.set(directory, { files, readAt: this.now() })
    }

    /** Drops the listing of the directory holding `changedPath`, and those of and under it if it is one */
    invalidate (changedPath: string): void {
        this.listings.delete(path.dirname(changedPath))
        for (const directory of [...this.listings.keys()]) {
            if (directory === changedPath || directory.startsWith(`${changedPath}/`)) {
                this.listings.delete(directory)
            }
        }
    }
}

const caches = new WeakMap<object, SFTPListingCache>()

/** The cache of a connection (an `SSHSession`), made on first use */
export function sftpListingCache (connection: object): SFTPListingCache {
    let cache = caches.get(connection)
    if (!cache) {
        cache = new SFTPListingCache()
        caches.set(connection, cache)
    }
    return cache
}
