import { omit } from 'solid-js'
import { DropdownMenu } from '@kobalte/core/dropdown-menu'
import type { JSX } from '@solidjs/web'

type Placement = 'top' | 'bottom' | 'left' | 'right' | 'top-start' | 'top-end' | 'bottom-start' | 'bottom-end' | 'left-start' | 'left-end' | 'right-start' | 'right-end'

export interface DropdownProps {
    children?: JSX.Element
    /** Controlled open state (optional) */
    open?: boolean
    onOpenChange?: (open: boolean) => void
    /** ngbDropdown `placement`; default `bottom-start` */
    placement?: Placement
    /** Distance from the toggle in px */
    gutter?: number
    /** Close when an item is selected (ngbDropdown `autoClose`), default true */
    modal?: boolean
}

/**
 * Bootstrap dropdown on Kobalte's DropdownMenu (keyboard navigation,
 * typeahead, focus return, aria). Replaces `ngbDropdown`:
 *
 * ```tsx
 * <Dropdown>
 *     <Dropdown.Toggle class='btn btn-link'>
 *         <i class='nf nf-fa-ellipsis_vertical' />
 *     </Dropdown.Toggle>
 *     <Dropdown.Menu>
 *         <Dropdown.Item onSelect={rename}>{t('Rename')}</Dropdown.Item>
 *         <Dropdown.Divider />
 *         <Dropdown.Item onSelect={remove} class='text-danger'>{t('Delete')}</Dropdown.Item>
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

export interface DropdownToggleProps extends JSX.HTMLAttributes<HTMLButtonElement> {
    /** Render as another element, e.g. `'a'` */
    as?: 'button' | 'a' | 'div' | 'span'
    /** Adds Bootstrap's caret (`.dropdown-toggle`), default false */
    caret?: boolean
    disabled?: boolean
}

function DropdownToggle (props: DropdownToggleProps): JSX.Element {
    const rest = omit(props, 'class', 'caret', 'as')
    return <DropdownMenu.Trigger
        as={props.as ?? 'button'}
        {...rest as any}
        class={[props.class, { 'dropdown-toggle': !!props.caret }]}
    />
}

export interface DropdownMenuProps extends JSX.HTMLAttributes<HTMLDivElement> {
    /** Keep the menu inside the toggle's parent instead of a portal on `<body>` */
    inline?: boolean
    /** Kobalte's focus-outside handler; `preventDefault()` keeps the menu open when focus moves away */
    onFocusOutside?: (event: Event) => void
}

function Menu (props: DropdownMenuProps): JSX.Element {
    const rest = omit(props, 'class', 'inline')
    const content = () => <DropdownMenu.Content {...rest as any} class={['dropdown-menu', 'show', props.class]} />
    return props.inline ? content() : <DropdownMenu.Portal>{content()}</DropdownMenu.Portal>
}

export interface DropdownItemProps extends Omit<JSX.HTMLAttributes<HTMLDivElement>, 'onSelect'> {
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
        class={['dropdown-item', props.class, { active: !!props.active, disabled: !!props.disabled }]}
    />
}

function Divider (): JSX.Element {
    return <DropdownMenu.Separator as='div' class='dropdown-divider' />
}

function Header (props: { children?: JSX.Element, class?: string }): JSX.Element {
    return <div class={['dropdown-header', props.class]}>{props.children}</div>
}

Dropdown.Toggle = DropdownToggle
Dropdown.Menu = Menu
Dropdown.Item = Item
Dropdown.Divider = Divider
Dropdown.Header = Header
