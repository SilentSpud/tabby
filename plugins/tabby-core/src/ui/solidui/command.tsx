// Search icon from Lucide (https://lucide.dev), ISC License
import { omit } from 'solid-js'
import type { ComponentProps, JSX } from '@solidjs/web'
import * as CommandPrimitive from '@ui-sdk/solid/command'
import { cn } from './utils'

export { createCommandController } from '@ui-sdk/solid/command'
export type { CommandController } from '@ui-sdk/solid/command'

/** Props of `CommandMenu` */
export type CommandMenuProps = Omit<CommandPrimitive.CommandProps, 'class'> & { class?: string }

/**
 * SolidUI's Command (renamed: tabby-core exports a `Command` class): a search field over a list whose
 * highlight arrow keys move. It filters fuzzily; `filter={false}` keeps every item, for callers that filter themselves.
 */
export function CommandMenu (props: CommandMenuProps): JSX.Element {
    return <CommandPrimitive.Command
        {...props}
        class={cn('tw:flex tw:size-full tw:flex-col tw:overflow-hidden tw:rounded-md tw:bg-popover tw:text-popover-foreground', props.class)}
    />
}

/** Props of `CommandInput` */
export type CommandInputProps = Omit<ComponentProps<typeof CommandPrimitive.CommandInput>, 'class'> & {
    class?: string
    /** Classes for the row around the field and its icon */
    wrapperClass?: string
}

/** The search field with its icon; goes inside `CommandMenu` */
export function CommandInput (props: CommandInputProps): JSX.Element {
    const rest = omit(props, 'class', 'wrapperClass')
    return <div class={cn('tw:flex tw:h-9 tw:items-center tw:gap-2 tw:border-0 tw:border-b tw:border-solid tw:border-border tw:px-3', props.wrapperClass)}>
        <svg viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round' aria-hidden='true' class='tw:size-4 tw:shrink-0 tw:opacity-50'>
            <circle cx='11' cy='11' r='8' />
            <path d='m21 21-4.3-4.3' />
        </svg>
        <CommandPrimitive.CommandInput
            {...rest}
            class={cn('tw:flex tw:h-9 tw:w-full tw:border-0 tw:bg-transparent tw:p-0 tw:text-sm tw:text-foreground tw:outline-none tw:placeholder:text-muted-foreground tw:disabled:cursor-not-allowed tw:disabled:opacity-50', props.class)}
        />
    </div>
}

/** Props of `CommandList` */
export type CommandListProps = Omit<ComponentProps<typeof CommandPrimitive.CommandList>, 'class'> & { class?: string }

/** The scrolling container of items and groups in a `CommandMenu` */
export function CommandList (props: CommandListProps): JSX.Element {
    return <CommandPrimitive.CommandList {...props} class={cn('tw:max-h-75 tw:scroll-py-1 tw:overflow-x-hidden tw:overflow-y-auto tw:p-1', props.class)} />
}

/** Props of `CommandEmpty` */
export type CommandEmptyProps = Omit<ComponentProps<typeof CommandPrimitive.CommandEmpty>, 'class'> & { class?: string }

/** Shows while nothing matches */
export function CommandEmpty (props: CommandEmptyProps): JSX.Element {
    return <CommandPrimitive.CommandEmpty {...props} class={cn('tw:py-6 tw:text-center tw:text-sm tw:text-muted-foreground', props.class)} />
}

/** Props of `CommandGroup` */
export type CommandGroupProps = Omit<ComponentProps<typeof CommandPrimitive.CommandGroup>, 'class'> & { class?: string }

/** Hidden while filtering leaves it empty */
export function CommandGroup (props: CommandGroupProps): JSX.Element {
    return <CommandPrimitive.CommandGroup {...props} class={cn('tw:overflow-hidden tw:p-1 tw:text-foreground', props.class)} />
}

/** Props of `CommandGroupLabel` */
export type CommandGroupLabelProps = Omit<ComponentProps<typeof CommandPrimitive.CommandGroupLabel>, 'class'> & { class?: string }

/** Heading of a `CommandGroup` */
export function CommandGroupLabel (props: CommandGroupLabelProps): JSX.Element {
    return <CommandPrimitive.CommandGroupLabel {...props} class={cn('tw:px-2 tw:py-1.5 tw:text-xs tw:font-medium tw:text-muted-foreground', props.class)} />
}

/** Props of `CommandItem` */
export type CommandItemProps = Omit<ComponentProps<typeof CommandPrimitive.CommandItem>, 'class'> & { class?: string }

/** A command; `onSelect` runs on a click or Enter while it's highlighted */
export function CommandItem (props: CommandItemProps): JSX.Element {
    return <CommandPrimitive.CommandItem
        {...props}
        class={cn(
            'tw:relative tw:flex tw:cursor-pointer tw:select-none tw:items-center tw:gap-2 tw:rounded-sm tw:px-2 tw:py-1.5 tw:text-sm tw:outline-none',
            'tw:data-highlighted:bg-accent tw:data-highlighted:text-accent-foreground tw:data-disabled:pointer-events-none tw:data-disabled:opacity-50',
            props.class,
        )}
    />
}

/** Props of `CommandShortcut` */
export type CommandShortcutProps = Omit<ComponentProps<typeof CommandPrimitive.CommandShortcut>, 'class'> & { class?: string }

/** Right-aligned keys: the item's `shortcut`, formatted for the platform, or the children */
export function CommandShortcut (props: CommandShortcutProps): JSX.Element {
    return <CommandPrimitive.CommandShortcut {...props} class={cn('tw:ms-auto tw:text-xs tw:tracking-widest tw:text-muted-foreground', props.class)} />
}

/** Props of `CommandSeparator` */
export type CommandSeparatorProps = Omit<ComponentProps<typeof CommandPrimitive.CommandSeparator>, 'class'> & { class?: string }

/** A line between groups or items */
export function CommandSeparator (props: CommandSeparatorProps): JSX.Element {
    return <CommandPrimitive.CommandSeparator {...props} class={cn('tw:-mx-1 tw:h-px tw:bg-border', props.class)} />
}
