import { omit } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { cn } from './utils'

const field = 'tw:flex tw:w-full tw:rounded-md tw:border tw:border-solid tw:border-input tw:bg-field tw:px-3 tw:text-sm tw:text-foreground tw:placeholder:text-muted-foreground tw:focus-visible:outline-2 tw:focus-visible:outline-offset-0 tw:focus-visible:outline-ring tw:disabled:cursor-not-allowed tw:disabled:opacity-50'

/** Input classes for fields drawn by another component (Typeahead) */
export function inputClass (...extra: (string | undefined)[]): string {
    return cn(field, 'tw:h-8 tw:py-1', ...extra)
}

/** Props of `Input` */
export type InputProps = JSX.InputHTMLAttributes<HTMLInputElement> & { class?: string }

/** SolidUI's TextField input, as a plain `<input>` so callers keep their value and event wiring */
export function Input (props: InputProps): JSX.Element {
    const rest = omit(props, 'class')
    return <input type='text' {...rest} class={inputClass(props.class)} />
}

/** Props of `Textarea` */
export type TextareaProps = JSX.TextareaHTMLAttributes<HTMLTextAreaElement> & { class?: string }

/** A multi-line field styled like `Input` */
export function Textarea (props: TextareaProps): JSX.Element {
    const rest = omit(props, 'class')
    return <textarea {...rest} class={cn(field, 'tw:min-h-20 tw:py-2', props.class)} />
}

/** Props of `Label` */
export type LabelProps = JSX.LabelHTMLAttributes<HTMLLabelElement> & { class?: string }

/** A styled `<label>` for a form field */
export function Label (props: LabelProps): JSX.Element {
    const rest = omit(props, 'class')
    return <label {...rest} class={cn('tw:text-sm tw:font-medium tw:leading-none tw:m-0', props.class)} />
}
