import { createSignal, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { ConfigService, Nav, PlatformService, Toggle, ToggleGroup, _, useService, useTranslate } from 'tabby-core'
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

        <div class='form-line tw:mb-6'>
            <div class='header'><div class='title'>{t('Switch color scheme')}</div></div>
            <ToggleGroup
                value={store().appearance.colorSchemeMode}
                options={COLOR_SCHEME_MODES.map(mode => ({ value: mode.value, label: <span>{t(mode.label)}</span> }))}
                onChange={value => {
                    store().appearance.colorSchemeMode = value
                    config.save()
                }}
            />
        </div>

        <div class='form-line tw:mb-6'>
            <div class='header'>
                <div class='title'>{t('Generate 256-color palette')}</div>
                <div class='description'>{t('Generate extended 256-color palette from your base 16 colors')}</div>
            </div>
            <Toggle checked={!!store().terminal.paletteGenerate} onChange={v => { store().terminal.paletteGenerate = v; config.save() }} />
        </div>

        <div class='form-line tw:mb-6'>
            <div class='header'>
                <div class='title'>{t('Harmonious palette')}</div>
                <div class='description'>{t('Whether to invert generated light theme colors. This helps give the 256-color palette more semantic meaning.')}</div>
            </div>
            <Toggle checked={!!store().terminal.paletteHarmonious} onChange={v => { store().terminal.paletteHarmonious = v; config.save() }} />
        </div>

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
