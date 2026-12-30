import type { MenuItemOptions } from 'tabby-core'
import { BaseTerminalTabComponent } from './baseTerminalTab.component'

/**
 * Extend to add more terminal context menu items
 * @deprecated Use tabby-core's `CommandProvider` with `CommandLocation.TabBodyMenu`
 */
export abstract class TerminalContextMenuItemProvider {
    weight: number

    /** Return the items to add to the context menu of `tab`; called each time the menu is built. */
    abstract getItems (tab: BaseTerminalTabComponent<any>): Promise<MenuItemOptions[]>
}
