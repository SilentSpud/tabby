import { Checkbox as KCheckbox } from '@kobalte/core/checkbox'
import type { JSX } from '@solidjs/web'
import { cn } from './utils'

export interface CheckboxProps {
    checked: boolean
    onChange: (checked: boolean) => void
    disabled?: boolean
    label?: JSX.Element
    class?: string
    id?: string
    /** Accessible name where there is no visible label */
    'aria-label'?: string
}

/** SolidUI's Checkbox on Kobalte */
export function Checkbox (props: CheckboxProps): JSX.Element {
    return <KCheckbox
        class={cn('tw:inline-flex tw:items-center tw:gap-2', props.class)}
        // An explicit undefined id would override Kobalte's generated one: every input became "undefined-input"
        {...props.id ? { id: props.id } : {}}
        checked={props.checked}
        onChange={v => props.onChange(v)}
        disabled={props.disabled}
    >
        <KCheckbox.Input class='tw:peer' aria-label={props['aria-label']} />
        {/* Unchecked in the muted foreground: the accent is a terminal colour that can sit close to the background (Eugeny/tabby#11997) */}
        <KCheckbox.Control class='tw:inline-flex tw:size-4 tw:shrink-0 tw:cursor-pointer tw:items-center tw:justify-center tw:rounded-sm tw:border tw:border-solid tw:border-muted-foreground tw:hover:border-primary tw:data-checked:border-primary tw:peer-focus-visible:outline-2 tw:peer-focus-visible:outline-offset-2 tw:peer-focus-visible:outline-ring tw:data-checked:bg-primary tw:data-checked:text-primary-foreground tw:data-disabled:cursor-not-allowed tw:data-disabled:opacity-50'>
            <KCheckbox.Indicator>
                <svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='3' stroke-linecap='round' stroke-linejoin='round' class='tw:size-3'>
                    <path d='M5 12l5 5l10 -10' />
                </svg>
            </KCheckbox.Indicator>
        </KCheckbox.Control>
        {props.label && <KCheckbox.Label class='tw:text-sm tw:m-0 tw:cursor-pointer tw:data-disabled:opacity-70'>{props.label}</KCheckbox.Label>}
    </KCheckbox>
}
