import { For, createSignal, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { ConfigService, Nav, PlatformService, Toggle, _, useService, useTranslate } from 'tabby-core'
import { ColorSchemeSettingsForMode } from './colorSchemeSettingsForMode.component'

const COLOR_SCHEME_MODES = [
    { value: 'auto', id: 'colorSchemeModeAuto', label: _('From system') },
    { value: 'dark', id: 'colorSchemeModeDark', label: _('Always dark') },
    { value: 'light', id: 'colorSchemeModeLight', label: _('Always light') },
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
        <h3 class='mb-3'>{t('Color schemes')}</h3>

        <div class='form-line mb-4'>
            <div class='header'><div class='title'>{t('Switch color scheme')}</div></div>
            <div class='btn-group' role='group'>
                <For each={COLOR_SCHEME_MODES}>{mode => <>
                    <input
                        class='btn-check'
                        type='radio'
                        name='colorSchemeMode'
                        id={mode.id}
                        checked={store().appearance.colorSchemeMode === mode.value}
                        onChange={() => {
                            store().appearance.colorSchemeMode = mode.value
                            config.save()
                        }}
                    />
                    <label class='btn btn-secondary' for={mode.id}><span>{t(mode.label)}</span></label>
                </>}</For>
            </div>
        </div>

        <div class='form-line mb-4'>
            <div class='header'>
                <div class='title'>{t('Generate 256-color palette')}</div>
                <div class='description'>{t('Generate extended 256-color palette from your base 16 colors')}</div>
            </div>
            <Toggle checked={!!store().terminal.paletteGenerate} onChange={v => { store().terminal.paletteGenerate = v; config.save() }} />
        </div>

        <div class='form-line mb-4'>
            <div class='header'>
                <div class='title'>{t('Harmonious palette')}</div>
                <div class='description'>{t('Whether to invert generated light theme colors. This helps give the 256-color palette more semantic meaning.')}</div>
            </div>
            <Toggle checked={!!store().terminal.paletteHarmonious} onChange={v => { store().terminal.paletteHarmonious = v; config.save() }} />
        </div>

        <Nav value={tab()} onChange={setTab}>
            <Nav.List class='nav-tabs'>
                <Nav.Link value='dark'>{t('Dark mode')}</Nav.Link>
                <Nav.Link value='light'>{t('Light mode')}</Nav.Link>
            </Nav.List>
            <div class='tab-content'>
                <Nav.Content value='dark'><ColorSchemeSettingsForMode configKey='colorScheme' /></Nav.Content>
                <Nav.Content value='light'><ColorSchemeSettingsForMode configKey='lightColorScheme' /></Nav.Content>
            </div>
        </Nav>
    </div>
}
