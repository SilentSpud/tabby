import { For } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { NativeSelect, Toggle, ToggleGroup } from 'tabby-core'
import { FormLine } from 'tabby-settings'

/** The `.form-line` row, shared with every other settings page (tabby-settings) */
export { FormLine }

/** A [[FormLine]] with a toggle */
export function ToggleLine (props: { title: JSX.Element, description?: JSX.Element, checked: boolean, onChange: (value: boolean) => void }): JSX.Element {
    return <FormLine title={props.title} description={props.description}>
        <Toggle checked={props.checked} onChange={props.onChange} />
    </FormLine>
}

/** A single choice among a few values, drawn by SolidUI's ToggleGroup (`name`/`id` are kept for callers) */
export function RadioGroup<T> (props: {
    name: string
    options: { value: T, id: string, label: JSX.Element }[]
    value: T
    onChange: (value: T) => void
}): JSX.Element {
    return <ToggleGroup aria-label={props.name} value={props.value} options={props.options} onChange={props.onChange} />
}

/**
 * `<select>` over values that are not strings (`null`, ...): selects by index,
 * see SOLID_PORTING.md §5.
 */
export function ValueSelect<T> (props: {
    options: { value: T, label: JSX.Element }[]
    value: T
    onChange: (value: T) => void
    class?: string
}): JSX.Element {
    return <NativeSelect class={props.class} onChange={e => props.onChange(props.options[e.currentTarget.selectedIndex].value)}>
        <For each={props.options}>{option =>
            <option selected={option.value === props.value}>{option.label}</option>
        }</For>
    </NativeSelect>
}
