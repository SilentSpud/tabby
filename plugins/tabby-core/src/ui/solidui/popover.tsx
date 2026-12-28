import { Show, omit } from 'solid-js'
import type { ComponentProps, JSX } from '@solidjs/web'
import * as PopoverPrimitive from '@ui-sdk/solid/popover'
import type { VariantProps } from 'class-variance-authority'
import { buttonVariants } from './button'
import { cn } from './utils'

export { createPopoverController } from '@ui-sdk/solid/popover'
export type { PopoverController } from '@ui-sdk/solid/popover'

/** SolidUI's Popover: a floating panel opened from a `PopoverTrigger`, or controlled with `open` and `onOpenChange` */
export const Popover = PopoverPrimitive.Popover
/** Props of `Popover` */
export type PopoverProps = ComponentProps<typeof PopoverPrimitive.Popover>

/** Props of `PopoverTrigger` */
export type PopoverTriggerProps = Omit<ComponentProps<typeof PopoverPrimitive.PopoverTrigger>, 'class'> & { class?: string }

/** A bare button; style it with `buttonVariants()` */
export function PopoverTrigger (props: PopoverTriggerProps): JSX.Element {
    return <PopoverPrimitive.PopoverTrigger {...props} class={props.class} />
}

/** Props of `PopoverContent` */
export type PopoverContentProps = Omit<ComponentProps<typeof PopoverPrimitive.PopoverContent>, 'class'> & { class?: string }

// the same surface as dropdown menus (MENU in ../dropdown.tsx); popovers sit in the top layer, so no z-index
const CONTENT = 'tabby-popover tw:w-72 tw:max-h-(--available-height) tw:overflow-y-auto tw:rounded-md tw:border tw:border-solid tw:border-border tw:bg-popover tw:p-3 tw:text-sm tw:text-popover-foreground tw:shadow-md tw:outline-none'

/** The panel; `anchor` positions it against an element or a point instead of the trigger */
export function PopoverContent (props: PopoverContentProps): JSX.Element {
    return <PopoverPrimitive.PopoverContent sideOffset={4} {...props} class={cn(CONTENT, props.class)} />
}

/** Props of `PopoverTitle` */
export type PopoverTitleProps = Omit<ComponentProps<typeof PopoverPrimitive.PopoverTitle>, 'class'> & { class?: string }

/** Heading inside `PopoverContent` */
export function PopoverTitle (props: PopoverTitleProps): JSX.Element {
    return <PopoverPrimitive.PopoverTitle {...props} class={cn('tw:m-0 tw:mb-2 tw:text-sm tw:font-semibold tw:leading-none', props.class)} />
}

/** Props of `PopoverDescription` */
export type PopoverDescriptionProps = Omit<ComponentProps<typeof PopoverPrimitive.PopoverDescription>, 'class'> & { class?: string }

/** Secondary text inside `PopoverContent` */
export function PopoverDescription (props: PopoverDescriptionProps): JSX.Element {
    return <PopoverPrimitive.PopoverDescription {...props} class={cn('tw:m-0 tw:text-sm tw:text-muted-foreground', props.class)} />
}

/** Props of `PopoverClose` */
export type PopoverCloseProps = Omit<ComponentProps<typeof PopoverPrimitive.PopoverClose>, 'class'> & VariantProps<typeof buttonVariants> & { class?: string }

/** A button that closes the popover; an outline Button unless `variant` says otherwise */
export function PopoverClose (props: PopoverCloseProps): JSX.Element {
    const rest = omit(props, 'variant', 'size', 'class')
    return <PopoverPrimitive.PopoverClose
        {...rest}
        class={cn(buttonVariants({ variant: props.variant ?? 'outline', size: props.size ?? 'sm' }), props.class)}
    />
}

/** Props of `PointPopover` */
export interface PointPopoverProps {
    /** Viewport coordinates, like a right click's `clientX` and `clientY` */
    x?: number
    y?: number
    /** An element to open beside instead of a point */
    anchor?: HTMLElement
    open: boolean
    /** Called when the popover asks to close; set `open` to false then */
    onClose: () => void
    title?: JSX.Element
    side?: 'top' | 'bottom' | 'left' | 'right'
    align?: 'start' | 'center' | 'end'
    class?: string
    children?: JSX.Element
}

/**
 * A popover opened by code at a point or beside an element, without a trigger, for popups
 * whose click is handled elsewhere (a sidebar row's context menu). Focus goes back to what had it.
 */
export function PointPopover (props: PointPopoverProps): JSX.Element {
    return <PopoverPrimitive.Popover
        open={props.open}
        onOpenChange={open => {
            if (!open) {
                props.onClose()
            }
        }}
    >
        <PopoverContent
            anchor={props.anchor ?? { x: props.x ?? 0, y: props.y ?? 0 }}
            side={props.side ?? 'bottom'}
            align={props.align ?? 'start'}
            sideOffset={2}
            collisionPadding={4}
            class={props.class}
        >
            <Show when={props.title}>
                <PopoverTitle>{props.title}</PopoverTitle>
            </Show>
            {props.children}
        </PopoverContent>
    </PopoverPrimitive.Popover>
}
