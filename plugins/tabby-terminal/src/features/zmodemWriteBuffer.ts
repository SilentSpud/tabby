/** zmodem.js hands out ~1 KiB subpackets; writing each one separately is slow */
const WRITE_BATCH_SIZE = 128 * 1024

/**
 * Last resort when the sender can't be slowed (SSH channels take no stream credit, see
 * crates/tabby-ssh/src/channel.rs). Large enough to ride out a disk stall of a few seconds.
 */
export const MAX_BUFFERED_BYTES = 64 * 1024 * 1024

/** Above this the session holds stream credit, so pty/telnet/serial senders block */
export const BACKPRESSURE_HIGH_WATER = 8 * 1024 * 1024
export const BACKPRESSURE_LOW_WATER = 2 * 1024 * 1024

/** Memory held by all downloads of a session, including files still flushing after their ZEOF */
export class ZModemWriteBudget {
    used = 0
    /** Between the marks this keeps its last state, so credit isn't toggled per batch */
    pressure = false

    constructor (
        readonly limit = MAX_BUFFERED_BYTES,
        private onPressure: (on: boolean) => void = () => undefined,
        readonly highWater = BACKPRESSURE_HIGH_WATER,
        readonly lowWater = BACKPRESSURE_LOW_WATER,
    ) { }

    reserve (bytes: number): void {
        if (bytes > this.limit - this.used) {
            throw new Error('disk writes cannot keep up with incoming data')
        }
        this.used += bytes
        if (!this.pressure && this.used >= this.highWater) {
            this.pressure = true
            this.onPressure(true)
        }
    }

    release (bytes: number): void {
        this.used -= bytes
        if (this.pressure && this.used <= this.lowWater) {
            this.pressure = false
            this.onPressure(false)
        }
    }
}

/** A bounded, batched sink for zmodem.js' synchronous `on_input` callback */
export class ZModemWriteBuffer {
    /** Rejects with the first write error or the reason given to {@link abort} */
    readonly failed: Promise<never>
    private rejectFailed!: (error: Error) => void
    private error: Error|null = null
    private partial: Uint8Array|null = null
    private partialLength = 0
    private queue: Uint8Array[] = []
    private draining: Promise<void>|null = null

    constructor (
        private write: (data: Uint8Array) => Promise<void>,
        private budget: ZModemWriteBudget,
        private batchSize = WRITE_BATCH_SIZE,
    ) {
        this.failed = new Promise((_, reject) => { this.rejectFailed = reject })
        this.failed.catch(() => null)
    }

    /** Copies `chunk`; throws once the buffer has failed or the budget is exhausted */
    push (chunk: ArrayLike<number>): void {
        let offset = 0
        while (offset < chunk.length) {
            if (this.error) {
                throw this.error
            }
            if (!this.partial) {
                this.budget.reserve(this.batchSize)
                this.partial = new Uint8Array(this.batchSize)
            }
            const count = Math.min(chunk.length - offset, this.batchSize - this.partialLength)
            const part = chunk instanceof Uint8Array ? chunk.subarray(offset, offset + count) : Array.prototype.slice.call(chunk, offset, offset + count)
            this.partial.set(part, this.partialLength)
            this.partialLength += count
            offset += count
            if (this.partialLength === this.batchSize) {
                this.enqueuePartial()
            }
        }
    }

    /** Writes out everything pushed so far */
    async finish (): Promise<void> {
        if (this.partial && !this.error) {
            this.enqueuePartial()
        }
        await this.draining
        if (this.error) {
            throw this.error
        }
    }

    /** Drops queued data; a write already in flight still completes */
    abort (reason: unknown): void {
        if (this.error) {
            return
        }
        this.error = reason instanceof Error ? reason : new Error(String(reason))
        if (this.partial) {
            this.budget.release(this.batchSize)
            this.partial = null
            this.partialLength = 0
        }
        this.budget.release(this.queue.length * this.batchSize)
        this.queue = []
        this.rejectFailed(this.error)
    }

    private enqueuePartial (): void {
        this.queue.push(this.partial!.subarray(0, this.partialLength))
        this.partial = null
        this.partialLength = 0
        this.draining ??= this.drain()
    }

    private async drain (): Promise<void> {
        while (this.queue.length && !this.error) {
            const batch = this.queue.shift()!
            try {
                await this.write(batch)
            } catch (error) {
                this.abort(error)
            } finally {
                this.budget.release(this.batchSize)
            }
        }
        this.draining = null
    }
}
