import { Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Input, ToggleGroup, cn, type ConfigService } from 'tabby-core'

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

/** A settings page's section heading; styled here since Bootstrap's heading defaults are going */
export function SettingsHeading (props: { class?: string, children?: JSX.Element }): JSX.Element {
    return <h3 class={cn('tw:mt-0 tw:mb-2 tw:text-2xl tw:font-medium tw:leading-tight', props.class)}>{props.children}</h3>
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

/** A single choice among a few values of any type, drawn by SolidUI's ToggleGroup */
export function RadioButtons<T> (props: RadioButtonsProps<T>): JSX.Element {
    return <ToggleGroup class={props.class} value={props.value} options={props.options} onChange={props.onChange} />
}

/** Search box of the list pages (profiles, hotkeys, vault) */
export function SearchField (props: { value: string, onInput: (value: string) => void, placeholder?: string, class?: string }): JSX.Element {
    return <div class={['tw:relative tw:flex-1', props.class]}>
        <i class='nf nf-fw nf-fa-magnifying_glass tw:absolute tw:left-2.5 tw:top-1/2 tw:-translate-y-1/2 tw:text-muted-foreground tw:pointer-events-none' />
        <Input class='tw:ps-8' type='search' placeholder={props.placeholder}
            value={props.value} onInput={e => props.onInput(e.currentTarget.value)} />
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
