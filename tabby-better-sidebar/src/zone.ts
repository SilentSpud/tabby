/**
 * What is left of Angular's change-detection zone in the ported code.
 *
 * Angular needed `zone.run()` around work that resumed outside its zone
 * (russh promises, timers started with `runOutsideAngular`) so that a change
 * detection pass followed. Solid has no zone: the objects that used it now
 * take a `ChangeZone` whose `run()` does the work and then tells the owner
 * that its state changed (a ReactiveController's `$changed()`), and whose
 * `runOutsideAngular()` just runs it.
 */
export interface ChangeZone {
    run<T> (work: () => T): T
    runOutsideAngular<T> (work: () => T): T
}

export function changeZone (onChange: () => void = () => null): ChangeZone {
    return {
        run<T> (work: () => T): T {
            try {
                return work()
            } finally {
                onChange()
            }
        },
        runOutsideAngular<T> (work: () => T): T {
            return work()
        },
    }
}
