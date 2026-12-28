import type { JSX } from '@solidjs/web'
import * as NumberInputPrimitive from '@ui-sdk/solid/number-input'
import { useTranslate } from '../i18n'
import { cn } from './utils'

/** Props of `NumberInput` */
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
    /** On the bordered box, so rounding, width, height and border colour go here */
    class?: string
    id?: string
    'aria-label'?: string
}

const STEP = 'tw:flex tw:w-7 tw:shrink-0 tw:cursor-pointer tw:items-center tw:justify-center tw:border-0 tw:border-solid tw:border-input tw:bg-transparent tw:p-0 tw:text-muted-foreground tw:hover:bg-accent tw:hover:text-accent-foreground tw:data-disabled:pointer-events-none tw:data-disabled:opacity-50'

const icon = (d: string) => <svg viewBox='0 0 16 16' width='12' height='12' aria-hidden='true'>
    <path d={d} fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' />
</svg>

/** SolidUI's NumberInput: the value between a minus and a plus button; arrow keys step too */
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
        class={cn(
            'tabby-number-input tw:flex tw:h-8 tw:w-full tw:overflow-hidden tw:rounded-md tw:border tw:border-solid tw:border-input tw:bg-field tw:text-sm',
            'tw:has-[input:focus-visible]:outline-2 tw:has-[input:focus-visible]:outline-ring tw:data-disabled:opacity-50',
            props.class,
        )}
    >
        <NumberInputPrimitive.NumberInputGroup class='tw:flex tw:min-w-0 tw:flex-1 tw:items-stretch'>
            <NumberInputPrimitive.NumberInputDecrement aria-label={t('Decrease')} class={cn(STEP, 'tw:border-e')}>
                {icon('M4 8h8')}
            </NumberInputPrimitive.NumberInputDecrement>
            <NumberInputPrimitive.NumberInputControl
                id={props.id}
                placeholder={props.placeholder}
                aria-label={props['aria-label']}
                class='tw:min-w-0 tw:flex-1 tw:border-0 tw:bg-transparent tw:px-1 tw:text-center tw:tabular-nums tw:text-foreground tw:outline-none tw:placeholder:text-muted-foreground'
            />
            <NumberInputPrimitive.NumberInputIncrement aria-label={t('Increase')} class={cn(STEP, 'tw:border-s')}>
                {icon('M4 8h8M8 4v8')}
            </NumberInputPrimitive.NumberInputIncrement>
        </NumberInputPrimitive.NumberInputGroup>
    </NumberInputPrimitive.NumberInput>
}
