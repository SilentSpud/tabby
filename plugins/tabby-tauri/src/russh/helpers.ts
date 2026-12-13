import { Observable, Subject } from 'rxjs'

/** Same as npm russh's `Destructible`. */
export class Destructible {
    private destructed = false

    protected destruct (): void {
        this.destructed = true
    }

    protected assertNotDestructed (): void {
        if (this.destructed) {
            throw new Error('Object has been destructed')
        }
    }
}

/**
 * Buffers values (and completion) until the first subscription, then replays them to it and
 * goes live - npm russh's `ChannelEventBuffer`, so nothing a channel receives before the
 * caller subscribes is lost. Later subscribers only see live values.
 */
export class BufferedSubject<T> {
    private subject = new Subject<T>()
    private buffer: T[] | null = []
    private completed = false

    readonly observable = new Observable<T>(subscriber => {
        const subscription = this.subject.subscribe(subscriber)
        const buffered = this.buffer
        if (buffered) {
            this.buffer = null
            for (const value of buffered) {
                this.subject.next(value)
            }
            if (this.completed) {
                this.subject.complete()
            }
        }
        return subscription
    })

    next (value: T): void {
        if (this.completed) {
            return
        }
        if (this.buffer) {
            this.buffer.push(value)
        } else {
            this.subject.next(value)
        }
    }

    complete (): void {
        if (this.completed) {
            return
        }
        this.completed = true
        if (!this.buffer) {
            this.subject.complete()
        }
    }
}
