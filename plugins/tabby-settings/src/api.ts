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

    getComponentType (): ViewComponent<any>|null {
        return null
    }
}
