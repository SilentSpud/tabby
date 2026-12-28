import { concatBytes } from './bytes'

const partials = [
    [0b110, 5, 0],
    [0b1110, 4, 1],
    [0b11110, 3, 2],
]

const EMPTY = new Uint8Array(0)

/** Holds back an incomplete UTF-8 sequence at the end of a chunk until the next chunk arrives */
export class UTF8Splitter {
    private internal: Uint8Array = EMPTY

    /** Returns the data up to the last complete character, keeping the rest for the next call. */
    write (data: Uint8Array): Uint8Array {
        this.internal = this.internal.length ? concatBytes([this.internal, data]) : data

        let keep = 0
        for (const [pattern, shift, maxOffset] of partials) {
            for (let offset = 0; offset < maxOffset + 1; offset++) {
                if (this.internal[this.internal.length - offset - 1] >> shift === pattern) {
                    keep = Math.max(keep, offset + 1)
                }
            }
        }

        const result = this.internal.subarray(0, this.internal.length - keep)
        this.internal = this.internal.slice(this.internal.length - keep)
        return result
    }

    /** Returns and clears whatever is held back. */
    flush (): Uint8Array {
        const result = this.internal
        this.internal = EMPTY
        return result
    }
}
