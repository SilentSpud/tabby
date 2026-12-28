import { UTF8Splitter } from 'tabby-core'

import { SessionMiddleware } from '../api/middleware'

/**
 * Ensures that the session output is chunked at UTF8 character boundaries.
 */
export class UTF8SplitterMiddleware extends SessionMiddleware {
    private decoder = new UTF8Splitter()

    /** Passes output on only up to the last complete UTF-8 character, holding the rest for the next chunk. */
    feedFromSession (data: Uint8Array): void {
        super.feedFromSession(this.decoder.write(data))
    }

    /** Sends any held bytes to the terminal before closing. */
    close (): void {
        const remainder = this.decoder.flush()
        if (remainder.length) {
            super.feedFromSession(remainder)
        }
        super.close()
    }
}
