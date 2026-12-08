/* eslint-disable @typescript-eslint/no-explicit-any */

type Listener = (...args: any[]) => void

interface Wrapped extends Listener {
    listener?: Listener
}

/** The subset of Node's `EventEmitter` the `net` and `serialport` shims need. */
export class EventEmitter {
    private eventListeners = new Map<string, Wrapped[]>()

    on (event: string, listener: Listener): this {
        const list = this.eventListeners.get(event) ?? []
        list.push(listener)
        this.eventListeners.set(event, list)
        this.listenerAdded(event)
        return this
    }

    addListener (event: string, listener: Listener): this {
        return this.on(event, listener)
    }

    once (event: string, listener: Listener): this {
        const wrapped: Wrapped = (...args: any[]) => {
            this.off(event, wrapped)
            listener.apply(this, args)
        }
        wrapped.listener = listener
        return this.on(event, wrapped)
    }

    off (event: string, listener: Listener): this {
        const list = this.eventListeners.get(event)
        if (list) {
            const index = list.findIndex(x => x === listener || x.listener === listener)
            if (index !== -1) {
                list.splice(index, 1)
            }
        }
        return this
    }

    removeListener (event: string, listener: Listener): this {
        return this.off(event, listener)
    }

    removeAllListeners (event?: string): this {
        if (event === undefined) {
            this.eventListeners.clear()
        } else {
            this.eventListeners.delete(event)
        }
        return this
    }

    listenerCount (event: string): number {
        return this.eventListeners.get(event)?.length ?? 0
    }

    emit (event: string, ...args: any[]): boolean {
        const list = this.eventListeners.get(event)
        if (!list?.length) {
            if (event === 'error') {
                // Node would throw here; these events come from async callbacks, where a throw
                // would only become an unhandled exception.
                console.error('Unhandled error event', args[0])
            }
            return false
        }
        for (const listener of [...list]) {
            listener.apply(this, args)
        }
        return true
    }

    /** Hook for subclasses (a `data` listener switches a socket to flowing mode). */
    // eslint-disable-next-line @typescript-eslint/no-unused-vars, @typescript-eslint/no-empty-function
    protected listenerAdded (_event: string): void { }
}
