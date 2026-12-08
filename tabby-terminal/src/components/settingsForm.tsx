import { For, Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Toggle } from 'tabby-core'

/**
 * `.form-line` with a header (title and optional description) and a control:
 * the layout every settings form in this package repeats.
 */
export function FormLine (props: { title: JSX.Element, description?: JSX.Element, class?: string, children: JSX.Element }): JSX.Element {
    return <div class={['form-line', props.class]}>
        <div class='header'>
            <div class='title'>{props.title}</div>
            <Show when={props.description}>
                <div class='description'>{props.description}</div>
            </Show>
        </div>
        {props.children}
    </div>
}

/** A [[FormLine]] with a toggle */
export function ToggleLine (props: { title: JSX.Element, description?: JSX.Element, checked: boolean, onChange: (value: boolean) => void }): JSX.Element {
    return <FormLine title={props.title} description={props.description}>
        <Toggle checked={props.checked} onChange={props.onChange} />
    </FormLine>
}

/**
 * Bootstrap radio button group (`input.btn-check` + `label.btn`), was
 * `[(ngModel)]` on each radio.
 */
export function RadioGroup<T> (props: {
    name: string
    options: { value: T, id: string, label: JSX.Element }[]
    value: T
    onChange: (value: T) => void
}): JSX.Element {
    return <div class='btn-group' role='group'>
        <For each={props.options}>{option => <>
            <input
                class='btn-check'
                type='radio'
                name={props.name}
                id={option.id}
                checked={props.value === option.value}
                onChange={() => props.onChange(option.value)}
            />
            <label class='btn btn-secondary' for={option.id}><span>{option.label}</span></label>
        </>}</For>
    </div>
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
    return <select class={['form-control', props.class]} onChange={e => props.onChange(props.options[e.currentTarget.selectedIndex].value)}>
        <For each={props.options}>{option =>
            <option selected={option.value === props.value}>{option.label}</option>
        }</For>
    </select>
}
