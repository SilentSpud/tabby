import { Show } from 'solid-js'
import { HostAppService, Nav, Platform, ProfileSettingsProps, useService, useTranslate } from 'tabby-core'
import { InputProcessingSettings, LoginScriptsSettings, StreamProcessingSettings } from 'tabby-terminal'
import { examplePipePath, type TelnetProfile, type TelnetTransport } from '../session'

/**
 * The Telnet / raw socket part of the profile editor
 * @hidden
 */
export function TelnetProfileSettings (props: ProfileSettingsProps<TelnetProfile>) {
    const t = useTranslate()
    const hostApp = useService(HostAppService)
    const isWeb = hostApp.platform === Platform.Web
    const isPipe = () => props.profile.options.transport === 'pipe'
    const options = () => props.profile.options
    const update = (fn: (o: TelnetProfile['options']) => void) => props.update(p => fn(p.options))

    return <div class='telnet-profile-settings'>
        <Nav defaultValue='general'>
            <Nav.List class='nav-tabs'>
                <Nav.Link value='general'>{t('General')}</Nav.Link>
                <Nav.Link value='login-scripts'>{t('Login scripts')}</Nav.Link>
                <Nav.Link value='input'>{t('Input')}</Nav.Link>
            </Nav.List>

            <Nav.Content value='general'>
                <Show when={!isWeb || isPipe()}>
                    <div class='mb-3'>
                        <label>{t('Connect to')}</label>
                        <select
                            class='form-control'
                            disabled={isWeb}
                            onChange={e => {
                                const value = e.currentTarget.value as TelnetTransport
                                update(o => { o.transport = value })
                            }}
                        >
                            <option value='tcp' selected={!isPipe()}>{t('Host and port')}</option>
                            <option value='pipe' selected={isPipe()}>{t('Named pipe / Unix socket')}</option>
                        </select>
                    </div>
                </Show>

                <Show when={isPipe()} fallback={<>
                    <div class='mb-3'>
                        <label>{t('Host')}</label>
                        <input
                            class='form-control'
                            type='text'
                            value={options().host ?? ''}
                            onInput={e => {
                                const value = e.currentTarget.value
                                update(o => { o.host = value })
                            }}
                        />
                    </div>

                    <div class='mb-3'>
                        <label>{t('Port')}</label>
                        <input
                            class='form-control'
                            type='number'
                            placeholder='22'
                            value={options().port ?? ''}
                            onInput={e => {
                                const value = e.currentTarget.valueAsNumber
                                update(o => { o.port = value })
                            }}
                        />
                    </div>
                </>}>
                    <div class='mb-3'>
                        <label>{t('Pipe or socket path')}</label>
                        <input
                            class='form-control'
                            type='text'
                            placeholder={examplePipePath(hostApp.platform)}
                            value={options().pipePath ?? ''}
                            onInput={e => {
                                const value = e.currentTarget.value
                                update(o => { o.pipePath = value })
                            }}
                        />
                        <small class='form-text text-muted'>{hostApp.platform === Platform.Windows
                            ? t('A named pipe, such as a Hyper-V or VirtualBox COM port')
                            : t('A Unix-domain socket, such as a QEMU serial console')}</small>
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
export const TelnetProfileSettingsComponent = TelnetProfileSettings
