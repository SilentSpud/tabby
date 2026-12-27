// `/`: the terminal iframe, the page's notices and its dialogs. The controls live in the terminal's Tabby Web settings
// tab (bridge host actions); the page shows them itself only while there is no terminal.
import { Show, createEffect, createMemo, createSignal } from 'solid-js'
import type { HostAction } from '../../../bridge/src/bridge'
import { sessionState } from './api'
import { goAfterFlush, logout } from './browser'
import { ConfigDialog } from './dialogs/config'
import { SettingsDialog } from './dialogs/settings'
import { SKIP_ACTIVE, UpgradeDialog } from './dialogs/upgrade'
import { around, tr } from './i18n'
import { isTemporary } from './logic'
import { MainContext, bridge, createMainState } from './state'
import type { SessionState } from './types'
import { ErrorLine, Nf, createQuery } from './ui'

const VERSIONS_HELP = 'https://github.com/SilentSpud/tabby/tree/main/web#building-the-tabby-app'

export function MainView () {
    const state = createQuery(() => null, sessionState)
    return <>
        <Show when={state.error()}><LoadError message={state.error()!} /></Show>
        <Show keyed when={state.data()}>{initial => <Main initial={initial} />}</Show>
    </>
}

function LoadError (props: { message: string }) {
    return <div class='center-page'>
        <div class='center-box'>
            <h3>{tr('main.load_error')}</h3>
            <p class='text-muted'>{props.message}</p>
            <a class='btn btn-secondary' href='/'>{tr('main.try_again')}</a>
        </div>
    </div>
}

function Main ({ initial }: { initial: SessionState }) {
    const main = createMainState(initial)
    // `?kiosk`: only the terminal, no page notices (Eugeny/tabby-web#92)
    const kiosk = new URLSearchParams(location.search).has('kiosk')
    const [configOpen, setConfigOpen] = createSignal(false)
    const [settingsOpen, setSettingsOpen] = createSignal(false)
    /** Answers the bridge's pending `onLimitReached`; the upgrade dialog is open while there is one */
    const [limitAnswer, setLimitAnswer] = createSignal<((connect: boolean) => void) | null>(null)
    let iframe!: HTMLIFrameElement

    const isStaff = () => !!main.user()?.is_staff
    const configId = createMemo(() => main.activeConfig()?.id)
    const version = createMemo(() => main.version()?.version)
    const hasTerminal = () => configId() !== undefined && version() !== undefined

    if (!bridge()) {
        console.warn('window.tabbyBridge is missing; is /bridge/bridge.js served?')
    }
    bridge()?.onSockets(list => { main.setSockets(list) })
    bridge()?.onLimitReached(() => sessionStorage.getItem(SKIP_ACTIVE) !== null || new Promise(resolve => { setLimitAnswer(() => resolve) }))
    bridge()?.onSaveFailed((_id, message) => { main.setError(tr('main.save_failed', { message })) })
    bridge()?.onHostAction(action => {
        switch (action) {
            case 'configs': return void setConfigOpen(true)
            case 'settings': return void setSettingsOpen(true)
            case 'admin': return void goAfterFlush('/admin')
            case 'login': return void goAfterFlush('/login')
            case 'logout': return void logout()
        }
    })
    createEffect(
        (): HostAction[] => ['configs', ...isStaff() ? ['admin'] as const : [], ...main.loggedIn() ? ['settings', 'logout'] as const : ['login'] as const],
        actions => bridge()?.setHostActions(actions),
    )

    // Points the iframe at the active config and version whenever either changes
    createEffect(() => ({ id: configId(), running: version(), reloads: main.reloads() }), ({ id, running }) => {
        const config = main.activeConfig()
        if (!config || id === undefined || running === undefined) {
            return void bridge()?.unload()
        }
        const { custom_connection_gateway: url, custom_connection_gateway_token: authToken } = main.user() ?? {}
        void bridge()?.load({
            iframe: iframe as any,
            configId: id,
            temporary: isTemporary(config),
            version: running,
            gateway: url ? { url, authToken: authToken ?? '' } : null,
            connectionLimit: main.limit,
            kiosk,
        })
        void main.recordSelection(id, running)
    })

    const noApp = around('main.no_app', 'link')
    const saveHint = around('main.save_hint', 'link')
    return <MainContext value={main}>
        <div class='main'>
            <div class='main-terminal'>
                {/* Without a terminal nothing else offers these */}
                <Show when={!hasTerminal()}>
                    <nav class='main-bar'>
                        <img class='main-logo' src='/logo.svg' alt='Tabby' />
                        <div class='main-bar-spacer' />
                        <Show when={isStaff()}>
                            <a class='main-bar-btn' href='/admin' title={tr('main.admin')}><Nf i='shield' class='nf-lg' /></a>
                        </Show>
                        <button class='main-bar-btn' title={tr('main.manage_configs')} onClick={() => setConfigOpen(true)}>
                            <Nf i='file' class='nf-lg' />
                        </button>
                        <Show when={main.loggedIn()} fallback={
                            <a class='main-bar-btn' href='/login' title={tr('main.log_in')}><Nf i='signIn' class='nf-lg' /></a>
                        }>
                            <button class='main-bar-btn' title={tr('main.settings')} onClick={() => setSettingsOpen(true)}>
                                <Nf i='gear' class='nf-lg' />
                            </button>
                            <button class='main-bar-btn' title={tr('main.log_out')} onClick={() => void logout()}>
                                <Nf i='signOut' class='nf-lg' />
                            </button>
                        </Show>
                    </nav>
                </Show>
                {/* Serial profiles (Web Serial) and Ctrl+Shift+V; a cross-origin frame (APP_ORIGIN) gets neither by default */}
                <iframe ref={iframe} class='main-frame' title='Tabby' allow='serial; clipboard-read' hidden={!hasTerminal()} />
                <ErrorLine message={main.error()} />
                {/* F2: versions, not configs */}
                <Show when={!main.versions.length}>
                    <div class='alert alert-warning'>
                        <Nf i='warning' />
                        <div>{noApp[0]}<a href={VERSIONS_HELP} target='_blank' rel='noopener'>{tr('main.no_app_link')}</a>{noApp[1]}</div>
                    </div>
                </Show>
                <Show when={main.missing()}>
                    <div class='alert alert-warning'>
                        <Nf i='warning' />
                        <div>{tr('main.missing_version', { version: main.missing()! })}</div>
                    </div>
                </Show>
                <Show when={hasTerminal() && !main.loggedIn() && !kiosk}>
                    <div class='alert alert-warning'>
                        <Nf i='save' />
                        <div>{saveHint[0]}<a href='/login'>{tr('main.save_hint_link')}</a>{saveHint[1]}</div>
                    </div>
                </Show>
            </div>
            <ConfigDialog open={configOpen()} onClose={() => setConfigOpen(false)} />
            <SettingsDialog open={settingsOpen()} onClose={() => setSettingsOpen(false)} />
            <UpgradeDialog open={limitAnswer() !== null} onAnswer={connect => {
                limitAnswer()?.(connect)
                setLimitAnswer(null)
            }} />
        </div>
    </MainContext>
}
