/**
 * What is left of Angular's change-detection zone in the ported code.
 *
 * Solid has no zone: the objects that used one now take a `ChangeZone` whose
 * `run()` does the work and then tells the owner that its state changed
 * (a ReactiveController's `$changed()`).
 */
export interface ChangeZone {
    run<T> (work: () => T): T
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
    }
}
