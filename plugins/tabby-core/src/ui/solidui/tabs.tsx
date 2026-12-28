import { omit } from 'solid-js'
import { Tabs as KTabs } from '@kobalte/core/tabs'
import type { JSX } from '@solidjs/web'
import { cn } from './utils'

/** Props of `Tabs` */
export interface TabsProps {
    children?: JSX.Element
    value?: string
    defaultValue?: string
    /** Runs with the value of the newly selected tab */
    onChange?: (value: string) => void
    orientation?: 'horizontal' | 'vertical'
    class?: string
}

/** SolidUI's Tabs on Kobalte; vertical lists render as a sidebar */
export function Tabs (props: TabsProps): JSX.Element {
    return <KTabs
        value={props.value}
        defaultValue={props.defaultValue}
        onChange={v => props.onChange?.(v)}
        orientation={props.orientation ?? 'horizontal'}
        activationMode='manual'
        class={cn('tw:flex tw:data-[orientation=horizontal]:flex-col tw:gap-3', props.class)}
    >
        {props.children}
    </KTabs>
}

type DivProps = JSX.HTMLAttributes<HTMLDivElement> & { class?: string }

/** The row or column of triggers; goes inside `Tabs` */
export function TabsList (props: DivProps): JSX.Element {
    const rest = omit(props, 'class')
    return <KTabs.List
        {...rest as any}
        class={cn('tw:flex tw:gap-1 tw:data-[orientation=horizontal]:items-center tw:data-[orientation=horizontal]:self-start tw:data-[orientation=horizontal]:rounded-md tw:data-[orientation=horizontal]:bg-muted tw:data-[orientation=horizontal]:p-1 tw:data-[orientation=vertical]:flex-col', props.class)}
    />
}

/** Props of `TabsTrigger` */
export type TabsTriggerProps = JSX.HTMLAttributes<HTMLButtonElement> & { value: string, disabled?: boolean, class?: string }

/** The button selecting the tab `value`, inside `TabsList` */
export function TabsTrigger (props: TabsTriggerProps): JSX.Element {
    const rest = omit(props, 'class', 'value', 'disabled')
    return <KTabs.Trigger
        {...rest as any}
        value={props.value}
        disabled={props.disabled}
        class={cn('tw:inline-flex tw:items-center tw:gap-2 tw:whitespace-nowrap tw:rounded-sm tw:border-0 tw:bg-transparent tw:px-3 tw:py-1.5 tw:text-sm tw:font-medium tw:text-muted-foreground tw:cursor-pointer tw:transition-colors tw:hover:text-foreground tw:focus-visible:outline-2 tw:focus-visible:outline-ring tw:disabled:pointer-events-none tw:disabled:opacity-50 tw:data-selected:bg-background tw:data-selected:text-foreground tw:data-selected:shadow-sm tw:data-[orientation=vertical]:justify-start tw:data-[orientation=vertical]:data-selected:bg-primary tw:data-[orientation=vertical]:data-selected:text-primary-foreground', props.class)}
    />
}

/** Props of `TabsContent` */
export type TabsContentProps = DivProps & { value: string, keepMounted?: boolean }

/** The panel of the tab `value`, shown while it is selected */
export function TabsContent (props: TabsContentProps): JSX.Element {
    const rest = omit(props, 'class', 'value', 'keepMounted')
    return <KTabs.Content
        {...rest as any}
        value={props.value}
        forceMount={props.keepMounted}
        class={cn('tw:focus-visible:outline-none tw:not-data-selected:hidden', props.class)}
    />
}
