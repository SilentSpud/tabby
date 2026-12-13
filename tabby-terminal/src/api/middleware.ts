import { BehaviorSubject, Subject, Observable, Subscription, combineLatest, distinctUntilChanged, map } from 'rxjs'
import { SubscriptionContainer } from 'tabby-core'

export class SessionMiddleware {
    get outputToSession$ (): Observable<Uint8Array> { return this.outputToSession }
    get outputToTerminal$ (): Observable<Uint8Array> { return this.outputToTerminal }
    /** While true, the session holds back stream credit so the remote side slows down */
    get backpressure$ (): Observable<boolean> { return this.backpressure }

    protected outputToSession = new Subject<Uint8Array>()
    protected outputToTerminal = new Subject<Uint8Array>()
    private backpressure = new BehaviorSubject(false)

    feedFromSession (data: Uint8Array): void {
        this.outputToTerminal.next(data)
    }

    feedFromTerminal (data: Uint8Array): void {
        this.outputToSession.next(data)
    }

    protected setBackpressure (on: boolean): void {
        if (this.backpressure.value !== on && !this.backpressure.closed) {
            this.backpressure.next(on)
        }
    }

    close (): void {
        this.setBackpressure(false)
        this.backpressure.complete()
        this.outputToSession.complete()
        this.outputToTerminal.complete()
    }
}

export class SessionMiddlewareStack extends SessionMiddleware {
    private stack: SessionMiddleware[] = []
    private subs = new SubscriptionContainer()
    private pressureSub: Subscription|null = null

    constructor () {
        super()
        this.push(new SessionMiddleware())
    }

    push (middleware: SessionMiddleware): void {
        this.stack.push(middleware)
        this.relink()
    }

    unshift (middleware: SessionMiddleware): void {
        this.stack.unshift(middleware)
        this.relink()
    }

    remove (middleware: SessionMiddleware): void {
        this.stack = this.stack.filter(m => m !== middleware)
        this.relink()
    }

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
