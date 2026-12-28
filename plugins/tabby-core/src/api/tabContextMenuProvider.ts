import { BaseTabComponent } from '../components/baseTab.component'
import { MenuItemOptions } from './menu'

/**
 * Extend to add items to the tab header's context menu
 */
export abstract class TabContextMenuItemProvider {
    weight = 0

    /** Return the items for `tab`; `tabHeader` is true for the menu of its header. Providers are ordered by `weight`. */
    abstract getItems (tab: BaseTabComponent, tabHeader?: boolean): Promise<MenuItemOptions[]>
}
