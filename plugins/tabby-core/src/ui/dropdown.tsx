import { omit } from 'solid-js'
import { DropdownMenu } from '@kobalte/core/dropdown-menu'
import type { JSX } from '@solidjs/web'
import { cn } from './solidui/utils'

type Placement = 'top' | 'bottom' | 'left' | 'right' | 'top-start' | 'top-end' | 'bottom-start' | 'bottom-end' | 'left-start' | 'left-end' | 'right-start' | 'right-end'

/** Props of `Dropdown` */
export interface DropdownProps {
    children?: JSX.Element
    /** Controlled open state (optional) */
    open?: boolean
    /** Runs when the menu opens or closes */
    onOpenChange?: (open: boolean) => void
    /** ngbDropdown `placement`; default `bottom-start` */
    placement?: Placement
    /** Distance from the toggle in px */
    gutter?: number
    /** Close when an item is selected (ngbDropdown `autoClose`), default true */
    modal?: boolean
}

/**
 * Dropdown menu on Kobalte's DropdownMenu (keyboard navigation,
 * typeahead, focus return, aria). Replaces `ngbDropdown`:
 *
 * ```tsx
 * <Dropdown>
 *     <Dropdown.Toggle class={buttonVariants({ variant: 'ghost', size: 'icon' })}>
 *         <i class='nf nf-fa-ellipsis_vertical' />
 *     </Dropdown.Toggle>
 *     <Dropdown.Menu>
 *         <Dropdown.Item onSelect={rename}>{t('Rename')}</Dropdown.Item>
 *         <Dropdown.Divider />
 *         <Dropdown.Item onSelect={remove} class='tw:text-destructive'>{t('Delete')}</Dropdown.Item>
 *     </Dropdown.Menu>
 * </Dropdown>
 * ```
 */
export function Dropdown (props: DropdownProps): JSX.Element {
    return <DropdownMenu
        open={props.open}
        onOpenChange={props.onOpenChange}
        placement={props.placement ?? 'bottom-start'}
        gutter={props.gutter ?? 2}
        modal={props.modal ?? false}
        preventScroll={false}
    >
        {props.children}
    </DropdownMenu>
}

/** Props of `Dropdown.Toggle` */
export interface DropdownToggleProps extends JSX.HTMLAttributes<HTMLButtonElement> {
    /** Render as another element, e.g. `'a'` */
    as?: 'button' | 'a' | 'div' | 'span'
    /** Adds a caret after the label, default false */
    caret?: boolean
    disabled?: boolean
}

const CARET = "tw:after:ml-1.5 tw:after:inline-block tw:after:border-x-4 tw:after:border-b-0 tw:after:border-t-4 tw:after:border-solid tw:after:border-x-transparent tw:after:border-t-current tw:after:align-middle tw:after:content-['']"

/** Menu and row classes, shared with Typeahead's popup */
export const MENU = 'tabby-dropdown-menu tw:z-[2000] tw:min-w-40 tw:overflow-y-auto tw:rounded-md tw:border tw:border-solid tw:border-border tw:bg-popover tw:p-1 tw:text-sm tw:text-popover-foreground tw:shadow-md tw:outline-none'
export const ITEM = 'tabby-dropdown-item tw:relative tw:flex tw:w-full tw:cursor-pointer tw:select-none tw:items-center tw:gap-2 tw:rounded-sm tw:border-0 tw:bg-transparent tw:px-2 tw:py-1.5 tw:text-left tw:text-popover-foreground tw:outline-none tw:data-highlighted:bg-accent tw:data-disabled:pointer-events-none tw:data-disabled:opacity-50'
export const ITEM_ACTIVE = 'tw:bg-primary tw:text-primary-foreground tw:data-highlighted:bg-primary'

function DropdownToggle (props: DropdownToggleProps): JSX.Element {
    const rest = omit(props, 'class', 'caret', 'as')
    return <DropdownMenu.Trigger
        as={props.as ?? 'button'}
        {...rest as any}
        class={cn(props.caret && CARET, props.class)}
    />
}

/** Props of `Dropdown.Menu` */
export interface DropdownMenuProps extends JSX.HTMLAttributes<HTMLDivElement> {
    /** Keep the menu inside the toggle's parent instead of a portal on `<body>` */
    inline?: boolean
    /** Kobalte's focus-outside handler; `preventDefault()` keeps the menu open when focus moves away */
    onFocusOutside?: (event: Event) => void
}

function Menu (props: DropdownMenuProps): JSX.Element {
    const rest = omit(props, 'class', 'inline')
    const content = () => <DropdownMenu.Content {...rest as any} class={cn(MENU, props.class)} />
    return props.inline ? content() : <DropdownMenu.Portal>{content()}</DropdownMenu.Portal>
}

/** Props of `Dropdown.Item` */
export interface DropdownItemProps extends Omit<JSX.HTMLAttributes<HTMLDivElement>, 'onSelect'> {
    /** Runs when the item is chosen */
    onSelect?: () => void
    disabled?: boolean
    /** Keep the menu open after selection */
    keepOpen?: boolean
    active?: boolean
    /** Text used for typeahead when children are not plain text */
    textValue?: string
}

function Item (props: DropdownItemProps): JSX.Element {
    const rest = omit(props, 'class', 'onSelect', 'keepOpen', 'active', 'disabled')
    return <DropdownMenu.Item
        {...rest as any}
        disabled={props.disabled}
        closeOnSelect={!props.keepOpen}
        onSelect={() => props.onSelect?.()}
        class={cn(ITEM, props.active && ITEM_ACTIVE, props.class)}
    />
}

function Divider (): JSX.Element {
    return <DropdownMenu.Separator as='div' class='tabby-dropdown-divider tw:-mx-1 tw:my-1 tw:h-px tw:bg-border' />
}

function Header (props: { children?: JSX.Element, class?: string }): JSX.Element {
    return <div class={cn('tabby-dropdown-header tw:px-2 tw:py-1.5 tw:text-xs tw:font-semibold tw:text-muted-foreground', props.class)}>{props.children}</div>
}

/** The button that opens the menu; goes inside `Dropdown` */
Dropdown.Toggle = DropdownToggle
/** The popup holding the items, portalled to `<body>` unless `inline`; goes inside `Dropdown` */
Dropdown.Menu = Menu
/** A selectable row of `Dropdown.Menu` */
Dropdown.Item = Item
/** A separator line between items */
Dropdown.Divider = Divider
/** A non-selectable heading above items */
Dropdown.Header = Header
