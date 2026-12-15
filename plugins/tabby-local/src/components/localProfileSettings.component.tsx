import { Show, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Label, Nav, PathInput, Toggle, useService, useTranslate, type ProfileSettingsProps } from 'tabby-core'
import { ColorSchemeSelector } from 'tabby-terminal'
import { LocalProfile, UACService } from '../api'
import { CommandLineEditor } from './commandLineEditor.component'
import { EnvironmentEditor } from './environmentEditor.component'

/** Profile editor part for local shells (was `LocalProfileSettingsComponent`) */
export function LocalProfileSettings (props: ProfileSettingsProps<LocalProfile>): JSX.Element {
    const t = useTranslate()
    const uac = useService(UACService, { optional: true })
    const [tab, setTab] = createSignal('general')
    const options = () => props.profile.options
    const updateOptions = (fn: (draft: LocalProfile['options']) => void) => props.update(p => fn(p.options))

    return <div class='local-profile-settings'>
        <Nav value={tab()} onChange={setTab}>
            <Nav.List>
                <Nav.Link value='general'>{t('General')}</Nav.Link>
                <Nav.Link value='colors'>{t('Colors')}</Nav.Link>
            </Nav.List>
            <Nav.Content value='general'>
                <CommandLineEditor options={options()} update={updateOptions} />

                <Show when={uac?.isAvailable}>
                    <div class='form-line'>
                        <div class='header'><div class='title'>{t('Run as administrator')}</div></div>
                        <Toggle checked={!!options().runAsAdministrator} onChange={v => updateOptions(o => { o.runAsAdministrator = v })} />
                    </div>
                </Show>

                <div class='tw:mb-4'>
                    <Label class='tw:block tw:mb-1.5'>{t('Working directory')}</Label>
                    <PathInput
                        mode='directory'
                        placeholder='Home directory'
                        aria-label={t('Working directory')}
                        value={options().cwd}
                        onInput={value => updateOptions(o => { o.cwd = value || null })}
                    />
                </div>

                <div class='tw:mb-4'>
                    <Label class='tw:block tw:mb-1.5'>{t('Environment')}</Label>
                    <EnvironmentEditor value={options().env} onChange={env => updateOptions(o => { o.env = env })} />
                </div>
            </Nav.Content>
            <Nav.Content value='colors'>
                <ColorSchemeSelector
                    value={props.profile.terminalColorScheme}
                    onChange={scheme => props.update(p => { p.terminalColorScheme = (scheme ?? null) as any })}
                />
            </Nav.Content>
        </Nav>
    </div>
}
