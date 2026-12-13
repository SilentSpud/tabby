import { For, Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import type { ConfigService } from 'tabby-core'

let nextId = 0

export interface FormLineProps {
    title: JSX.Element
    description?: JSX.Element
    class?: string
    children?: JSX.Element
}

/** The `.form-line > .header > .title + .description` row used by every settings page */
export function FormLine (props: FormLineProps): JSX.Element {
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

export interface RadioOption<T> {
    value: T
    label: JSX.Element
}

export interface RadioButtonsProps<T> {
    value: T
    options: readonly RadioOption<T>[]
    onChange: (value: T) => void
    class?: string
}

/**
 * Bootstrap `.btn-group` of `.btn-check` radios (was `input.btn-check(type='radio', [(ngModel)])`
 * + `label.btn` pairs). Values may be of any type.
 */
export function RadioButtons<T> (props: RadioButtonsProps<T>): JSX.Element {
    const name = `settings-radio-${++nextId}`
    return <div class={props.class ?? 'btn-group'} role='group'>
        <For each={props.options}>{(option, index) => {
            const id = `${name}-${index()}`
            return <>
                <input
                    class='btn-check'
                    type='radio'
                    name={name}
                    id={id}
                    checked={props.value === option.value}
                    onChange={() => props.onChange(option.value)}
                />
                <label class='btn btn-secondary' for={id}>{option.label}</label>
            </>
        }}</For>
    </div>
}

/**
 * Debounced `config.save()` for sliders and text fields (was
 * `@debounce(500) saveConfiguration(requireRestart)`). Pending saves run on
 * `flush()`.
 */
export function createConfigSaver (config: ConfigService, ms = 500): { save: (requireRestart?: boolean) => void, flush: () => void } {
    let timer: any = null
    let restart = false
    const flush = () => {
        if (timer === null) {
            return
        }
        clearTimeout(timer)
        timer = null
        config.save()
        if (restart) {
            restart = false
            config.requestRestart()
        }
    }
    return {
        save: (requireRestart?: boolean) => {
            restart ||= !!requireRestart
            clearTimeout(timer)
            timer = setTimeout(flush, ms)
        },
        flush,
    }
}

/** Number from an `<input type=number|range>`, or `fallback` when empty */
export function numberValue (input: HTMLInputElement, fallback: number|null = null): number|null {
    const v = input.valueAsNumber
    return Number.isNaN(v) ? fallback : v
}
