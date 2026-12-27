// `/login`: the local login form when `LOCAL_LOGIN` is on, and one button per configured provider. A login that
// passed its first step and owes a code shows the challenge.
import { For, Show, createSignal, untrack } from 'solid-js'
import { loginState } from './api'
import { go, localLogin, mfaCancel, mfaEmail, mfaVerify } from './browser'
import { tr } from './i18n'
import { providerIcon } from './icons'
import type { MfaChallenge, Provider } from './types'
import { ErrorLine, Field, Nf, Result, createQuery } from './ui'

export function Login () {
    const state = createQuery(() => null, loginState)
    return <div class='login'>
        <Result query={state}>{({ mfa, providers, local_login: local }) =>
            mfa ? <Challenge challenge={mfa} /> : <div class='login-view login-stack'>
                <Show when={local}><LocalLogin /></Show>
                <Show when={local && providers.length}><p class='login-or text-muted'>{tr('login.or')}</p></Show>
                <Show when={!local || providers.length}><Providers providers={providers} /></Show>
            </div>
        }</Result>
    </div>
}

function LocalLogin () {
    const [username, setUsername] = createSignal('')
    const [password, setPassword] = createSignal('')
    const [error, setError] = createSignal<string | null>(null)
    const [busy, setBusy] = createSignal(false)
    const submit = async (e: Event) => {
        e.preventDefault()
        setBusy(true)
        const status = await localLogin(username(), password())
        if (status === 200) {
            return go('/')
        }
        if (status === 202) {
            // A second step is owed: the page shows the challenge now
            return go('/login')
        }
        setBusy(false)
        setPassword('')
        setError(status === 400 ? tr('login.invalid') : status === 429 ? tr('login.locked') : tr('login.failed'))
    }
    return <form class='login-local' onSubmit={submit}>
        <ErrorLine message={error()} />
        <Field id='login-username' label={tr('login.username')} value={username()} onInput={setUsername}
            input={{ name: 'username', required: true, autocomplete: 'username', autocapitalize: 'none' }} />
        <Field id='login-password' label={tr('login.password')} value={password()} onInput={setPassword}
            input={{ name: 'password', type: 'password', required: true, autocomplete: 'current-password' }} />
        <button class='btn btn-primary' type='submit' disabled={busy()}>{tr('login.log_in')}</button>
    </form>
}

function Providers (props: { providers: Provider[] }) {
    return <Show when={props.providers.length} fallback={<div class='login-view login-none'>
        <p>{tr('login.no_providers')}</p>
        <p class='text-muted'>{tr('login.contact_admin')}</p>
    </div>}>
        <div class='login-view login-buttons'>
            <For each={props.providers}>{p =>
                <a class={`btn ${p.cls}`} href={`/api/1/auth/social/login/${p.id}`}>
                    <Nf i={providerIcon(p.icon)} />
                    <span>{tr('login.log_in_with', { name: p.name })}</span>
                </a>
            }</For>
        </div>
    </Show>
}

function Challenge (props: { challenge: MfaChallenge }) {
    const [method, setMethod] = createSignal<'totp' | 'email' | 'recovery'>(untrack(() => props.challenge.totp ? 'totp' : 'email'))
    const [code, setCode] = createSignal('')
    const [error, setError] = createSignal<string | null>(null)
    const [sent, setSent] = createSignal(false)
    const [busy, setBusy] = createSignal(false)

    const emailCode = async () => {
        setBusy(true)
        const status = await mfaEmail()
        setBusy(false)
        if (status === 200) {
            setError(null)
            setSent(true)
            setMethod('email')
        } else if (status === 410) {
            go('/login')
        } else {
            setError(status === 409 ? tr('mfa.resend_wait') : tr('mfa.failed'))
        }
    }
    const submit = async (e: Event) => {
        e.preventDefault()
        setBusy(true)
        const { status, body } = await mfaVerify(method(), code())
        if (status === 200) {
            return go(typeof body?.next === 'string' ? body.next : '/')
        }
        setBusy(false)
        setCode('')
        setError(status === 400 ? tr('mfa.invalid') : status === 410 ? tr('mfa.expired') : status === 429 ? tr('mfa.locked') : tr('mfa.failed'))
    }
    const cancel = async () => {
        await mfaCancel()
        go('/login')
    }
    return <div class='login-view login-stack'>
        <form class='login-local' onSubmit={submit}>
            <h4>{tr('mfa.title')}</h4>
            <p class='text-muted'>
                {method() === 'totp' ? tr('mfa.challenge') : method() === 'email' ? tr('mfa.challenge_email') : tr('mfa.challenge_recovery')}
            </p>
            <ErrorLine message={error()} />
            <Show when={sent()}><p class='text-muted'>{tr('mfa.email_sent')}</p></Show>
            <Field id='mfa-code' label={method() === 'recovery' ? tr('mfa.recovery_code') : tr('mfa.code')} value={code()} onInput={setCode}
                input={{
                    name: 'code', required: true, autocomplete: 'one-time-code', autocapitalize: 'none', spellcheck: false,
                    // `autofocus` only works on elements in the page's own HTML
                    ref: el => queueMicrotask(() => el.focus()),
                    get inputmode () { return method() === 'recovery' ? 'text' : 'numeric' },
                }} />
            <button class='btn btn-primary' type='submit' disabled={busy()}>{tr('mfa.verify')}</button>
        </form>
        <div class='login-alternatives'>
            <Show when={props.challenge.totp && method() !== 'totp'}>
                <button class='btn btn-link' onClick={() => setMethod('totp')}>{tr('mfa.use_app')}</button>
            </Show>
            <Show when={props.challenge.email}>
                <button class='btn btn-link' disabled={busy()} onClick={emailCode}>
                    {method() === 'email' && sent() ? tr('mfa.resend') : tr('mfa.use_email')}
                </button>
            </Show>
            <Show when={method() !== 'recovery'}>
                <button class='btn btn-link' onClick={() => setMethod('recovery')}>{tr('mfa.use_recovery')}</button>
            </Show>
            <button class='btn btn-link text-muted' onClick={cancel}>{tr('mfa.cancel')}</button>
        </div>
    </div>
}
