import { Observable, Subject } from 'rxjs'

/** A monitor the window can be docked to. */
export abstract class Screen {
    id: number
    name?: string
}

/** Docks the window to a screen edge; implemented by the platform adapter. */
export abstract class DockingService {
    /** Emits when the set of monitors or their layout changes. */
    get screensChanged$ (): Observable<void> { return this.screensChanged }
    protected screensChanged = new Subject<void>()

    /** Apply the `appearance.dock*` settings to the window. */
    abstract dock (): void
    /** The monitors currently known. */
    abstract getScreens (): Screen[]
}
