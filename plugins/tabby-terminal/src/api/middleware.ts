import { BehaviorSubject, Subject, Observable, Subscription, combineLatest, distinctUntilChanged, map } from 'rxjs'
import { SubscriptionContainer } from 'tabby-core'

/**
 * One stage of a session's byte pipeline, passing data through unchanged unless overridden.
 * Subclass it to rewrite, inspect or inject data in either direction.
 */
export class SessionMiddleware {
    /** Bytes heading to the session (input): whatever this stage passes on or injects toward the program or remote side. */
    get outputToSession$ (): Observable<Uint8Array> { return this.outputToSession }
    /** Bytes heading to the terminal (output): whatever this stage passes on or injects toward the screen. */
    get outputToTerminal$ (): Observable<Uint8Array> { return this.outputToTerminal }
    /** While true, the session holds back stream credit so the remote side slows down */
    get backpressure$ (): Observable<boolean> { return this.backpressure }

    protected outputToSession = new Subject<Uint8Array>()
    protected outputToTerminal = new Subject<Uint8Array>()
    private backpressure = new BehaviorSubject(false)

    /** Takes output coming from the session. Override to transform it, emitting on `outputToTerminal` what should continue to the screen. */
    feedFromSession (data: Uint8Array): void {
        this.outputToTerminal.next(data)
    }

    /** Takes input coming from the terminal. Override to transform it, emitting on `outputToSession` what should continue to the session. */
    feedFromTerminal (data: Uint8Array): void {
        this.outputToSession.next(data)
    }

    /** Asks the session to stop acknowledging output (true) until this stage can take more (false). */
    protected setBackpressure (on: boolean): void {
        if (this.backpressure.value !== on && !this.backpressure.closed) {
            this.backpressure.next(on)
        }
    }

    /** Releases backpressure and completes the streams. Overrides must call `super.close()`, after emitting anything still buffered. */
    close (): void {
        this.setBackpressure(false)
        this.backpressure.complete()
        this.outputToSession.complete()
        this.outputToTerminal.complete()
    }
}

/** A chain of middlewares acting as one. Session output passes from the first to the last, terminal input from the last to the first. */
export class SessionMiddlewareStack extends SessionMiddleware {
    private stack: SessionMiddleware[] = []
    private subs = new SubscriptionContainer()
    private pressureSub: Subscription|null = null

    constructor () {
        super()
        this.push(new SessionMiddleware())
    }

    /** Adds a stage at the terminal end: it sees output last and input first. */
    push (middleware: SessionMiddleware): void {
        this.stack.push(middleware)
        this.relink()
    }

    /** Adds a stage at the session end: it sees output first and input last. */
    unshift (middleware: SessionMiddleware): void {
        this.stack.unshift(middleware)
        this.relink()
    }

    /** Takes a stage out of the chain without closing it. */
    remove (middleware: SessionMiddleware): void {
        this.stack = this.stack.filter(m => m !== middleware)
        this.relink()
    }

    /** Closes `middleware` and puts `newMiddleware` in its place, or appends it at the terminal end if `middleware` is not in the chain. */
    replace (middleware: SessionMiddleware, newMiddleware: SessionMiddleware): void {
        const index = this.stack.indexOf(middleware)
        if (index >= 0) {
            this.stack[index].close()
            this.stack[index] = newMiddleware
        } else {
            this.stack.push(newMiddleware)
        }
        this.relink()
    }

    feedFromSession (data: Uint8Array): void {
        this.stack[0].feedFromSession(data)
    }

    feedFromTerminal (data: Uint8Array): void {
        this.stack[this.stack.length - 1].feedFromTerminal(data)
    }

    /** Closes every stage, then the stack itself. */
    close (): void {
        for (const m of this.stack) {
            m.close()
        }
        this.subs.cancelAll()
        this.pressureSub?.unsubscribe()
        super.close()
    }

    private relink () {
        this.subs.cancelAll()

        for (let i = 0; i < this.stack.length - 1; i++) {
            this.subs.subscribe(
                this.stack[i].outputToTerminal$,
                x => this.stack[i + 1].feedFromSession(x),
            )
        }
        this.subs.subscribe(
            this.stack[this.stack.length - 1].outputToTerminal$,
            x => this.outputToTerminal.next(x),
        )

        for (let i = this.stack.length - 2; i >= 0; i--) {
            this.subs.subscribe(
                this.stack[i + 1].outputToSession$,
                x => this.stack[i].feedFromTerminal(x),
            )
        }
        this.subs.subscribe(
            this.stack[0].outputToSession$,
            x => this.outputToSession.next(x),
        )

        // A removed middleware's pressure is dropped with it
        this.pressureSub?.unsubscribe()
        this.pressureSub = combineLatest(this.stack.map(m => m.backpressure$)).pipe(
            map(states => states.some(x => x)),
            distinctUntilChanged(),
        ).subscribe(on => this.setBackpressure(on))
    }
}
