import { omit } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { cn } from './utils'

type DivProps = JSX.HTMLAttributes<HTMLDivElement> & { class?: string }

/** SolidUI's Card and its parts */
export function Card (props: DivProps): JSX.Element {
    const rest = omit(props, 'class')
    return <div {...rest} class={cn('tw:rounded-lg tw:border tw:border-solid tw:border-border tw:bg-card tw:text-card-foreground', props.class)} />
}

/** Top section of a `Card`, holding the title and description */
export function CardHeader (props: DivProps): JSX.Element {
    const rest = omit(props, 'class')
    return <div {...rest} class={cn('tw:flex tw:flex-col tw:gap-1 tw:p-4', props.class)} />
}

/** Heading of a `CardHeader` */
export function CardTitle (props: DivProps): JSX.Element {
    const rest = omit(props, 'class')
    return <div {...rest} class={cn('tw:text-base tw:font-semibold tw:leading-none', props.class)} />
}

/** Muted text under `CardTitle` */
export function CardDescription (props: DivProps): JSX.Element {
    const rest = omit(props, 'class')
    return <div {...rest} class={cn('tw:text-sm tw:text-muted-foreground', props.class)} />
}

/** Body of a `Card` */
export function CardContent (props: DivProps): JSX.Element {
    const rest = omit(props, 'class')
    return <div {...rest} class={cn('tw:p-4 tw:pt-0', props.class)} />
}

/** Bottom row of a `Card` */
export function CardFooter (props: DivProps): JSX.Element {
    const rest = omit(props, 'class')
    return <div {...rest} class={cn('tw:flex tw:items-center tw:p-4 tw:pt-0', props.class)} />
}
