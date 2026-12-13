import { For, Match, Show, Switch, createSignal, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { autofocus, useActiveModal, useTranslate } from '../ui'

export type QuickConnectResolution<T> = { error: string } | { target: string, summary: string[], value: T }

export interface QuickConnectModalProps<T> {
    /** Name of the quick connect profile */
    profileName: string
    /** Lines describing the profile before a host is picked (port, user, jump host...) */
    profileSummary?: string[]
    /** Checks the typed host and returns what the connection would be, or why it can't be made */
    resolve: (input: string) => Promise<QuickConnectResolution<T>>
}

/**
 * Asks for the host of a quick connect profile, then shows where that leads and waits for a
 * deliberate Connect, so a wrong paste followed by Enter doesn't open a connection.
 * Closes with the resolved value, or null.
 */
export function QuickConnectModal<T> (props: QuickConnectModalProps<T>): JSX.Element {
    const t = useTranslate()
    const modal = useActiveModal<T | null>()
    const [input, setInput] = createSignal('')
    const [error, setError] = createSignal<string|null>(null)
    const [busy, setBusy] = createSignal(false)
    const [confirming, setConfirming] = createSignal<{ target: string, summary: string[], value: T }|null>(null)
    // Enter only confirms after a key has come up on the confirmation, so the Enter that submitted
    // the host (or one held down) can't run straight through it
    let armed = false
    let inputEl: HTMLInputElement|undefined
    let confirmEl: HTMLDivElement|undefined

    const next = async () => {
        if (busy()) {
            return
        }
        setBusy(true)
        try {
            const result = await props.resolve(input())
            if ('error' in result) {
                setError(result.error)
                return
            }
            setError(null)
            armed = false
            setConfirming(result)
            queueMicrotask(() => confirmEl?.focus())
        } finally {
            setBusy(false)
        }
    }

    const back = () => {
        setConfirming(null)
        queueMicrotask(() => {
            inputEl?.focus()
            inputEl?.select()
        })
    }

    const connect = () => {
        const c = confirming()
        if (c) {
            modal.close(c.value)
        }
    }

    const cancel = () => modal.close(null)

    const onPaste = (e: ClipboardEvent) => {
        const text = e.clipboardData?.getData('text/plain')
        if (text === undefined) {
            return
        }
        // A text input silently drops line breaks, which would glue a multi-line paste into one "host"
        e.preventDefault()
        const el = e.currentTarget as HTMLInputElement
        if (/\s/.test(text.trim())) {
            setError(t('The pasted text has spaces or line breaks in it, so it was not inserted'))
            return
        }
        const start = el.selectionStart ?? el.value.length
        const end = el.selectionEnd ?? el.value.length
        const value = el.value.slice(0, start) + text.trim() + el.value.slice(end)
        el.value = value
        setInput(value)
        setError(null)
    }

    const profileSummary = untrack(() => props.profileSummary ?? [])

    return <>
        <div class='modal-header'>
            <h5 class='m-0'>{t('Quick connect: {name}', { name: props.profileName })}</h5>
        </div>
        <Switch>
            <Match when={!confirming()}>
                <div class='modal-body quick-connect-host'>
                    <label for='quick-connect-host'>{t('Host or IP address')}</label>
                    <input
                        id='quick-connect-host'
                        class={['form-control', { 'is-invalid': !!error() }]}
                        type='text'
                        autocomplete='off'
                        spellcheck='false'
                        placeholder={t('host, user@host or host:port')}
                        ref={el => { inputEl = el; autofocus(el) }}
                        value={input()}
                        onInput={e => { setInput(e.currentTarget.value); setError(null) }}
                        onPaste={onPaste}
                        onKeyDown={e => {
                            if (e.key === 'Enter' && !e.repeat) {
                                e.preventDefault()
                                void next()
                            } else if (e.key === 'Escape') {
                                e.preventDefault()
                                e.stopPropagation()
                                cancel()
                            }
                        }}
                    />
                    <Show when={error()}>
                        <div class='invalid-feedback d-block quick-connect-error'>{error()}</div>
                    </Show>
                    <Show when={profileSummary.length}>
                        <div class='text-muted small mt-2'>
                            <For each={profileSummary}>{line => <div>{line}</div>}</For>
                        </div>
                    </Show>
                </div>
                <div class='modal-footer'>
                    <button class='btn btn-primary' disabled={busy() || !input().trim()} onClick={() => void next()}>{t('Next')}</button>
                    <button class='btn btn-secondary' onClick={cancel}>{t('Cancel')}</button>
                </div>
            </Match>
            <Match when={confirming()}>{c => <>
                <div
                    class='modal-body quick-connect-confirm'
                    tabindex='-1'
                    style={{ outline: 'none' }}
                    ref={el => { confirmEl = el }}
                    onKeyUp={() => { armed = true }}
                    onKeyDown={e => {
                        if (e.key === 'Enter') {
                            e.preventDefault()
                            if (armed && !e.repeat) {
                                connect()
                            }
                        } else if (e.key === 'Escape' || e.key === 'Backspace') {
                            e.preventDefault()
                            e.stopPropagation()
                            back()
                        }
                    }}
                >
                    <div>{t('Connect to this host?')}</div>
                    <pre class='quick-connect-target mt-2 mb-0 p-2 rounded' style={{ 'white-space': 'pre-wrap', 'overflow-wrap': 'anywhere', background: 'rgba(0, 0, 0, .2)', 'font-size': '1.2em' }}>{c().target}</pre>
                    <Show when={c().summary.length}>
                        <ul class='quick-connect-summary mt-2 mb-0'>
                            <For each={c().summary}>{line => <li>{line}</li>}</For>
                        </ul>
                    </Show>
                </div>
                <div class='modal-footer'>
                    <button class='btn btn-primary' onClick={connect}>{t('Connect')}</button>
                    <button class='btn btn-secondary' onClick={back}>{t('Change')}</button>
                    <button class='btn btn-secondary' onClick={cancel}>{t('Cancel')}</button>
                </div>
            </>}</Match>
        </Switch>
    </>
}
