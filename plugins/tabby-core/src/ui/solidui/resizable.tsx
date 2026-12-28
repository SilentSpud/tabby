import type { ComponentProps, JSX } from '@solidjs/web'
import * as ResizablePrimitive from '@ui-sdk/solid/resizable'
import { cn } from './utils'

export { createResizableController } from '@ui-sdk/solid/resizable'
export type { ResizableController } from '@ui-sdk/solid/resizable'

/** Props of `Resizable` */
export type ResizableProps = Omit<ComponentProps<typeof ResizablePrimitive.Resizable>, 'class'> & { class?: string }

/** SolidUI's Resizable: panels split by handles that drag, take arrow keys, and collapse on a double click or Enter */
export function Resizable (props: ResizableProps): JSX.Element {
    return <ResizablePrimitive.Resizable {...props} class={cn('tw:size-full', props.class)} />
}

/** Props of `ResizablePanel` */
export type ResizablePanelProps = Omit<ComponentProps<typeof ResizablePrimitive.ResizablePanel>, 'class'> & { class?: string }

/** One pane of a `Resizable`; put a `ResizableHandle` between panes */
export function ResizablePanel (props: ResizablePanelProps): JSX.Element {
    return <ResizablePrimitive.ResizablePanel {...props} class={cn('tw:overflow-hidden', props.class)} />
}

/** Props of `ResizableHandle` */
export type ResizableHandleProps = Omit<ComponentProps<typeof ResizablePrimitive.ResizableHandle>, 'class'> & { class?: string }

/** A 1px rule with a wider invisible grab area, highlighted while hovered or dragged */
export function ResizableHandle (props: ResizableHandleProps): JSX.Element {
    return <ResizablePrimitive.ResizableHandle
        {...props}
        class={cn(
            'tw:relative tw:bg-border tw:outline-none tw:transition-colors',
            'tw:after:absolute tw:after:content-[""]',
            'tw:data-[orientation=horizontal]:w-px tw:data-[orientation=horizontal]:cursor-col-resize',
            'tw:data-[orientation=horizontal]:after:inset-y-0 tw:data-[orientation=horizontal]:after:-inset-x-1',
            'tw:data-[orientation=vertical]:h-px tw:data-[orientation=vertical]:cursor-row-resize',
            'tw:data-[orientation=vertical]:after:inset-x-0 tw:data-[orientation=vertical]:after:-inset-y-1',
            'tw:data-hovering:bg-ring tw:data-dragging:bg-ring tw:focus-visible:bg-ring',
            props.class,
        )}
    />
}
