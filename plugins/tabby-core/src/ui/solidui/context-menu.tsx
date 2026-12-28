import { For, Show, omit, onCleanup } from 'solid-js'
import { ContextMenu as KContextMenu } from '@kobalte/core/context-menu'
import { DropdownMenu as KDropdownMenu } from '@kobalte/core/dropdown-menu'
import type { JSX } from '@solidjs/web'
import { cn } from './utils'

/** SolidUI's ContextMenu on Kobalte: the root; wrap the right-clickable area in `ContextMenuTrigger` */
export const ContextMenu = KContextMenu
/** The area whose right click opens the menu */
export const ContextMenuTrigger = KContextMenu.Trigger
/** Root of a submenu, holding a `ContextMenuSubTrigger` and a `ContextMenuSubContent` */
export const ContextMenuSub = KContextMenu.Sub
/** Groups related items */
export const ContextMenuGroup = KContextMenu.Group

const CONTENT = 'tabby-context-menu tw:z-[2000] tw:min-w-44 tw:max-h-[var(--kb-popper-content-available-height)] tw:overflow-y-auto tw:rounded-md tw:border tw:border-solid tw:border-border tw:bg-popover tw:p-1 tw:text-sm tw:text-popover-foreground tw:shadow-md tw:outline-none'
const ITEM = 'tabby-context-menu-item tw:relative tw:flex tw:cursor-pointer tw:select-none tw:items-center tw:gap-2 tw:rounded-sm tw:px-2 tw:py-1.5 tw:outline-none tw:data-highlighted:bg-accent tw:data-highlighted:text-accent-foreground tw:data-disabled:pointer-events-none tw:data-disabled:opacity-50'

type ContentProps = JSX.HTMLAttributes<HTMLDivElement> & { class?: string, onCloseAutoFocus?: (event: Event) => void }

/** The menu popup, in a portal */
export function ContextMenuContent (props: ContentProps): JSX.Element {
    const rest = omit(props, 'class')
    return <KContextMenu.Portal>
        <KContextMenu.Content {...rest as any} class={cn(CONTENT, props.class)} />
    </KContextMenu.Portal>
}

/** Props of `ContextMenuItem` */
export type ContextMenuItemProps = Omit<JSX.HTMLAttributes<HTMLDivElement>, 'onSelect'> & {
    class?: string
    /** Runs when the item is chosen */
    onSelect?: () => void
    disabled?: boolean
    /** Keep the menu open after selection */
    keepOpen?: boolean
    /** Text for typeahead when the children are not plain text */
    textValue?: string
    variant?: 'default' | 'destructive'
    /** Leaves room for an indicator, to align with checkbox items */
    inset?: boolean
}

/** A selectable row of the menu */
export function ContextMenuItem (props: ContextMenuItemProps): JSX.Element {
    const rest = omit(props, 'class', 'onSelect', 'keepOpen', 'variant', 'inset')
    return <KContextMenu.Item
        {...rest as any}
        closeOnSelect={!props.keepOpen}
        onSelect={() => props.onSelect?.()}
        class={cn(ITEM, props.inset && 'tw:ps-8', props.variant === 'destructive' && 'tw:text-destructive tw:data-highlighted:text-destructive', props.class)}
    />
}

/** Props of `ContextMenuCheckboxItem` */
export type ContextMenuCheckboxItemProps = Omit<ContextMenuItemProps, 'variant' | 'inset'> & { checked?: boolean }

/** A row with a check mark while `checked` */
export function ContextMenuCheckboxItem (props: ContextMenuCheckboxItemProps): JSX.Element {
    const rest = omit(props, 'class', 'onSelect', 'keepOpen', 'children', 'checked')
    return <KContextMenu.CheckboxItem
        {...rest as any}
        checked={!!props.checked}
        closeOnSelect={!props.keepOpen}
        onSelect={() => props.onSelect?.()}
        class={cn(ITEM, 'tw:ps-8', props.class)}
    >
        <span class='tw:absolute tw:left-2 tw:flex tw:size-3.5 tw:items-center tw:justify-center'>
            <KContextMenu.ItemIndicator>
                <svg viewBox='0 0 16 16' width='12' height='12' aria-hidden='true'><path d='m3 8.5 3.5 3.5 6.5-8' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round' /></svg>
            </KContextMenu.ItemIndicator>
        </span>
        {props.children}
    </KContextMenu.CheckboxItem>
}

/** The row that opens a submenu */
export function ContextMenuSubTrigger (props: Omit<ContextMenuItemProps, 'onSelect' | 'keepOpen' | 'variant'>): JSX.Element {
    const rest = omit(props, 'class', 'children', 'inset')
    return <KContextMenu.SubTrigger {...rest as any} class={cn(ITEM, 'tw:data-expanded:bg-accent', props.inset && 'tw:ps-8', props.class)}>
        {props.children}
        <svg class='tw:ms-auto' viewBox='0 0 16 16' width='12' height='12' aria-hidden='true'><path d='m6 3 5 5-5 5' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round' /></svg>
    </KContextMenu.SubTrigger>
}

/** The popup of a submenu, in a portal */
export function ContextMenuSubContent (props: ContentProps): JSX.Element {
    const rest = omit(props, 'class')
    return <KContextMenu.Portal>
        <KContextMenu.SubContent {...rest as any} class={cn(CONTENT, props.class)} />
    </KContextMenu.Portal>
}

/** A line between items */
export function ContextMenuSeparator (props: { class?: string }): JSX.Element {
    return <KContextMenu.Separator class={cn('tw:-mx-1 tw:my-1 tw:h-px tw:border-0 tw:bg-border', props.class)} />
}

/** A non-interactive heading row */
export function ContextMenuLabel (props: { class?: string, inset?: boolean, children?: JSX.Element }): JSX.Element {
    return <div class={cn('tabby-context-menu-label tw:flex tw:items-center tw:gap-2 tw:px-2 tw:py-1.5 tw:text-xs tw:font-semibold tw:text-muted-foreground', props.inset && 'tw:ps-8', props.class)}>{props.children}</div>
}

/** Right-aligned hint (a hotkey, a count) inside an item */
export function ContextMenuShortcut (props: { class?: string, children?: JSX.Element }): JSX.Element {
    return <span class={cn('tw:ms-auto tw:ps-4 tw:text-xs tw:tracking-widest tw:text-muted-foreground', props.class)}>{props.children}</span>
}

/** One entry of a data-driven menu; the shape of `PlatformService.popupContextMenu()` items */
export type ContextMenuEntry = {
    sublabel?: string
    enabled?: boolean
    checked?: boolean
    submenu?: ContextMenuEntry[]
    /** Runs when the entry is chosen */
    click?: () => void
} & ({ type: 'separator', label?: string } | { type?: 'normal' | 'submenu' | 'checkbox' | 'radio', label: string })

/** Renders data-driven entries inside a `ContextMenuContent` or `ContextMenuSubContent` */
export function ContextMenuEntries (props: { items: ContextMenuEntry[] }): JSX.Element {
    const inset = () => props.items.some(x => x.type === 'checkbox' || x.type === 'radio')
    return <For each={props.items}>{item => {
        if (item.type === 'separator') {
            return <ContextMenuSeparator />
        }
        if (item.submenu?.length) {
            return <ContextMenuSub overlap gutter={4}>
                <ContextMenuSubTrigger disabled={item.enabled === false} inset={inset()}>{item.label}</ContextMenuSubTrigger>
                <ContextMenuSubContent>
                    <ContextMenuEntries items={item.submenu} />
                </ContextMenuSubContent>
            </ContextMenuSub>
        }
        const hint = <Show when={item.sublabel}><ContextMenuShortcut>{item.sublabel}</ContextMenuShortcut></Show>
        if (item.type === 'checkbox' || item.type === 'radio') {
            return <ContextMenuCheckboxItem checked={item.checked} disabled={item.enabled === false} onSelect={() => item.click?.()}>
                {item.label}{hint}
            </ContextMenuCheckboxItem>
        }
        return <ContextMenuItem disabled={item.enabled === false} inset={inset()} onSelect={() => item.click?.()}>
            {item.label}{hint}
        </ContextMenuItem>
    }}</For>
}

/** Props of `PointContextMenu` */
export interface PointContextMenuProps {
    x: number
    y: number
    /** Called when the menu closes; stop rendering it then */
    onClose: () => void
    children?: JSX.Element
    class?: string
}

/**
 * A context menu opened at a point by code rather than by a `ContextMenuTrigger`, for menus
 * whose right-click is handled elsewhere (an xterm canvas, a tree row). Render it while open.
 */
export function PointContextMenu (props: PointContextMenuProps): JSX.Element {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    // there is no trigger to return to: give focus back to what had it (the terminal) once the menu
    // is gone, unless the chosen item moved it somewhere
    onCleanup(() => setTimeout(() => {
        const active = document.activeElement
        if (previousFocus?.isConnected && (!active || active === document.body)) {
            previousFocus.focus()
        }
    }))
    // ContextMenu's root can't be controlled (it only opens from its trigger); DropdownMenu's can, and
    // the menu parts are the same
    return <KDropdownMenu
        open
        modal={false}
        preventScroll={false}
        placement='right-start'
        gutter={2}
        shift={2}
        getAnchorRect={() => ({ x: props.x, y: props.y, width: 0, height: 0 })}
        onOpenChange={open => {
            if (!open) {
                props.onClose()
            }
        }}
    >
        <ContextMenuContent
            class={props.class}
            onContextMenu={(e: MouseEvent) => e.preventDefault()}
            onCloseAutoFocus={(e: Event) => e.preventDefault()}
        >
            {props.children}
        </ContextMenuContent>
    </KDropdownMenu>
}
