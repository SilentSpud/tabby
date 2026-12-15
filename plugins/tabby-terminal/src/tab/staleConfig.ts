/**
 * Applies config and theme changes to a terminal tab now if it is shown, else once it is:
 * configure() measures the font and reads the layout, so not on every tab switch
 */
export class StaleConfig {
    /** The config or a theme changed since the last configure() */
    private stale = true

    constructor (
        private configure: () => void,
        private visible: () => boolean,
    ) { }

    changed (): void {
        this.stale = true
        if (this.visible()) {
            this.configure()
        }
    }

    /** The tab was focused or shown */
    shown (): void {
        if (this.stale) {
            this.configure()
        }
    }

    /** configure() ran; `applied` when there was a frontend to apply it to */
    configured (applied: boolean): void {
        this.stale = !applied
    }
}
