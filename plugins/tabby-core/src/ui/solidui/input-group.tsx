import { omit } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { cn } from './utils'

/** Props of `InputGroup` */
export type InputGroupProps = JSX.HTMLAttributes<HTMLDivElement> & { class?: string }

/** Joins inputs, buttons and `InputGroupText` into one field; replaces `.input-group` */
export function InputGroup (props: InputGroupProps): JSX.Element {
    const rest = omit(props, 'class')
    return <div
        {...rest}
        class={cn(
            'tabby-input-group tw:flex tw:w-full tw:items-stretch',
            'tw:[&>*]:min-w-0 tw:[&>input]:flex-1 tw:[&>select]:flex-1',
            'tw:[&>*:not(:first-child)]:rounded-l-none tw:[&>*:not(:last-child)]:rounded-r-none tw:[&>*:not(:first-child)]:-ml-px',
            props.class,
        )}
    />
}

/** Props of `InputGroupText` */
export type InputGroupTextProps = JSX.HTMLAttributes<HTMLSpanElement> & { class?: string }

/** A static addon (unit, prefix) inside an `InputGroup` */
export function InputGroupText (props: InputGroupTextProps): JSX.Element {
    const rest = omit(props, 'class')
    return <span
        {...rest}
        class={cn('tw:flex tw:shrink-0 tw:items-center tw:whitespace-nowrap tw:rounded-md tw:border tw:border-solid tw:border-input tw:bg-accent tw:px-3 tw:text-sm tw:text-muted-foreground', props.class)}
    />
}
