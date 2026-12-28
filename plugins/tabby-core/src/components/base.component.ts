import { Observable, Subscription, Subject } from 'rxjs'

interface CancellableEvent {
    element: HTMLElement
    event: string
    handler: EventListenerOrEventListenerObject
    options?: boolean|AddEventListenerOptions
}

/** Collects RxJS subscriptions and DOM listeners so they can all be ended at once. */
export class SubscriptionContainer {
    private subscriptions: Subscription[] = []
    private events: CancellableEvent[] = []

    /** Whether nothing is currently held. */
    isEmpty (): boolean {
        return this.events.length === 0 && this.subscriptions.length === 0
    }

    /** Adds a DOM listener that `cancelAll` removes. */
    addEventListener (element: HTMLElement, event: string, handler: EventListenerOrEventListenerObject, options?: boolean|AddEventListenerOptions): void {
        element.addEventListener(event, handler, options)
        this.events.push({
            element,
            event,
            handler,
            options,
        })
    }

    /** Subscribes, keeping the subscription for `cancelAll`. */
    subscribe <T> (observable: Observable<T>, handler: (v: T) => void): void {
        this.subscriptions.push(observable.subscribe(handler))
    }

    /** Unsubscribes and removes everything held; the container can be reused. */
    cancelAll (): void {
        for (const s of this.subscriptions) {
            s.unsubscribe()
        }
        for (const e of this.events) {
            e.element.removeEventListener(e.event, e.handler, e.options)
        }
        this.subscriptions = []
        this.events = []
    }
}

/** Base of classes that own subscriptions and listeners ending with them. */
export class BaseComponent {
    /** Emits once, when `onDestroy` runs. */
    protected get destroyed$ (): Observable<void> { return this._destroyed }
    private _destroyed = new Subject<void>()
    private _subscriptionContainer = new SubscriptionContainer()

    /** Adds a DOM listener that is removed on destroy. */
    addEventListenerUntilDestroyed (element: HTMLElement, event: string, handler: EventListenerOrEventListenerObject, options?: boolean|AddEventListenerOptions): void {
        this._subscriptionContainer.addEventListener(element, event, handler, options)
    }

    /** Subscribes until destroy. */
    subscribeUntilDestroyed <T> (observable: Observable<T>, handler: (v: T) => void): void {
        this._subscriptionContainer.subscribe(observable, handler)
    }

    /** Runs before the first render, once inputs are assigned. Override and call `super.onInit()` */
    onInit (): void|Promise<void> { }

    /** Ends the subscriptions and listeners added above. Override and call `super.onDestroy()` */
    onDestroy (): void {
        this._destroyed.next()
        this._destroyed.complete()
        this._subscriptionContainer.cancelAll()
    }

    // The ng names are what the host calls, so old overrides that call super still reach the new ones

    /** @deprecated use {@link onInit} */
    ngOnInit (): void|Promise<void> {
        return this.onInit()
    }

    /** @deprecated use {@link onDestroy} */
    ngOnDestroy (): void {
        this.onDestroy()
    }
}
