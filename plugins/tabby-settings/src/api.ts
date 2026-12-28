import type { Observable } from 'rxjs'
import type { ViewComponent } from 'tabby-core'

/**
 * Extend to add your own settings tabs.
 *
 * `getComponentType()` returns a Solid component with no props (it may be
 * `lazy()`). It is rendered inside the settings tab under the root injector,
 * so it reads services with `useService()`. Return `null` to hide the page.
 *
 * ```ts
 * @Injectable()
 * export class MySettingsTabProvider extends SettingsTabProvider {
 *     id = 'my-plugin'
 *     icon = 'nf-fa-puzzle_piece'
 *     title = 'My plugin'
 *     getComponentType () { return MySettingsTab }
 * }
 * // definePlugin({ providers: [{ provide: SettingsTabProvider, useClass: MySettingsTabProvider, multi: true }] })
 * ```
 */
export abstract class SettingsTabProvider {
    id: string
    /** A Nerd Font class (`nf-md-cog`); a bare Font Awesome name (`cog`) still works */
    icon: string
    title: string
    weight = 0
    prioritized = false

    /** The component to render as the page, or `null` to hide it */
    getComponentType (): ViewComponent<any>|null {
        return null
    }
}

/**
 * Data a plugin keeps outside `config.yaml` that config sync should carry too. It travels in the
 * synced document under `key`, which also names its toggle in `configSync.parts`; when the config
 * is encrypted, it travels encrypted with the vault.
 */
export abstract class ConfigSyncPartProvider {
    /** A top-level key that is not a config key (`highlighting`) */
    key: string
    /** Label of its toggle, a translation key */
    title: string
    /** The data to upload, or `null` to leave the synced copy as it is (e.g. when it already lives in the config) */
    abstract read (): Promise<unknown>
    /** Replaces the local data with a downloaded copy */
    abstract write (data: unknown): Promise<void>
    /** Fires after the local data changes, for automatic upload */
    abstract get changed$ (): Observable<void>
}

export * from './components/settingsForm'
