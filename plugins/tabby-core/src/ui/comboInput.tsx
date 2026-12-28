import { For, Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Dropdown } from './dropdown'
import { Input, InputGroup, buttonVariants, cn } from './solidui'

/** A suggestion of a `ComboInput` */
export interface ComboInputOption {
    value: string
    /** Shown dimmed after the value */
    description?: string
}

/** Props of `ComboInput` */
export interface ComboInputProps {
    value: string
    /** Runs on typing and when a suggestion is picked */
    onChange: (value: string) => void
    options: readonly (string|ComboInputOption)[]
    placeholder?: string
    class?: string
    'aria-label'?: string
    /** Accessible name of the suggestions button */
    toggleLabel?: string
}

/** A text input that takes any value, with a menu of common ones beside it */
export function ComboInput (props: ComboInputProps): JSX.Element {
    const options = () => props.options.map(o => typeof o === 'string' ? { value: o } : o)
    return <InputGroup class={cn('tabby-combo-input', props.class)}>
        <Input
            value={props.value}
            placeholder={props.placeholder}
            aria-label={props['aria-label']}
            onInput={e => props.onChange(e.currentTarget.value)}
        />
        <Dropdown placement='bottom-end'>
            <Dropdown.Toggle
                class={cn(buttonVariants({ variant: 'outline', size: 'icon' }), 'tw:shrink-0')}
                aria-label={props.toggleLabel}
                data-testid='combo-input-toggle'
            >
                <i class='nf nf-fa-chevron_down tw:text-xs' />
            </Dropdown.Toggle>
            <Dropdown.Menu class='tw:max-h-72'>
                <For each={options()}>{o => <Dropdown.Item
                    active={o.value === props.value}
                    textValue={o.value}
                    onSelect={() => props.onChange(o.value)}
                >
                    <span class='tw:font-mono'>{o.value}</span>
                    <Show when={o.description}>
                        <span class='tw:ms-auto tw:ps-4 tw:text-xs tw:text-muted-foreground'>{o.description}</span>
                    </Show>
                </Dropdown.Item>}</For>
            </Dropdown.Menu>
        </Dropdown>
    </InputGroup>
}
