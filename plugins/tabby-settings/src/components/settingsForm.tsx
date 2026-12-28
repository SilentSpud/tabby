import { For, Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { ConfigService, Input, NativeSelect, Toggle, ToggleGroup, cn, useService } from 'tabby-core'

/** Props of `FormLine` */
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

/** Props of `ToggleLine` */
export interface ToggleLineProps {
    title: JSX.Element
    description?: JSX.Element
    class?: string
    checked: boolean
    disabled?: boolean
    /** Runs with the new state when the user flips the toggle */
    onChange: (value: boolean) => void
}

/** A {@link FormLine} with a toggle */
export function ToggleLine (props: ToggleLineProps): JSX.Element {
    return <FormLine class={props.class} title={props.title} description={props.description}>
        <Toggle checked={props.checked} disabled={props.disabled} onChange={props.onChange} />
    </FormLine>
}

/** Props of `ConfigToggle` */
export interface ConfigToggleProps {
    title: JSX.Element
    description?: JSX.Element
    class?: string
    /** Dotted path under `config.store`, e.g. `terminal.copyOnSelect` */
    path: string
    /** Shown while the key is unset (`null` or `undefined`) */
    default?: boolean
    /** The toggle shows the opposite of the stored value ("Show tab numbers" over `hideTabIndex`) */
    invert?: boolean
    disabled?: boolean
    /** Replaces `config.save()`, e.g. with a debounced saver */
    save?: () => void
    /** Asks for a restart after saving */
    requireRestart?: boolean
}

// Inline comparisons on each key, which CodeQL recognises as prototype pollution guards
function resolvePath (store: any, path: string): [any, string] {
    const keys = path.split('.')
    const last = keys.pop()!
    if (last === '__proto__' || last === 'constructor' || last === 'prototype') {
        throw new Error(`Invalid config path ${path}`)
    }
    let obj = store
    for (const key of keys) {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
            throw new Error(`Invalid config path ${path}`)
        }
        obj = obj[key]
    }
    return [obj, last]
}

/** A {@link ToggleLine} bound to a boolean config key, saved on change */
export function ConfigToggle (props: ConfigToggleProps): JSX.Element {
    const config = useService(ConfigService)
    const checked = () => {
        const [parent, key] = resolvePath(config.store, props.path)
        const value = parent[key]
        return !!props.invert !== (value === null || value === undefined ? !!props.default : !!value)
    }
    const onChange = (value: boolean) => {
        const [parent, key] = resolvePath(config.store, props.path)
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
            return
        }
        parent[key] = !!props.invert !== value
        if (props.save) {
            props.save()
        } else {
            config.save()
        }
        if (props.requireRestart) {
            config.requestRestart()
        }
    }
    return <ToggleLine class={props.class} title={props.title} description={props.description}
        checked={checked()} disabled={props.disabled} onChange={onChange} />
}

/** A choice of `RadioButtons` or `ValueSelect` */
export interface RadioOption<T> {
    value: T
    label: JSX.Element
}

/** Props of `RadioButtons` */
export interface RadioButtonsProps<T> {
    value: T
    options: readonly RadioOption<T>[]
    /** Runs with the picked value */
    onChange: (value: T) => void
    class?: string
    'aria-label'?: string
}

/** A single choice among a few values of any type, drawn by SolidUI's ToggleGroup */
export function RadioButtons<T> (props: RadioButtonsProps<T>): JSX.Element {
    return <ToggleGroup class={props.class} aria-label={props['aria-label']} value={props.value} options={props.options} onChange={props.onChange} />
}

/** Props of `ValueSelect` */
export interface ValueSelectProps<T> {
    options: readonly RadioOption<T>[]
    value: T
    /** Runs with the picked value */
    onChange: (value: T) => void
    class?: string
}

/**
 * `<select>` over values that are not strings (`null`, ...): selects by index,
 * see SOLID_PORTING.md §5.
 */
export function ValueSelect<T> (props: ValueSelectProps<T>): JSX.Element {
    return <NativeSelect class={props.class} onChange={e => props.onChange(props.options[e.currentTarget.selectedIndex].value)}>
        <For each={props.options}>{option =>
            <option selected={option.value === props.value}>{option.label}</option>
        }</For>
    </NativeSelect>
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
export function createConfigSaver (config: ConfigService, ms = 500): {
    /** Schedules a save, restarting the delay */
    save: (requireRestart?: boolean) => void
    /** Runs a pending save now */
    flush: () => void
} {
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
