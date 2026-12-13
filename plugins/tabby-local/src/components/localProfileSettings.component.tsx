import { Show, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Nav, PlatformService, Toggle, useService, useTranslate, type ProfileSettingsProps } from 'tabby-core'
import { ColorSchemeSelector } from 'tabby-terminal'
import { LocalProfile, UACService } from '../api'
import { CommandLineEditor } from './commandLineEditor.component'
import { EnvironmentEditor } from './environmentEditor.component'

/** Profile editor part for local shells (was `LocalProfileSettingsComponent`) */
export function LocalProfileSettings (props: ProfileSettingsProps<LocalProfile>): JSX.Element {
    const t = useTranslate()
    const platform = useService(PlatformService)
    const uac = useService(UACService, { optional: true })
    const [tab, setTab] = createSignal('general')
    const options = () => props.profile.options
    const updateOptions = (fn: (draft: LocalProfile['options']) => void) => props.update(p => fn(p.options))

    const pickWorkingDirectory = async () => {
        const cwd = await platform.pickDirectory()
        if (cwd) {
            updateOptions(o => { o.cwd = cwd })
        }
    }

    return <div class='local-profile-settings'>
        <Nav value={tab()} onChange={setTab}>
            <Nav.List class='nav-tabs'>
                <Nav.Link value='general'>{t('General')}</Nav.Link>
                <Nav.Link value='colors'>{t('Colors')}</Nav.Link>
            </Nav.List>
            <div class='tab-content'>
                <Nav.Content value='general'>
                    <CommandLineEditor options={options()} update={updateOptions} />

                    <Show when={uac?.isAvailable}>
                        <div class='form-line'>
                            <div class='header'><div class='title'>{t('Run as administrator')}</div></div>
                            <Toggle checked={!!options().runAsAdministrator} onChange={v => updateOptions(o => { o.runAsAdministrator = v })} />
                        </div>
                    </Show>

                    <div class='mb-3'>
                        <label>{t('Working directory')}</label>
                        <div class='input-group'>
                            <input
                                class='form-control'
                                type='text'
                                placeholder='Home directory'
                                value={options().cwd ?? ''}
                                onInput={e => {
                                    const value = e.currentTarget.value
                                    updateOptions(o => { o.cwd = value || null })
                                }}
                            />
                            <button class='btn btn-secondary' onClick={pickWorkingDirectory}>
                                <i class='nf nf-fa-folder_open' />
                            </button>
                        </div>
                    </div>

                    <div class='mb-3'>
                        <label>{t('Environment')}</label>
                        <EnvironmentEditor value={options().env} onChange={env => updateOptions(o => { o.env = env })} />
                    </div>
                </Nav.Content>
                <Nav.Content value='colors'>
                    <ColorSchemeSelector
                        value={props.profile.terminalColorScheme}
                        onChange={scheme => props.update(p => { p.terminalColorScheme = (scheme ?? null) as any })}
                    />
                </Nav.Content>
            </div>
        </Nav>
    </div>
}
