import type { JSX } from '@solidjs/web'
import * as NumberInputPrimitive from '@ui-sdk/solid/number-input'
import { useTranslate } from '../i18n'
import { inputClass } from './input'
import { cn } from './utils'

export interface NumberInputProps {
    /** `null` is an empty field */
    value?: number | null
    /** Runs as a typed number becomes valid and on every step */
    onChange?: (value: number | null) => void
    min?: number
    max?: number
    step?: number
    disabled?: boolean
    placeholder?: string
    class?: string
    id?: string
    'aria-label'?: string
}

const STEP = 'tw:flex tw:flex-1 tw:cursor-pointer tw:items-center tw:justify-center tw:border-0 tw:bg-transparent tw:p-0 tw:text-muted-foreground tw:hover:bg-accent tw:hover:text-accent-foreground tw:data-disabled:pointer-events-none tw:data-disabled:opacity-50'

/** SolidUI's NumberInput: an `Input` with step buttons; arrow keys step too */
export function NumberInput (props: NumberInputProps): JSX.Element {
    const t = useTranslate()
    return <NumberInputPrimitive.NumberInput
        value={props.value ?? null}
        onValueChange={v => props.onChange?.(v)}
        min={props.min}
        max={props.max}
        step={props.step}
        disabled={props.disabled}
        // ports and sizes read wrong as "8,080"
        format={{ useGrouping: false, maximumFractionDigits: 20 }}
        class={cn('tabby-number-input tw:w-full', props.class)}
    >
        <NumberInputPrimitive.NumberInputGroup class='tw:relative tw:flex tw:w-full'>
            <NumberInputPrimitive.NumberInputControl
                id={props.id}
                placeholder={props.placeholder}
                aria-label={props['aria-label']}
                class={inputClass('tw:pe-7')}
            />
            <div class='tw:absolute tw:inset-y-px tw:end-px tw:flex tw:w-6 tw:flex-col tw:overflow-hidden tw:rounded-e-md tw:border-0 tw:border-s tw:border-solid tw:border-input'>
                <NumberInputPrimitive.NumberInputIncrement aria-label={t('Increase')} class={STEP}>
                    <svg viewBox='0 0 16 16' width='10' height='10' aria-hidden='true'><path d='m4 10 4-4 4 4' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round' /></svg>
                </NumberInputPrimitive.NumberInputIncrement>
                <NumberInputPrimitive.NumberInputDecrement aria-label={t('Decrease')} class={STEP}>
                    <svg viewBox='0 0 16 16' width='10' height='10' aria-hidden='true'><path d='m4 6 4 4 4-4' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round' /></svg>
                </NumberInputPrimitive.NumberInputDecrement>
            </div>
        </NumberInputPrimitive.NumberInputGroup>
    </NumberInputPrimitive.NumberInput>
}
