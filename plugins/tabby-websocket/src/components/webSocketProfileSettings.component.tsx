import { createSignal, Show, untrack } from 'solid-js'
import {
    Backend, Button, Checkbox, Input, Label, ModalService, NativeSelect, Nav, NumberInput, ProfileSettingsProps, PromptModal,
    Textarea, useService, useTranslate,
} from 'tabby-core'
import { InputProcessingSettings, LoginScriptsSettings, StreamProcessingSettings } from 'tabby-terminal'
import { usesCredential, type WebSocketAuthPlacement, type WebSocketProfile } from '../api'
import { WebSocketCredentialService } from '../credentials'
import type { WebSocketInputFrames, WebSocketProtocolMode } from '../protocols'
import { hasNativeWebSockets } from '../transport'
import { validateWebSocketUrl } from '../url'

const hint = 'tw:block tw:mt-1 tw:text-xs tw:text-muted-foreground'

/**
 * The WebSocket part of the profile editor
 * @hidden
 */
export function WebSocketProfileSettings (props: ProfileSettingsProps<WebSocketProfile>) {
    const t = useTranslate()
    const credentials = useService(WebSocketCredentialService)
    const modals = useService(ModalService)
    const native = hasNativeWebSockets(useService(Backend))
    const options = () => props.profile.options
    const update = (fn: (o: WebSocketProfile['options']) => void) => props.update(p => fn(p.options))
    const mode = () => options().mode ?? 'raw'
    const urlError = () => validateWebSocketUrl(options().url ?? '')

    const [hasCredential, setHasCredential] = createSignal(false)
    const refreshCredential = (url: string) => {
        if (validateWebSocketUrl(url)) {
            setHasCredential(false)
            return
        }
        credentials.load(url).then(saved => setHasCredential(saved !== null), () => setHasCredential(false))
    }
    untrack(() => refreshCredential(props.profile.options.url ?? ''))

    const setCredential = async () => {
        const result = await modals.open(PromptModal, {
            prompt: mode() === 'ttyd' ? t('ttyd credential (user:password)') : t('Token'),
            password: true,
        }).result.catch(() => null) as { value?: unknown }|null
        if (typeof result?.value !== 'string' || !result.value) {
            return
        }
        await credentials.save(options().url, result.value)
        setHasCredential(true)
    }

    const forgetCredential = () => {
        setHasCredential(false)
        credentials.delete(options().url).catch(() => null)
    }

    return <div class='websocket-profile-settings'>
        <Nav defaultValue='general'>
            <Nav.List>
                <Nav.Link value='general'>{t('General')}</Nav.Link>
                <Nav.Link value='login-scripts'>{t('Login scripts')}</Nav.Link>
                <Nav.Link value='input'>{t('Input')}</Nav.Link>
            </Nav.List>

            <Nav.Content value='general'>
                <div class='tw:mb-4'>
                    <Label class='tw:block tw:mb-1.5'>{t('URL')}</Label>
                    <Input
                        type='text'
                        placeholder='wss://example.com/terminal'
                        value={options().url ?? ''}
                        aria-invalid={urlError() ? 'true' : 'false'}
                        onInput={e => {
                            const value = e.currentTarget.value
                            update(o => { o.url = value })
                        }}
                        onChange={e => refreshCredential(e.currentTarget.value)}
                    />
                    <Show when={urlError()}>
                        <small class='tw:block tw:mt-1 tw:text-xs tw:text-destructive'>{t(urlError()!)}</small>
                    </Show>
                </div>

                <div class='tw:mb-4'>
                    <Label class='tw:block tw:mb-1.5'>{t('Protocol')}</Label>
                    <NativeSelect onChange={e => {
                        const value = e.currentTarget.value as WebSocketProtocolMode
                        update(o => { o.mode = value })
                    }}>
                        <option value='raw' selected={mode() === 'raw'}>{t('Raw (xterm.js attach)')}</option>
                        <option value='ttyd' selected={mode() === 'ttyd'}>ttyd</option>
                        <option value='k8s' selected={mode() === 'k8s'}>{t('Kubernetes exec / attach')}</option>
                    </NativeSelect>
                    <small class={hint}>
                        <Show when={mode() === 'raw'}>{t('Every message is terminal data; there is no resize message')}</Show>
                        <Show when={mode() === 'ttyd'}>{t('Point it at ttyd\'s /ws endpoint')}</Show>
                        <Show when={mode() === 'k8s'}>{t('An exec or attach URL of the API server, with tty=true')}</Show>
                    </small>
                </div>

                <Show when={mode() === 'raw'}>
                    <div class='tw:mb-4'>
                        <Label class='tw:block tw:mb-1.5'>{t('Subprotocol')}</Label>
                        <Input
                            type='text'
                            placeholder={t('None')}
                            value={options().subprotocol ?? ''}
                            onInput={e => {
                                const value = e.currentTarget.value
                                update(o => { o.subprotocol = value || null })
                            }}
                        />
                        <small class={hint}>{t('Several can be listed, separated by commas')}</small>
                    </div>

                    <div class='tw:mb-4'>
                        <Label class='tw:block tw:mb-1.5'>{t('Send keystrokes as')}</Label>
                        <NativeSelect onChange={e => {
                            const value = e.currentTarget.value as WebSocketInputFrames
                            update(o => { o.inputFrames = value })
                        }}>
                            <option value='text' selected={options().inputFrames !== 'binary'}>{t('Text messages')}</option>
                            <option value='binary' selected={options().inputFrames === 'binary'}>{t('Binary messages')}</option>
                        </NativeSelect>
                    </div>

                    <div class='tw:mb-4'>
                        <Label class='tw:block tw:mb-1.5'>{t('Authentication')}</Label>
                        <NativeSelect onChange={e => {
                            const value = e.currentTarget.value as WebSocketAuthPlacement
                            update(o => { o.auth = value })
                        }}>
                            <option value='none' selected={(options().auth ?? 'none') === 'none'}>{t('None')}</option>
                            <option value='query' selected={options().auth === 'query'}>{t('Token in the query string')}</option>
                            <option value='subprotocol' selected={options().auth === 'subprotocol'}>{t('Token as a subprotocol')}</option>
                            <option value='bearer' selected={options().auth === 'bearer'} disabled={!native}>{t('Authorization: Bearer header')}</option>
                            <option value='basic' selected={options().auth === 'basic'} disabled={!native}>{t('Authorization: Basic header (user:password)')}</option>
                        </NativeSelect>
                        <Show when={!native}>
                            <small class={hint}>{t('Browsers can\'t send headers with a WebSocket, so only the query string and subprotocol work here')}</small>
                        </Show>
                    </div>

                    <Show when={options().auth === 'query'}>
                        <div class='tw:mb-4'>
                            <Label class='tw:block tw:mb-1.5'>{t('Query parameter')}</Label>
                            <Input
                                type='text'
                                placeholder='token'
                                value={options().authParam ?? ''}
                                onInput={e => {
                                    const value = e.currentTarget.value
                                    update(o => { o.authParam = value })
                                }}
                            />
                        </div>
                    </Show>
                </Show>

                <Show when={usesCredential(options())}>
                    <div class='form-line'>
                        <div class='header'>
                            <div class='title'>{mode() === 'ttyd' ? t('ttyd credential') : t('Token')}</div>
                            <div class='description'>
                                <Show when={hasCredential()} fallback={mode() === 'ttyd'
                                    ? t('For ttyd -c: user:password, kept in the keychain or vault')
                                    : t('Kept in the keychain or vault, never in the config')}>
                                    {t('There is a saved credential for this URL')}
                                </Show>
                            </div>
                        </div>
                        <Show when={hasCredential()} fallback={
                            <Button variant='success' class='tw:ms-6' disabled={!!urlError()} onClick={setCredential}>
                                <i class='nf nf-fa-key' />
                                <span>{t('Set')}</span>
                            </Button>
                        }>
                            <Button variant='destructive' class='tw:ms-6' onClick={forgetCredential}>
                                <i class='nf nf-fa-trash_can' />
                                <span>{t('Forget')}</span>
                            </Button>
                        </Show>
                    </div>
                    <Show when={mode() === 'ttyd' && !native}>
                        <small class={hint}>{t('ttyd also checks the credential as a Basic auth header, which a browser can\'t send: use the desktop app, or a proxy in front of ttyd that does the authentication')}</small>
                    </Show>
                </Show>

                <Show when={native}>
                    <div class='tw:mb-4'>
                        <Label class='tw:block tw:mb-1.5'>{t('Extra headers')}</Label>
                        <Textarea
                            rows={3}
                            placeholder='Origin: https://example.com'
                            value={options().headers ?? ''}
                            onInput={e => {
                                const value = e.currentTarget.value
                                update(o => { o.headers = value || null })
                            }}
                        />
                        <small class={hint}>{t('One Name: value per line. Not for secrets: they are saved in the config as they are')}</small>
                    </div>

                    <div class='tw:mb-4'>
                        <Label class='tw:block tw:mb-1.5'>{t('Ping interval (seconds)')}</Label>
                        <NumberInput
                            min={0}
                            max={3600}
                            placeholder='30'
                            value={options().pingInterval ?? 30}
                            onChange={value => update(o => { o.pingInterval = value ?? 0 })}
                        />
                        <small class={hint}>{t('Keeps idle connections open through proxies; 0 sends none')}</small>
                    </div>

                    <div class='tw:mb-4'>
                        <Checkbox
                            text={t('Accept any certificate (self-signed wss)')}
                            checked={!!options().acceptInvalidCertificates}
                            onChange={value => update(o => { o.acceptInvalidCertificates = value })}
                        />
                        <small class={hint}>{t('Anyone between you and the server could read and change the session. Prefer adding the certificate to the system\'s trusted ones')}</small>
                    </div>
                </Show>

                <StreamProcessingSettings options={options()} update={fn => update(o => fn(o))} />
            </Nav.Content>

            <Nav.Content value='login-scripts'>
                <LoginScriptsSettings options={options()} update={fn => update(o => fn(o))} />
            </Nav.Content>

            <Nav.Content value='input'>
                <InputProcessingSettings options={options().input} update={fn => update(o => fn(o.input))} />
            </Nav.Content>
        </Nav>
    </div>
}

/** @deprecated Angular-era name */
export const WebSocketProfileSettingsComponent = WebSocketProfileSettings
