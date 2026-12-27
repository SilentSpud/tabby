// The few widgets the pages share: an icon, a modal on `<dialog>`, an error line, a query's result.
import { Show, createEffect, createSignal } from 'solid-js'
import type { Accessor } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { errorText } from './api'
import { ICONS } from './icons'
import type { Icon } from './icons'

/** A Nerd Font glyph, hidden from assistive tech like the text beside it */
export function Nf (props: { i: Icon, class?: string }) {
    return <i class={['nf', `nf-${ICONS[props.i][0]}`, props.class]} aria-hidden='true'>{ICONS[props.i][1]}</i>
}

/**
 * A modal on the native `<dialog>`: Esc and a backdrop click close it. The body only exists while open, so each
 * opening starts from fresh state.
 */
export function Dialog (props: { open: boolean, onClose: () => void, class?: string, children: JSX.Element }) {
    let dialog!: HTMLDialogElement
    createEffect(() => props.open, open => {
        if (open && !dialog.open) {
            dialog.showModal()
        } else if (!open && dialog.open) {
            dialog.close()
        }
    })
    return <dialog
        ref={dialog}
        class={['dlg', props.class]}
        // `close` comes late: by then the dialog may be open again
        onClose={() => { if (!dialog.open) { props.onClose() } }}
        // The box fills the dialog, so a click whose target is the dialog itself landed on the backdrop
        onClick={e => { if (e.target === dialog) { props.onClose() } }}
    >
        <Show when={props.open}>
            <div class='dlg-box'>{props.children}</div>
        </Show>
    </dialog>
}

/** A failed call's message */
export function ErrorLine (props: { message: string | null }) {
    return <Show when={props.message}>
        <div class='alert alert-danger' role='alert'>
            <Nf i='warning' />
            <div>{props.message}</div>
        </div>
    </Show>
}

/** A text input with its label floating over it */
export function Field (props: {
    id: string
    label: string
    value: string
    onInput: (value: string) => void
    class?: string
    inputClass?: string
    input?: JSX.InputHTMLAttributes<HTMLInputElement>
}) {
    return <div class={['field', props.class]}>
        <input
            // The label moves by :placeholder-shown, so there must be one
            placeholder=' '
            {...props.input}
            class={['input', props.inputClass]}
            id={props.id}
            value={props.value}
            onInput={e => props.onInput(e.currentTarget.value)}
        />
        <label for={props.id}>{props.label}</label>
    </div>
}

export interface Query<T> {
    data: Accessor<T | undefined>
    error: Accessor<string | null>
    refetch: () => void
}

/** Calls the server again whenever `source` changes, keeping the last answer on screen meanwhile */
export function createQuery<S, T> (source: () => S, fetcher: (source: S) => Promise<T>): Query<T> {
    const [data, setData] = createSignal<{ value: T }>()
    const [error, setError] = createSignal<string | null>(null)
    const [round, setRound] = createSignal(0)
    createEffect(() => ({ source: source(), round: round() }), ({ source: args }) => {
        let current = true
        fetcher(args).then(value => {
            if (current) {
                setData({ value })
                setError(null)
            }
        }, e => {
            if (current) {
                setError(errorText(e))
            }
        })
        return () => { current = false }
    })
    return { data: () => data()?.value, error, refetch: () => setRound(n => n + 1) }
}

/** What a query answered, built anew for each answer, or why it failed */
export function Result<T> (props: { query: Query<T>, children: (data: T) => JSX.Element }) {
    return <Show when={!props.query.error()} fallback={<p class='text-danger'>{props.query.error()}</p>}>
        <Show keyed when={props.query.data()}>{data => props.children(data)}</Show>
    </Show>
}
