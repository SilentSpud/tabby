import { For, Match, Show, Switch, createSignal, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Button, Input, Label, ModalBody, ModalFooter, ModalHeader, ModalTitle, autofocus, useActiveModal, useTranslate } from '../ui'

/** Either why the typed host is unusable, or the connection to confirm and the value to close with */
export type QuickConnectResolution<T> = { error: string } | { target: string, summary: string[], value: T }

/** Props of `QuickConnectModal` */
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
        <ModalHeader>
            <ModalTitle>{t('Quick connect: {name}', { name: props.profileName })}</ModalTitle>
        </ModalHeader>
        <Switch>
            <Match when={!confirming()}>
                <ModalBody class='quick-connect-host'>
                    <Label for='quick-connect-host' class='tw:mb-2 tw:block'>{t('Host or IP address')}</Label>
                    <Input
                        id='quick-connect-host'
                        class={error() ? 'tw:border-destructive' : undefined}
                        aria-invalid={error() ? 'true' : undefined}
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
                        <div class='quick-connect-error tw:mt-1 tw:text-sm tw:text-destructive'>{error()}</div>
                    </Show>
                    <Show when={profileSummary.length}>
                        <div class='tw:text-muted-foreground tw:text-sm tw:mt-2'>
                            <For each={profileSummary}>{line => <div>{line}</div>}</For>
                        </div>
                    </Show>
                </ModalBody>
                <ModalFooter>
                    <Button disabled={busy() || !input().trim()} onClick={() => void next()}>{t('Next')}</Button>
                    <Button variant='secondary' onClick={cancel}>{t('Cancel')}</Button>
                </ModalFooter>
            </Match>
            <Match when={confirming()}>{c => <>
                <ModalBody
                    class='quick-connect-confirm tw:outline-none'
                    tabindex='-1'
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
                    <pre class='quick-connect-target tw:mt-2 tw:mb-0 tw:whitespace-pre-wrap tw:wrap-anywhere tw:rounded-md tw:bg-black/20 tw:p-2 tw:text-lg'>{c().target}</pre>
                    <Show when={c().summary.length}>
                        <ul class='quick-connect-summary tw:mt-2 tw:mb-0 tw:list-disc tw:ps-5 tw:text-sm tw:text-muted-foreground'>
                            <For each={c().summary}>{line => <li>{line}</li>}</For>
                        </ul>
                    </Show>
                </ModalBody>
                <ModalFooter>
                    <Button onClick={connect}>{t('Connect')}</Button>
                    <Button variant='secondary' onClick={back}>{t('Change')}</Button>
                    <Button variant='secondary' onClick={cancel}>{t('Cancel')}</Button>
                </ModalFooter>
            </>}</Match>
        </Switch>
    </>
}
