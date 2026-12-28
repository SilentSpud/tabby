import { omit } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { cn } from './utils'

/** Props of `Kbd` and `KbdGroup` */
export type KbdProps = JSX.HTMLAttributes<HTMLElement> & { class?: string }

/** SolidUI's Kbd: a key or a shortcut */
export function Kbd (props: KbdProps): JSX.Element {
    const rest = omit(props, 'class')
    return <kbd
        {...rest}
        class={cn(
            'tw:pointer-events-none tw:inline-flex tw:h-5 tw:w-fit tw:min-w-5 tw:items-center tw:justify-center tw:gap-1 tw:rounded-sm tw:border tw:border-solid tw:border-border tw:bg-muted tw:px-1 tw:font-sans tw:text-xs tw:font-medium tw:text-muted-foreground tw:shadow-none tw:select-none',
            props.class,
        )}
    />
}

/** Keys pressed together, like Ctrl and K */
export function KbdGroup (props: KbdProps): JSX.Element {
    const rest = omit(props, 'class')
    return <kbd {...rest} class={cn('tw:inline-flex tw:items-center tw:gap-1 tw:bg-transparent tw:p-0 tw:text-inherit', props.class)} />
}
