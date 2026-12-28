import { Observable, Subject } from 'rxjs'
import { Injector } from '../di'
import { Logger, LogService } from '../services/log.service'

/** The OS the app presents itself as running on. */
export enum Platform {
    Linux = 'Linux',
    macOS = 'macOS',
    Windows = 'Windows',
    Web = 'Web',
}

/**
 * Provides interaction with the main process
 */
export abstract class HostAppService {
    /** The platform the app runs on. */
    abstract get platform (): Platform
    /** The platform whose config defaults and platform-specific settings apply. */
    abstract get configPlatform (): Platform

    protected settingsUIRequest = new Subject<void>()
    protected configChangeBroadcast = new Subject<void>()
    protected logger: Logger

    /**
     * Fired when Preferences is selected in the macOS menu
     */
    get settingsUIRequest$ (): Observable<void> { return this.settingsUIRequest }

    /**
     * Fired when another window modified the config file
     */
    get configChangeBroadcast$ (): Observable<void> { return this.configChangeBroadcast }

    constructor (
        injector: Injector,
    ) {
        this.logger = injector.get(LogService).create('hostApp')
    }

    /** Open another app window. */
    abstract newWindow (): void

    /** Tells the host the UI is ready, so it can show the window and deliver the startup command line. */
    emitReady (): void { }

    /** Restart the application. */
    abstract relaunch (): void

    /** Exit the application. */
    abstract quit (): void
}
