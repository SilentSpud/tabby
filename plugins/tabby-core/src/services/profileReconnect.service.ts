import { Observable, Subject, Subscription, debounceTime, merge } from 'rxjs'
import { Injectable } from '../di'
import { SplitTabComponent } from '../components/splitTab.component'
import { Logger, LogService } from './log.service'
import { AppService } from './app.service'
import { ProfilesService } from './profiles.service'

/** localStorage: ids of the profiles open in the main window, tabs and tab-less connections alike */
const OPEN_PROFILES_KEY = 'openProfiles'

/**
 * Reopens the profiles marked {@link Profile.reconnectOnStart} that were open when Tabby closed.
 * Tab recovery already brings back whole tabs when it is on; this reconnects the rest, and the
 * profiles that run without a tab. Main window only, like tab recovery.
 */
@Injectable({ providedIn: 'root' })
export class ProfileReconnectService {
    /** Set once restore() has read the last session's list, which saving earlier would overwrite */
    private enabled = false
    private destroyed = false
    private runningChanged = new Subject<void>()
    private subscription: Subscription
    private logger: Logger

    constructor (
        private app: AppService,
        private profiles: ProfilesService,
        log: LogService,
    ) {
        this.logger = log.create('profileReconnect')
        this.subscription = merge(app.tabsChanged$, this.runningChanged as Observable<void>).pipe(debounceTime(1000)).subscribe(() => this.save())
    }

    /** Stops saving the list of open profiles. */
    ngOnDestroy (): void {
        this.destroyed = true
        this.subscription.unsubscribe()
    }

    /** For providers whose profiles run without a tab ({@link ProfileProvider.getRunningProfileIds}) */
    notifyRunningChanged (): void {
        this.runningChanged.next()
    }

    /** Profiles open now: in a tab or split pane, or running without one */
    getOpenProfileIds (): string[] {
        const ids = new Set<string>()
        for (const tab of this.app.tabs.flatMap(x => x instanceof SplitTabComponent ? x.getAllTabs() : [x])) {
            const id = (tab as { profile?: { id?: string } }).profile?.id
            if (id) {
                ids.add(id)
            }
        }
        for (const provider of this.profiles.getProviders()) {
            for (const id of provider.getRunningProfileIds?.() ?? []) {
                ids.add(id)
            }
        }
        return [...ids]
    }

    /** Stores which profiles are open, for {@link restore} on the next start. */
    save (): void {
        // restore() can still be awaiting a launch when the window's injector goes away
        if (this.enabled && !this.destroyed) {
            window.localStorage[OPEN_PROFILES_KEY] = JSON.stringify(this.getOpenProfileIds())
        }
    }

    /** Relaunches what the last session had open, skipping what tab recovery already reopened */
    async restore (): Promise<void> {
        const saved = this.readSaved()
        this.enabled = true
        const open = new Set(this.getOpenProfileIds())
        const profiles = await this.profiles.getProfiles()
        const launches: typeof profiles = []
        for (const id of saved) {
            const stored = profiles.find(x => x.id === id)
            if (!stored || open.has(id)) {
                continue
            }
            const profile = this.profiles.getConfigProxyForProfile(stored)
            // A quick connect profile would ask for its host at startup
            if (!profile.reconnectOnStart || profile.isQuickConnect || profile.isTemplate) {
                continue
            }
            launches.push(stored)
        }
        for (const stored of this.profiles.prepareLaunchBatch(launches)) {
            if (this.destroyed) {
                return
            }
            try {
                await this.profiles.launchProfile(stored)
            } catch (error) {
                this.logger.warn('Could not reconnect', stored.id, error)
            }
        }
        this.save()
    }

    private readSaved (): string[] {
        try {
            const ids = JSON.parse(window.localStorage[OPEN_PROFILES_KEY] ?? '[]')
            return Array.isArray(ids) ? ids.filter(x => typeof x === 'string') : []
        } catch {
            return []
        }
    }
}
