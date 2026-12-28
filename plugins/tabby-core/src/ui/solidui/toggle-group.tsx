import { For } from 'solid-js'
import { ToggleGroup as KToggleGroup } from '@kobalte/core/toggle-group'
import type { JSX } from '@solidjs/web'
import { cn } from './utils'

/** A segment of a `ToggleGroup` */
export interface ToggleGroupOption<T> {
    value: T
    label: JSX.Element
}

/** Props of `ToggleGroup` */
export interface ToggleGroupProps<T> {
    value: T
    options: readonly ToggleGroupOption<T>[]
    /** Runs with the picked value */
    onChange: (value: T) => void
    class?: string
    'aria-label'?: string
}

/**
 * SolidUI's ToggleGroup as a single-choice segmented control. Values may be of
 * any type: Kobalte keys the items by their index.
 */
export function ToggleGroup<T> (props: ToggleGroupProps<T>): JSX.Element {
    const selected = () => {
        const index = props.options.findIndex(o => o.value === props.value)
        return index < 0 ? null : String(index)
    }
    return <KToggleGroup
        class={cn('tw:inline-flex tw:items-center tw:rounded-md tw:bg-muted tw:p-0.5 tw:gap-0.5', props.class)}
        value={selected()}
        onChange={v => {
            if (v !== null) {
                props.onChange(props.options[Number(v)].value)
            }
        }}
        aria-label={props['aria-label']}
    >
        <For each={props.options}>{(option, index) =>
            <KToggleGroup.Item
                value={String(index())}
                class='tw:inline-flex tw:items-center tw:justify-center tw:h-7 tw:px-3 tw:rounded-sm tw:border-0 tw:bg-transparent tw:text-sm tw:font-medium tw:text-muted-foreground tw:cursor-pointer tw:transition-colors tw:hover:text-foreground tw:focus-visible:outline-2 tw:focus-visible:outline-ring tw:data-pressed:bg-background tw:data-pressed:text-foreground tw:data-pressed:shadow-sm'
            >
                {option.label}
            </KToggleGroup.Item>
        }</For>
    </KToggleGroup>
}
