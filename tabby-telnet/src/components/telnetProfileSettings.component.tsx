import { Nav, ProfileSettingsProps, useTranslate } from 'tabby-core'
import { InputProcessingSettings, LoginScriptsSettings, StreamProcessingSettings } from 'tabby-terminal'
import type { TelnetProfile } from '../session'

/**
 * The Telnet / raw socket part of the profile editor
 * @hidden
 */
export function TelnetProfileSettings (props: ProfileSettingsProps<TelnetProfile>) {
    const t = useTranslate()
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
