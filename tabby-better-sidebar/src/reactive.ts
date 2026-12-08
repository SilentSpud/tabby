import { getObserver } from 'solid-js'
import { Version } from 'tabby-core'

/**
 * Angular-style change detection for the sidebar's big component classes.
 *
 * The tree and the SFTP browser were Angular components of several thousand
 * lines each, whose templates read plain mutable fields and relied on zone.js
 * to re-render after every event, timer and promise. Rewriting that state as
 * signals would mean rewriting the logic. Instead the classes became plain
 * *controllers* (CONTRACTS 3.6 calls the same split "tab class + view"), and
 * this base class makes their state readable from Solid:
 *
 * - The constructor returns a `Proxy` of the instance, so `this` in the
 *   subclass, its methods and its callbacks is the proxy.
 * - Every property read through the proxy calls `version.track()`: a view
 *   expression that reads `ctrl.anything` re-runs when the version changes.
 * - Every write through the proxy, and every method call made outside a
 *   tracking scope (event handlers, timers, subscriptions), bumps the
 *   version once the current task is done; a method that returns a promise
 *   bumps again when it settles. In-place mutations (`map.set()`,
 *   `array.push()`) are covered because they happen inside methods.
 * - Calls and writes made while Solid is computing (a getter or a method
 *   used by a template) never bump, so a template cannot loop on itself.
 *
 * Objects reached *through* the controller (a group of the tree) are not
 * proxied: a view that reads `group.collapsed` wraps it as
 * `ctrl.w(group).collapsed`, which tracks the version too.
 */
export abstract class ReactiveController {
    /** Bumped after every change, see above. */
    readonly $version: Version
    /** Runs `work` without scheduling a render (for calls made from effects, which would otherwise loop). */
    readonly $quiet: <T>(work: () => T) => T

    constructor () {
        const version = new Version('sidebar-controller')
        // Set on the raw object (the proxy does not exist yet)
        this.$version = version
        let scheduled = false
        let quiet = 0
        this.$quiet = <T>(work: () => T): T => {
            quiet++
            try {
                return work()
            } finally {
                quiet--
            }
        }
        const schedule = (): void => {
            if (scheduled || quiet) {
                return
            }
            scheduled = true
            queueMicrotask(() => {
                scheduled = false
                version.bump()
            })
        }
        const wrappers = new WeakMap<(...args: any[]) => any, (...args: any[]) => any>()
        const wrap = (fn: (...args: any[]) => any) => {
            let w = wrappers.get(fn)
            if (!w) {
                w = function (this: any, ...args: any[]) {
                    const result = fn.apply(this, args)
                    if (!getObserver()) {
                        schedule()
                        if (result && typeof result.then === 'function') {
                            result.then(schedule, schedule)
                        }
                    }
                    return result
                }
                wrappers.set(fn, w)
            }
            return w
        }
        return new Proxy(this, {
            get (target, key, receiver) {
                if (typeof key === 'string' && !key.startsWith('$')) {
                    version.track()
                }
                const value: any = Reflect.get(target, key, receiver)
                if (typeof value === 'function' && key !== 'constructor' && typeof key === 'string' && !key.startsWith('$')
                    && !Object.prototype.hasOwnProperty.call(target, key)) {
                    return wrap(value)
                }
                return value
            },
            set (target, key, value, receiver) {
                const old = (target as any)[key]
                const ok = Reflect.set(target, key, value, receiver)
                if (!Object.is(old, value) && !getObserver()) {
                    schedule()
                }
                return ok
            },
        })
    }

    /** Reads the version: `ctrl.w(item).field` in a view tracks changes to plain objects reached through the controller. */
    w<T> (item: T): T {
        this.$version.track()
        return item
    }

    /** Forces a re-render, for changes made to objects the controller does not own. */
    $changed (): void {
        this.$version.bump()
    }
}
