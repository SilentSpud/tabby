/** How many lost GPU contexts a pane recovers from within the window before it settles on the DOM renderer */
export const MAX_WEBGL_RECOVERY_ATTEMPTS = 3
export const WEBGL_RECOVERY_WINDOW_MS = 10 * 60 * 1000

/**
 * Sliding-window budget for recreating the WebGL renderer. A loss loop still ends on the DOM
 * renderer, but isolated losses (sleep, driver resets, the web view's context cap) hours apart
 * never downgrade a pane for good: attempts age out and the budget re-arms.
 */
export class WebglRecoveryBudget {
    private attempts: number[] = []

    constructor (
        private maxAttempts = MAX_WEBGL_RECOVERY_ATTEMPTS,
        private windowMs = WEBGL_RECOVERY_WINDOW_MS,
        private now: () => number = Date.now,
    ) { }

    /** Records an attempt and returns true if one is left in the window */
    trySpend (): boolean {
        const cutoff = this.now() - this.windowMs
        this.attempts = this.attempts.filter(t => t > cutoff)
        if (this.attempts.length >= this.maxAttempts) {
            return false
        }
        this.attempts.push(this.now())
        return true
    }
}
