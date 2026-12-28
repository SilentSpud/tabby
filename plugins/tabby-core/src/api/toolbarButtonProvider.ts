/**
 * See {@link ToolbarButtonProvider}
 */
export interface ToolbarButton {
    /**
     * Raw SVG icon code
     */
    icon?: string

    title: string

    weight?: number

    /** Called when the button is clicked. */
    click?: () => void

    /** Loads nested buttons. */
    submenu?: () => Promise<ToolbarButton[]>

    /** @hidden */
    submenuItems?: ToolbarButton[]
}

/**
 * Extend to add buttons to the toolbar
 */
export abstract class ToolbarButtonProvider {
    /** Return the buttons to offer. Called again each time commands are collected. */
    abstract provide (): ToolbarButton[]
}

/** @deprecated use {@link ToolbarButton} */
export type IToolbarButton = ToolbarButton
