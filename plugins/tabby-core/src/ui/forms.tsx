import { For, createSignal } from 'solid-js'
import { Popover } from '@kobalte/core/popover'
import type { JSX } from '@solidjs/web'
import { tooltip } from './tooltip'
import { Checkbox as SolidUICheckbox } from './solidui/checkbox'
import { Switch } from './solidui/switch'
import { cn } from './solidui/utils'
import { inputClass } from './solidui/input'
import { MENU } from './dropdown'

/** Props of `Checkbox` */
export interface CheckboxProps {
    /** Replaces `[(ngModel)]`: pass the value and a change handler */
    checked: boolean
    /** Runs with the new state when the user toggles it */
    onChange: (checked: boolean) => void
    disabled?: boolean
    /** Label text (the Angular component's `text` input) */
    text?: JSX.Element
    class?: string
    id?: string
    /** Accessible name where there is no `text` */
    'aria-label'?: string
}

/** Port of tabby-core's `<checkbox>` (`CheckboxComponent`), drawn by SolidUI's Checkbox */
export function Checkbox (props: CheckboxProps): JSX.Element {
    return <SolidUICheckbox
        class={cn('tabby-checkbox', props.class, { active: props.checked, disabled: !!props.disabled })}
        id={props.id}
        checked={props.checked}
        onChange={v => props.onChange(v)}
        disabled={props.disabled}
        label={props.text}
        aria-label={props['aria-label']}
    />
}

/** Props of `Toggle` */
export interface ToggleProps {
    checked: boolean
    /** Runs with the new state when the user flips it */
    onChange: (checked: boolean) => void
    disabled?: boolean
    class?: string
    /** Accessible name; the switch has no visible label */
    'aria-label'?: string
}

/** Port of tabby-core's `<toggle>` (`ToggleComponent`), drawn by SolidUI's Switch */
export function Toggle (props: ToggleProps): JSX.Element {
    return <Switch
        class={cn('tabby-toggle', props.class, { active: props.checked, disabled: !!props.disabled })}
        checked={props.checked}
        onChange={v => props.onChange(v)}
        disabled={props.disabled}
        aria-label={props['aria-label']}
    />
}

/** Swatches offered by the color picker popover (ngx-colors' default palette, trimmed) */
export const DEFAULT_PALETTE = [
    '#000000', '#434343', '#666666', '#999999', '#cccccc', '#ffffff',
    '#f44336', '#e91e63', '#9c27b0', '#673ab7', '#3f51b5', '#2196f3',
    '#03a9f4', '#00bcd4', '#009688', '#4caf50', '#8bc34a', '#cddc39',
    '#ffeb3b', '#ffc107', '#ff9800', '#ff5722', '#795548', '#607d8b',
]

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i

/** Props of `ColorPicker` */
export interface ColorPickerProps {
    value: string
    /** Runs with a lowercase hex colour; incomplete or invalid input is not reported */
    onChange: (value: string) => void
    /** Text on the swatch (e.g. the ANSI color index) */
    title?: JSX.Element
    /** Tooltip on the swatch */
    hint?: string
    palette?: string[]
    class?: string
}

/**
 * Color swatch that opens a palette + native picker + hex field (replaces
 * `ngx-colors-trigger` and tabby-terminal's `<color-picker>`).
 */
export function ColorPicker (props: ColorPickerProps): JSX.Element {
    const [draft, setDraft] = createSignal(() => props.value)
    const commit = (value: string) => {
        if (HEX.test(value)) {
            props.onChange(value.toLowerCase())
        }
    }
    return <Popover placement='bottom-start' gutter={4}>
        <Popover.Trigger
            as='button'
            type='button'
            class={['tabby-color-picker-trigger', props.class]}
            style={{ background: props.value }}
            aria-label={props.hint ?? 'Pick a color'}
            ref={tooltip(() => props.hint)}
        >
            {props.title}
        </Popover.Trigger>
        <Popover.Portal>
            <Popover.Content class={cn(MENU, 'tabby-color-picker tw:p-2')}>
                <div class='tabby-color-picker-palette'>
                    <For each={props.palette ?? DEFAULT_PALETTE}>
                        {color => <button
                            type='button'
                            class={['tabby-color-picker-swatch', { active: color === props.value.toLowerCase() }]}
                            style={{ background: color }}
                            aria-label={color}
                            onClick={() => commit(color)}
                        />}
                    </For>
                </div>
                <div class='tw:mt-2 tw:flex tw:gap-2'>
                    <input
                        type='color'
                        class={inputClass('tw:w-10 tw:shrink-0 tw:cursor-pointer tw:p-0.5')}
                        aria-label='Custom color'
                        value={/^#[0-9a-f]{6}$/i.test(props.value) ? props.value : '#000000'}
                        onInput={event => commit(event.currentTarget.value)}
                    />
                    <input
                        type='text'
                        class={inputClass('tw:font-mono')}
                        aria-label='Hex color'
                        value={draft()}
                        onInput={event => setDraft(event.currentTarget.value)}
                        onChange={event => commit(event.currentTarget.value.trim())}
                    />
                </div>
            </Popover.Content>
        </Popover.Portal>
    </Popover>
}
