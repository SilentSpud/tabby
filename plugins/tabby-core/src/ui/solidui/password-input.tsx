import type { JSX } from '@solidjs/web'
import * as PasswordInputPrimitive from '@ui-sdk/solid/password-input'
import { useTranslate } from '../i18n'
import { inputClass } from './input'
import { cn } from './utils'

/** Props of `PasswordInput` */
export interface PasswordInputProps {
    value?: string
    /** Runs on every keystroke */
    onInput?: (value: string) => void
    /** Runs when the field commits, as a native `change` does */
    onChange?: (value: string) => void
    /** Key presses in the field */
    onKeyDown?: (event: KeyboardEvent) => void
    placeholder?: string
    autofocus?: boolean
    disabled?: boolean
    /** `current-password` by default; `new-password` when setting one */
    autoComplete?: string
    class?: string
    id?: string
    /** Receives the input element */
    ref?: (el: HTMLInputElement) => void
    'aria-label'?: string
}

/** SolidUI's Input for a password, with a button that shows and hides it */
export function PasswordInput (props: PasswordInputProps): JSX.Element {
    const t = useTranslate()
    return <PasswordInputPrimitive.PasswordInput
        value={props.value}
        onValueChange={v => props.onInput?.(v)}
        disabled={props.disabled}
        autoComplete={props.autoComplete}
        class={cn('tw:relative tw:flex tw:w-full', props.class)}
    >
        <PasswordInputPrimitive.PasswordInputControl
            ref={props.ref}
            id={props.id}
            placeholder={props.placeholder}
            autofocus={props.autofocus}
            aria-label={props['aria-label']}
            onKeyDown={e => props.onKeyDown?.(e)}
            onChange={e => props.onChange?.(e.currentTarget.value)}
            class={inputClass('tw:pe-8')}
        />
        <PasswordInputPrimitive.PasswordInputToggle
            aria-label={t('Show password')}
            class='tw:absolute tw:inset-y-0 tw:end-0 tw:flex tw:w-8 tw:cursor-pointer tw:items-center tw:justify-center tw:rounded-e-md tw:border-0 tw:bg-transparent tw:p-0 tw:text-muted-foreground tw:hover:text-foreground tw:focus-visible:outline-2 tw:focus-visible:outline-ring tw:disabled:pointer-events-none tw:disabled:opacity-50'
        >
            {state => <i class={state.visible ? 'nf nf-fa-eye_slash' : 'nf nf-fa-eye'} aria-hidden='true' />}
        </PasswordInputPrimitive.PasswordInputToggle>
    </PasswordInputPrimitive.PasswordInput>
}
