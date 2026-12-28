/** An item of a context menu; every item but a separator needs a `label`. */
export type MenuItemOptions = {
    sublabel?: string
    enabled?: boolean
    checked?: boolean
    submenu?: MenuItemOptions[]
    /** Called when the item is chosen. */
    click?: () => void

    /** @hidden */
    commandLabel?: string
} & ({
    type: 'separator',
    label?: string,
} | {
    type?: 'normal' | 'submenu' | 'checkbox' | 'radio',
    label: string,
})
