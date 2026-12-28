import { omit } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { cn } from './utils'

/** Props of `List` */
export type ListProps = JSX.HTMLAttributes<HTMLDivElement> & {
    class?: string
    /** No frame or background: rows sit directly on the page (Bootstrap's `list-group-flush`) */
    flush?: boolean
}

/** A list of rows; replaces Bootstrap's `.list-group` */
export function List (props: ListProps): JSX.Element {
    const rest = omit(props, 'class', 'flush')
    return <div
        {...rest}
        class={cn(
            'tw:flex tw:flex-col',
            !props.flush && 'tw:overflow-hidden tw:rounded-md tw:border tw:border-solid tw:border-border tw:bg-card',
            props.class,
        )}
    />
}

const itemBase = 'tabby-list-item tw:flex tw:w-full tw:items-center tw:gap-2 tw:border-0 tw:bg-transparent tw:px-3 tw:py-2 tw:text-left tw:text-sm tw:text-foreground tw:no-underline'
const itemAction = 'tw:cursor-pointer tw:hover:bg-accent tw:focus-visible:bg-accent tw:focus-visible:outline-none'
const itemActive = 'tw:bg-primary tw:text-primary-foreground tw:hover:bg-primary'
const itemDisabled = 'tw:pointer-events-none tw:opacity-50'

/** Classes of a list row, for rows drawn by another element (`<a>`, a draggable) */
export function listItemClass (options: { action?: boolean, active?: boolean, disabled?: boolean } = {}, ...extra: (string | false | undefined)[]): string {
    return cn(itemBase, options.action && itemAction, options.active && itemActive, options.disabled && itemDisabled, ...extra)
}

/** Props of `ListItem` */
export type ListItemProps = JSX.HTMLAttributes<HTMLDivElement> & {
    class?: string
    /** Hover highlight and pointer (`list-group-item-action`) */
    action?: boolean
    active?: boolean
    disabled?: boolean
}

/** A static row; use `ListButton` for a clickable one */
export function ListItem (props: ListItemProps): JSX.Element {
    const rest = omit(props, 'class', 'action', 'active', 'disabled')
    return <div {...rest} class={listItemClass(props, props.class)} aria-disabled={props.disabled ? 'true' : undefined} />
}

/** Props of `ListButton` */
export type ListButtonProps = JSX.ButtonHTMLAttributes<HTMLButtonElement> & {
    class?: string
    active?: boolean
}

/** A clickable row of a `List` */
export function ListButton (props: ListButtonProps): JSX.Element {
    const rest = omit(props, 'class', 'active')
    return <button type='button' {...rest} class={listItemClass({ action: true, active: props.active, disabled: !!props.disabled }, props.class)} />
}
