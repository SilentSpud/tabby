// The settings dialog's two-step login section: an authenticator app, email codes, recovery codes.
import { Show, createSignal } from 'solid-js'
import { errorText, mfa } from '../api'
import type { MfaMethod } from '../api'
import { copyToClipboard } from '../browser'
import { tr } from '../i18n'
import type { TotpSetup } from '../types'
import { ErrorLine, Field, Nf, createQuery } from '../ui'

export function MfaSection () {
    const status = createQuery(() => null, mfa.settings)
    const [failed, setFailed] = createSignal<string | null>(null)
    const [setup, setSetup] = createSignal<TotpSetup | null>(null)
    const [emailPending, setEmailPending] = createSignal(false)
    const [code, setCode] = createSignal('')
    const [codes, setCodes] = createSignal<string[] | null>(null)
    /** What a current code is being asked for */
    const [guarded, setGuarded] = createSignal<'totp' | 'email' | 'recovery' | null>(null)
    const [method, setMethod] = createSignal<MfaMethod>('totp')
    const [busy, setBusy] = createSignal(false)
    const error = () => failed() ?? status.error()

    /** Runs a call, shows its error, reloads the status after */
    const act = async (run: () => Promise<void>) => {
        setBusy(true)
        try {
            await run()
            setFailed(null)
            setCode('')
            status.refetch()
        } catch (e) {
            setFailed(errorText(e))
        }
        setBusy(false)
    }
    const submit = (run: () => Promise<void>) => (e: Event) => {
        e.preventDefault()
        void act(run)
    }
    const showCodes = (fresh: string[] | null) => {
        if (fresh) {
            setCodes(fresh)
        }
    }
    const addApp = () => act(async () => { setSetup(await mfa.beginTotp()) })
    const confirmApp = submit(async () => {
        showCodes(await mfa.confirmTotp(code()))
        setSetup(null)
    })
    const addEmail = () => act(async () => {
        await mfa.beginEmail()
        setEmailPending(true)
    })
    const confirmEmail = submit(async () => {
        showCodes(await mfa.confirmEmail(code()))
        setEmailPending(false)
    })
    const sendCode = () => act(async () => {
        await mfa.sendCode()
        setMethod('email')
    })
    const ask = (what: 'totp' | 'email' | 'recovery') => {
        setMethod(status.data()?.totp ? 'totp' : status.data()?.email ? 'email' : 'recovery')
        setCode('')
        setGuarded(what)
    }
    const runGuarded = submit(async () => {
        const what = guarded()
        if (what === 'recovery') {
            setCodes(await mfa.regenerateRecovery(method(), code()))
        } else if (what) {
            await mfa.disable(what, method(), code())
        }
        setGuarded(null)
    })
    const codeField = (numeric: boolean) => <Field class='mt-2 mb-2' inputClass='mono' id='dlg-mfa-code' label={tr('mfa.code')} value={code()} onInput={setCode}
        input={{ required: true, autocomplete: 'one-time-code', autocapitalize: 'none', spellcheck: false, inputmode: numeric ? 'numeric' : 'text' }} />
    const buttons = (cancel: () => void) => <>
        <button class='btn btn-primary btn-sm' type='submit' disabled={busy()}>{tr('mfa.confirm')}</button>
        <button class='btn btn-secondary btn-sm' type='button' onClick={cancel}>{tr('common.cancel')}</button>
    </>

    return <section class='mb-3 mt-4'>
        <h5>{tr('mfa.title')}</h5>
        <small class='text-muted d-block mb-2'>{tr('mfa.intro')}</small>
        <Show when={codes()}>
            <div class='alert alert-warning dlg-confirm'>
                <Nf i='warning' />
                <div class='grow'>
                    <div>{tr('mfa.recovery_save')}</div>
                    <pre class='mono'>{codes()?.join('\n')}</pre>
                </div>
                <button class='btn btn-dark btn-sm' title={tr('settings.copy')} onClick={() => copyToClipboard(codes()?.join('\n') ?? '')}><Nf i='copy' /></button>
                <button class='btn btn-secondary btn-sm' onClick={() => setCodes(null)}>{tr('mfa.recovery_done')}</button>
            </div>
        </Show>
        <Show when={status.data()}>{s => <>
            <div class='row'>
                <span class='grow'><Nf i='key' /> {tr('mfa.app')}</span>
                <Show when={s().totp} fallback={<button class='btn btn-dark btn-sm' disabled={busy()} onClick={addApp}>{tr('mfa.app_add')}</button>}>
                    <span class='text-muted'>{tr('mfa.app_on')}</span>
                    <button class='btn btn-secondary btn-sm' onClick={() => ask('totp')}>{tr('mfa.turn_off')}</button>
                </Show>
            </div>
            <div class='row mt-2'>
                <span class='grow'><Nf i='shield' /> {tr('mfa.email')}</span>
                <Show when={s().email} fallback={
                    <Show when={s().email_available} fallback={<small class='text-muted'>{tr('mfa.email_unavailable')}</small>}>
                        <button class='btn btn-dark btn-sm' disabled={busy()} onClick={addEmail}>{tr('mfa.turn_on')}</button>
                    </Show>
                }>
                    <span class='text-muted'>{tr('mfa.app_on')}</span>
                    <button class='btn btn-secondary btn-sm' onClick={() => ask('email')}>{tr('mfa.turn_off')}</button>
                </Show>
            </div>
            <Show when={s().totp || s().email}>
                <div class='row mt-2'>
                    <span class='grow'>{tr('mfa.recovery')} <small class='text-muted'>{tr('mfa.recovery_left', { n: s().recovery_left })}</small></span>
                    <button class='btn btn-secondary btn-sm' onClick={() => ask('recovery')}><Nf i='rotate' /><span>{tr('mfa.recovery_new')}</span></button>
                </div>
            </Show>
        </>}</Show>
        {/* The QR code would push it out of view, so that form shows its own */}
        <Show when={!setup()}><ErrorLine message={error()} /></Show>
        <Show when={setup()}>{s =>
            <form class='mt-2' onSubmit={confirmApp}>
                <small class='text-muted d-block'>{tr('mfa.app_scan')}</small>
                {/* Server-made SVG of the otpauth URL; nothing a user typed goes into its markup */}
                <div class='mfa-qr' innerHTML={s().qr_svg} />
                <small class='text-muted d-block mono'>{tr('mfa.app_key', { key: s().secret })}</small>
                <ErrorLine message={error()} />
                {codeField(true)}
                {buttons(() => setSetup(null))}
            </form>
        }</Show>
        <Show when={emailPending()}>
            <form class='mt-2' onSubmit={confirmEmail}>
                <small class='text-muted d-block'>{tr('mfa.email_check')}</small>
                {codeField(true)}
                {buttons(() => setEmailPending(false))}
            </form>
        </Show>
        <Show when={guarded()}>
            <form class='alert alert-warning dlg-confirm' onSubmit={runGuarded}>
                <div class='grow'>
                    <div>{tr('mfa.reauth')}</div>
                    {codeField(false)}
                    <div class='row-wrap'>
                        <Show when={status.data()?.totp && method() !== 'totp'}>
                            <button class='btn btn-link btn-sm' type='button' onClick={() => setMethod('totp')}>{tr('mfa.use_app')}</button>
                        </Show>
                        <Show when={status.data()?.email}>
                            <button class='btn btn-link btn-sm' type='button' disabled={busy()} onClick={sendCode}>{tr('mfa.use_email')}</button>
                        </Show>
                        <Show when={method() !== 'recovery'}>
                            <button class='btn btn-link btn-sm' type='button' onClick={() => setMethod('recovery')}>{tr('mfa.use_recovery')}</button>
                        </Show>
                    </div>
                </div>
                {buttons(() => setGuarded(null))}
            </form>
        </Show>
    </section>
}
