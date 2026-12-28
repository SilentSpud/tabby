// Chevron icon from Lucide (https://lucide.dev), ISC License
import type { ComponentProps, JSX } from '@solidjs/web'
import * as TreePrimitive from '@ui-sdk/solid/tree'
import { omit } from 'solid-js'
import { cn } from './utils'

/** SolidUI's Tree: a tree of items that expand and collapse, with one tab stop and arrow keys between items */
export const Tree = TreePrimitive.Tree
/** Props of `Tree` */
export type TreeProps = ComponentProps<typeof TreePrimitive.Tree>

/** Props of `TreeItem` */
export type TreeItemProps = Omit<ComponentProps<typeof TreePrimitive.TreeItem>, 'class'> & { class?: string }

/** An item; its children go in a TreeGroup, which makes it a branch */
export function TreeItem (props: TreeItemProps): JSX.Element {
    return <TreePrimitive.TreeItem {...props} class={cn('tw:outline-none', props.class)} />
}

/** Props of `TreeItemLabel` */
export type TreeItemLabelProps = Omit<ComponentProps<typeof TreePrimitive.TreeItemLabel>, 'class' | 'children'> & {
    class?: string
    children?: JSX.Element
}

/** The item's row */
export function TreeItemLabel (props: TreeItemLabelProps): JSX.Element {
    return <TreePrimitive.TreeItemLabel
        {...props}
        class={cn(
            'tw:group/tree-label tw:flex tw:w-full tw:min-w-0 tw:cursor-default tw:items-center tw:outline-none tw:select-none',
            'tw:hover:bg-accent/60 tw:hover:text-accent-foreground tw:data-selected:bg-accent tw:data-selected:text-accent-foreground',
            'tw:data-disabled:pointer-events-none tw:data-disabled:opacity-50',
            'tw:[:focus-visible>&]:ring-2 tw:[:focus-visible>&]:ring-ring/50 tw:[:focus-visible>&]:ring-inset',
            props.class,
        )}
    />
}

/** Props of `TreeItemIndicator` */
export type TreeItemIndicatorProps = Omit<ComponentProps<typeof TreePrimitive.TreeItemIndicator>, 'class' | 'children'> & {
    class?: string
    children?: JSX.Element
}

/** The arrow that expands and collapses a branch; hidden on leaves */
export function TreeItemIndicator (props: TreeItemIndicatorProps): JSX.Element {
    const rest = omit(props, 'class', 'children')
    return <TreePrimitive.TreeItemIndicator
        {...rest}
        class={cn(
            'tw:group/tree-indicator tw:flex tw:shrink-0 tw:items-center tw:justify-center tw:text-muted-foreground tw:not-data-branch:invisible',
            props.class,
        )}
    >
        {props.children ?? <svg
            viewBox='0 0 24 24'
            fill='none'
            stroke='currentColor'
            stroke-width='2'
            stroke-linecap='round'
            stroke-linejoin='round'
            aria-hidden='true'
            class='tw:size-3.5 tw:transition-transform tw:group-data-expanded/tree-indicator:rotate-90'
        >
            <path d='m9 18 6-6-6-6' />
        </svg>}
    </TreePrimitive.TreeItemIndicator>
}

/** Props of `TreeGroup` */
export type TreeGroupProps = Omit<ComponentProps<typeof TreePrimitive.TreeGroup>, 'class'> & { class?: string }

/** A branch's children */
export function TreeGroup (props: TreeGroupProps): JSX.Element {
    return <TreePrimitive.TreeGroup {...props} class={props.class} />
}
