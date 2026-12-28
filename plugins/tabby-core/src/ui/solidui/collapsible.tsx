// Chevron icon from Lucide (https://lucide.dev), ISC License
import type { ComponentProps, JSX } from '@solidjs/web'
import * as CollapsiblePrimitive from '@ui-sdk/solid/collapsible'
import { cn } from './utils'

export { createCollapsibleController } from '@ui-sdk/solid/collapsible'
export type { CollapsibleController } from '@ui-sdk/solid/collapsible'

/** Props of `Collapsible` */
export type CollapsibleProps = Omit<ComponentProps<typeof CollapsiblePrimitive.Collapsible>, 'class'> & { class?: string }

/** SolidUI's Collapsible: a trigger that shows and hides a panel; pass `open` and `onOpenChange` to control it */
export function Collapsible (props: CollapsibleProps): JSX.Element {
    return <CollapsiblePrimitive.Collapsible {...props} class={props.class} />
}

/** Props of `CollapsibleTrigger` */
export type CollapsibleTriggerProps = Omit<ComponentProps<typeof CollapsiblePrimitive.CollapsibleTrigger>, 'class'> & { class?: string }

/** A bare button; put a `CollapsibleChevron` in it to show the state */
export function CollapsibleTrigger (props: CollapsibleTriggerProps): JSX.Element {
    return <CollapsiblePrimitive.CollapsibleTrigger
        {...props}
        class={cn(
            'tw:group/collapsible-trigger tw:inline-flex tw:cursor-pointer tw:items-center tw:gap-2 tw:border-0 tw:bg-transparent tw:p-0 tw:text-inherit tw:outline-none',
            'tw:focus-visible:ring-2 tw:focus-visible:ring-ring/50 tw:data-disabled:cursor-not-allowed tw:data-disabled:opacity-50',
            props.class,
        )}
    />
}

/** Props of `CollapsibleContent` */
export type CollapsibleContentProps = Omit<ComponentProps<typeof CollapsiblePrimitive.CollapsiblePanel>, 'class'> & { class?: string }

/** The panel; `keepMounted` keeps it in the page, hidden, while closed */
export function CollapsibleContent (props: CollapsibleContentProps): JSX.Element {
    return <CollapsiblePrimitive.CollapsiblePanel {...props} class={props.class} />
}

/** A chevron that turns down while its `CollapsibleTrigger` is open */
export function CollapsibleChevron (props: { class?: string }): JSX.Element {
    return <svg
        viewBox='0 0 24 24'
        fill='none'
        stroke='currentColor'
        stroke-width='2'
        stroke-linecap='round'
        stroke-linejoin='round'
        aria-hidden='true'
        class={cn('tw:size-3.5 tw:shrink-0 tw:text-muted-foreground tw:transition-transform tw:group-data-open/collapsible-trigger:rotate-90', props.class)}
    >
        <path d='m9 18 6-6-6-6' />
    </svg>
}
