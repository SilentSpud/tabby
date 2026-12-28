import { createSignal, For, Show } from 'solid-js'
import { Button, Checkbox, Input, NotificationsService, PasswordInput, PlatformService, autofocus, useService, useTranslate } from 'tabby-core'
import type { KeyboardInteractivePrompt } from '../session/ssh'
import type { SSHProfile } from '../api'
import { PasswordStorageService } from '../services/passwordStorage.service'
import { sanitizeServerText } from '../serverText'
import './keyboardInteractiveAuthPanel.component.css'

const PROMPT_URL_REGEX = /https?:\/\/[^\s<>"']+/g
const TRAILING_PROMPT_URL_PUNCTUATION = /[),.;:!?]+$/

export interface PromptPart {
    text: string
    url?: string
}

function isPromptUrl (url: string): boolean {
    try {
        const parsedUrl = new URL(url)
        return parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:'
    } catch {
        return false
    }
}

/** Splits prompt text into plain parts and http(s) links (trailing punctuation stays text) */
export function parsePromptText (text: string): PromptPart[] {
    const parts: PromptPart[] = []
    let lastIndex = 0

    for (const match of text.matchAll(PROMPT_URL_REGEX)) {
        const matchedText = match[0]
        const matchIndex = match.index ?? 0
        const punctuationMatch = TRAILING_PROMPT_URL_PUNCTUATION.exec(matchedText)
        const trailingPunctuation = punctuationMatch?.[0] ?? ''
        const url = trailingPunctuation ? matchedText.slice(0, -trailingPunctuation.length) : matchedText

        if (matchIndex > lastIndex) {
            parts.push({ text: text.slice(lastIndex, matchIndex) })
        }

        if (isPromptUrl(url)) {
            parts.push({ text: url, url })
            if (trailingPunctuation) {
                parts.push({ text: trailingPunctuation })
            }
        } else {
            parts.push({ text: matchedText })
        }

        lastIndex = matchIndex + matchedText.length
    }

    if (lastIndex < text.length) {
        parts.push({ text: text.slice(lastIndex) })
    }

    return parts.length ? parts : [{ text }]
}

export interface KeyboardInteractiveAuthProps {
    profile: SSHProfile
    prompt: KeyboardInteractivePrompt
    step?: number
    /** Called after the last answer was sent */
    onDone?: () => void
    class?: string
}

/**
 * Panel shown over an SSH tab while the server asks keyboard-interactive
 * questions. Answers go into `prompt.responses`; the last step calls
 * `prompt.respond()`.
 */
export function KeyboardInteractiveAuthPanel (props: KeyboardInteractiveAuthProps) {
    const t = useTranslate()
    const passwordStorage = useService(PasswordStorageService)
    const platform = useService(PlatformService)
    const notifications = useService(NotificationsService)
    const prompt = props.prompt
    const [step, setStep] = createSignal(props.step ?? 0)
    const [responses, setResponses] = createSignal<string[]>([...prompt.responses])
    const [remember, setRemember] = createSignal(false)
    let input!: HTMLInputElement

    const setResponse = (index: number, value: string) => {
        prompt.responses[index] = value
        setResponses(r => r.map((x, i) => i === index ? value : x))
    }

    passwordStorage.loadPassword(props.profile).then(savedPassword => {
        if (savedPassword != null) {
            for (let i = 0; i < prompt.prompts.length; i++) {
                if (prompt.isAPasswordPrompt(i) && !prompt.responses[i]) {
                    setResponse(i, savedPassword)
                }
            }
        }
    }, () => null)

    const isPassword = () => prompt.isAPasswordPrompt(step())
    const shouldEcho = () => prompt.prompts[step()].echo ?? false
    const isLast = () => step() === prompt.prompts.length - 1

    const openPromptLink = (url: string|undefined, event: Event) => {
        event.preventDefault()
        if (url) {
            platform.openExternal(url)
        }
    }

    const previous = () => {
        if (step() > 0) {
            setStep(step() - 1)
        }
        input.focus()
    }

    const savePassword = async (password: string) => {
        try {
            await passwordStorage.savePassword(props.profile, password)
        } catch (e) {
            notifications.error(t('Could not save the password'), String(e?.message ?? e))
        }
    }

    const next = () => {
        const current = step()
        if (isPassword() && remember()) {
            void savePassword(prompt.responses[current])
        }
        if (current === prompt.prompts.length - 1) {
            prompt.respond()
            props.onDone?.()
            return
        }
        setStep(current + 1)
        input.focus()
    }

    // keydown, not keyup: the keyup would land on the next step's field and skip it
    const onEnter = (e: KeyboardEvent) => {
        if (e.key === 'Enter') {
            next()
        }
    }

    return <div class={['keyboard-interactive-auth-panel', props.class]} onClick={e => e.stopPropagation()}>
        <div class='tw:flex'>
            <strong>{t('Keyboard-interactive auth')}</strong>
            <div class='tw:ms-2'>{sanitizeServerText(prompt.name)}</div>
        </div>

        <div class='prompt-text'>
            <For each={parsePromptText(sanitizeServerText(prompt.prompts[step()].prompt))}>{part =>
                <Show when={part.url} fallback={<span>{part.text}</span>}>
                    <a class='tw:text-primary tw:underline' href={part.url} rel='noreferrer noopener' onClick={e => openPromptLink(part.url, e)}>{part.text}</a>
                </Show>
            }</For>
        </div>

        <Show when={shouldEcho()} fallback={
            <PasswordInput
                class='ki-response tw:mt-2'
                ref={el => { input = el; autofocus(el) }}
                placeholder='Response'
                value={responses()[step()] ?? ''}
                onInput={v => setResponse(step(), v)}
                onKeyDown={onEnter}
            />
        }>
            <Input
                class='ki-response tw:mt-2'
                ref={[el => { input = el }, autofocus]}
                placeholder='Response'
                value={responses()[step()] ?? ''}
                onInput={e => setResponse(step(), e.currentTarget.value)}
                onKeyDown={onEnter}
            />
        </Show>

        <div class='tw:mt-4 tw:flex tw:items-center'>
            <Show when={isPassword()}>
                <Checkbox checked={remember()} onChange={setRemember} text={t('Save password')} />
            </Show>

            <div class='tw:ms-auto' />

            <Show when={step() > 0}>
                <Button variant='secondary' class='ki-back tw:me-4' onClick={previous}>{t('Back')}</Button>
            </Show>

            <Button class='ki-next' onClick={next}>
                <Show when={!isLast()} fallback={<span>{t('Finish')}</span>}>
                    <span>{t('Next')}</span>
                </Show>
            </Button>
        </div>
    </div>
}

/** Angular-era name, kept for plugins (`KeyboardInteractiveAuthComponent` was exported by the module) */
export const KeyboardInteractiveAuthComponent = KeyboardInteractiveAuthPanel
