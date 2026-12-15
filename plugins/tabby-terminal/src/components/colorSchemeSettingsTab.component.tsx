import { createSignal, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { ConfigService, Nav, PlatformService, _, useService, useTranslate } from 'tabby-core'
import { ConfigToggle, FormLine, RadioButtons } from 'tabby-settings'
import { ColorSchemeSettingsForMode } from './colorSchemeSettingsForMode.component'

const COLOR_SCHEME_MODES = [
    { value: 'auto', label: _('From system') },
    { value: 'dark', label: _('Always dark') },
    { value: 'light', label: _('Always light') },
]

/** Settings > Color scheme (was `ColorSchemeSettingsTabComponent`) */
export function ColorSchemeSettingsTab (): JSX.Element {
    const t = useTranslate()
    const config = useService(ConfigService)
    const platform = useService(PlatformService)
    const store = () => config.store

    const initialMode = untrack(() => store().appearance.colorSchemeMode)
    const [tab, setTab] = createSignal<string>(initialMode === 'dark' || initialMode === 'light' ? initialMode : platform.getTheme())

    return <div class='color-scheme-settings-tab'>
        <h3 class='tw:mb-4'>{t('Color schemes')}</h3>

        <FormLine class='tw:mb-6' title={t('Switch color scheme')}>
            <RadioButtons
                value={store().appearance.colorSchemeMode}
                options={COLOR_SCHEME_MODES.map(mode => ({ value: mode.value, label: <span>{t(mode.label)}</span> }))}
                onChange={value => {
                    store().appearance.colorSchemeMode = value
                    config.save()
                }}
            />
        </FormLine>

        <ConfigToggle class='tw:mb-6' title={t('Generate 256-color palette')}
            description={t('Generate extended 256-color palette from your base 16 colors')}
            path='terminal.paletteGenerate' />

        <ConfigToggle class='tw:mb-6' title={t('Harmonious palette')}
            description={t('Whether to invert generated light theme colors. This helps give the 256-color palette more semantic meaning.')}
            path='terminal.paletteHarmonious' />

        <Nav value={tab()} onChange={setTab}>
            <Nav.List>
                <Nav.Link value='dark'>{t('Dark mode')}</Nav.Link>
                <Nav.Link value='light'>{t('Light mode')}</Nav.Link>
            </Nav.List>
            <div>
                <Nav.Content value='dark'><ColorSchemeSettingsForMode configKey='colorScheme' /></Nav.Content>
                <Nav.Content value='light'><ColorSchemeSettingsForMode configKey='lightColorScheme' /></Nav.Content>
            </div>
        </Nav>
    </div>
}
