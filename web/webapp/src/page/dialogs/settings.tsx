// Settings: logins (B15), sync token, sessions, two-step login, custom gateway, connections, language, about.
import { For, Show, createSignal } from 'solid-js'
import * as api from '../api'
import { copyToClipboard, logoutEverywhere, setLanguage } from '../browser'
import { around, locale, tr } from '../i18n'
import { providerIcon } from '../icons'
import languages from '../languages.json'
import { gatewayUpdate } from '../logic'
import { useMain } from '../state'
import { Dialog, ErrorLine, Field, Nf } from '../ui'
import { ConnectionList } from './connections'
import { MfaSection } from './mfa'

export function SettingsDialog (props: { open: boolean, onClose: () => void }) {
    return <Dialog open={props.open} onClose={props.onClose} class='dlg-settings'><SettingsBody onClose={props.onClose} /></Dialog>
}

/** Built on each opening, so the fields start from the saved user and Cancel just drops them */
function SettingsBody (props: { onClose: () => void }) {
    const main = useMain()
    const [gatewayOn, setGatewayOn] = createSignal(!!main.user()?.custom_connection_gateway)
    const [address, setAddress] = createSignal(main.user()?.custom_connection_gateway ?? '')
    const [token, setToken] = createSignal(main.user()?.custom_connection_gateway_token ?? '')
    // Only the hash is stored, so a token is shown just once, right after it's generated
    const [syncToken, setSyncToken] = createSignal<string | null>(null)
    const [error, setError] = createSignal<string | null>(null)
    const [confirmRegenerate, setConfirmRegenerate] = createSignal(false)
    const [confirmLogout, setConfirmLogout] = createSignal(false)
    const gatewayHelp = around('settings.gateway_help', 'link')

    const regenerate = async () => {
        try {
            setSyncToken(await api.regenerateToken())
            setConfirmRegenerate(false)
        } catch (e) {
            setError(api.errorText(e))
        }
    }
    const apply = async () => {
        const before = main.user()
        try {
            const saved = await api.updateUser(gatewayUpdate(gatewayOn(), address(), token()))
            main.setUser(saved)
            if (before?.custom_connection_gateway !== saved.custom_connection_gateway
                || before?.custom_connection_gateway_token !== saved.custom_connection_gateway_token) {
                main.reload()
            }
            props.onClose()
        } catch (e) {
            setError(api.errorText(e))
        }
    }
    return <>
        <header class='dlg-header'><h3>{tr('settings.title')}</h3></header>
        <div class='dlg-body'>
            <ErrorLine message={error()} />
            <section class='mb-3'>
                <h5>{tr('settings.logins')}</h5>
                <LoginList onError={setError} />
                <Show when={main.user()?.is_sponsor}>
                    <div class='alert alert-success'><Nf i='check' /><div>{tr('settings.sponsor_thanks')}</div></div>
                </Show>
                <Show when={main.githubLogin && !main.links().some(l => l.provider === 'github')}>
                    <a class='btn btn-info' href='/api/1/auth/social/login/github'><Nf i='github' /><span>{tr('settings.connect_github')}</span></a>
                </Show>
            </section>
            <section class='mb-3 mt-4'>
                <h5>{tr('settings.sync')}</h5>
                <Show when={syncToken()} fallback={
                    <div class='row'>
                        <small class='text-muted grow'>{tr('settings.sync_hidden')}</small>
                        <button class='btn btn-dark' title={tr('settings.regenerate')} onClick={() => setConfirmRegenerate(true)}>
                            <Nf i='rotate' /><span>{tr('settings.regenerate')}</span>
                        </button>
                    </div>
                }>
                    <div class='row'>
                        <Field class='grow' inputClass='mono' id='dlg-sync-token' label={tr('settings.sync_token')} value={syncToken()!}
                            onInput={() => { }} input={{ readonly: true }} />
                        <button class='btn btn-dark' title={tr('settings.copy')} onClick={() => copyToClipboard(syncToken()!)}><Nf i='copy' /></button>
                    </div>
                    <div class='alert alert-warning dlg-confirm'><Nf i='warning' /><div class='grow'>{tr('settings.sync_once')}</div></div>
                </Show>
                <Show when={confirmRegenerate()}>
                    <div class='alert alert-warning dlg-confirm'>
                        <div class='grow'>{tr('settings.regenerate_warning')}</div>
                        <button class='btn btn-warning btn-sm' onClick={regenerate}>{tr('settings.regenerate')}</button>
                        <button class='btn btn-secondary btn-sm' onClick={() => setConfirmRegenerate(false)}>{tr('common.cancel')}</button>
                    </div>
                </Show>
            </section>
            <section class='mb-3 mt-4'>
                <h5>{tr('settings.sessions')}</h5>
                <small class='text-muted d-block mb-2'>{tr('settings.sessions_help')}</small>
                <button class='btn btn-secondary' onClick={() => setConfirmLogout(true)}>
                    <Nf i='signOut' /><span>{tr('settings.log_out_everywhere')}</span>
                </button>
                <Show when={confirmLogout()}>
                    <div class='alert alert-warning dlg-confirm'>
                        <div class='grow'>{tr('settings.log_out_everywhere_warning')}</div>
                        <button class='btn btn-warning btn-sm' onClick={() => void logoutEverywhere()}>{tr('settings.log_out_everywhere')}</button>
                        <button class='btn btn-secondary btn-sm' onClick={() => setConfirmLogout(false)}>{tr('common.cancel')}</button>
                    </div>
                </Show>
            </section>
            <MfaSection />
            <section class='mb-3 mt-4'>
                <h5>{tr('settings.gateway')}</h5>
                <label class='switch'>
                    <input type='checkbox' checked={gatewayOn()} onChange={e => setGatewayOn(e.currentTarget.checked)} />
                    <span>{tr('settings.use_gateway')}</span>
                </label>
                <small class='text-muted d-block'>
                    {gatewayHelp[0]}
                    <a href='https://github.com/Eugeny/tabby-connection-gateway#readme' target='_blank' rel='noopener'>tabby-connection-gateway</a>
                    {gatewayHelp[1]}
                </small>
            </section>
            {/* Hidden decoys so password managers don't fill the gateway token with a login */}
            <form autocomplete='off' onSubmit={e => e.preventDefault()}>
                <input class='d-none' type='text' name='fakeusername' tabindex='-1' />
                <input class='d-none' type='password' name='fakepassword' tabindex='-1' />
                <Show when={gatewayOn()}>
                    <Field class='mb-3' id='dlg-gw-addr' label={tr('settings.gateway_address')} value={address()} onInput={setAddress}
                        input={{ name: 'custom_connection_gateway', placeholder: 'wss://1.2.3.4', autocomplete: 'off' }} />
                    <Field class='mb-3' id='dlg-gw-token' label={tr('settings.gateway_token')} value={token()} onInput={setToken}
                        input={{ type: 'password', name: 'custom_connection_gateway_token', placeholder: '123', autocomplete: 'new-password' }} />
                </Show>
            </form>
            <Show when={main.sockets().length}>
                <section class='mb-3 mt-4'>
                    <h5>{tr('settings.active_connections')}</h5>
                    <ConnectionList />
                </section>
            </Show>
            <section class='mb-3 mt-4'>
                <h5>{tr('settings.language')}</h5>
                <select class='input' aria-label={tr('settings.language')} onChange={e => setLanguage(e.currentTarget.value)}>
                    <For each={languages}>{([code, name]) => <option value={code} selected={code === locale()}>{name}</option>}</For>
                </select>
            </section>
            <section class='mb-3 mt-4'>
                <h5>{tr('settings.about')}</h5>
                <a class='btn btn-secondary' href='https://github.com/SilentSpud/tabby' target='_blank' rel='noopener'>
                    <Nf i='github' /><span>SilentSpud/tabby</span>
                </a>
            </section>
        </div>
        <footer class='dlg-footer'>
            <div class='text-muted'>{tr('settings.account_id', { id: main.user()?.id ?? '' })}</div>
            <div class='grow' />
            <button class='btn btn-primary' onClick={apply}>{tr('settings.apply')}</button>
            <button class='btn btn-secondary' onClick={() => props.onClose()}>{tr('common.cancel')}</button>
        </footer>
    </>
}

/** Every login with a Disconnect button; the last one has none unless a local password remains, as on the server */
function LoginList (props: { onError: (message: string) => void }) {
    const main = useMain()
    const disconnect = async (id: number) => {
        try {
            const links = await api.disconnectSocial(id)
            // `github_username` follows the oldest GitHub link, as the server picks it
            const github = links.find(l => l.provider === 'github')?.label ?? null
            main.setUser(u => u && { ...u, github_username: github })
            main.setLinks(links)
        } catch (e) {
            props.onError(api.errorText(e))
        }
    }
    return <ul class='login-list'>
        <For each={main.links()}>{link =>
            <li>
                <Nf i={providerIcon(link.provider.split('-')[0])} />
                <span class='grow'><span class='text-muted'>{link.provider} </span><strong>{link.label}</strong></span>
                <Show when={main.passwordLogin || main.links().length > 1}>
                    <button class='btn btn-secondary btn-sm' onClick={() => void disconnect(link.id)}>{tr('common.disconnect')}</button>
                </Show>
            </li>
        }</For>
    </ul>
}
