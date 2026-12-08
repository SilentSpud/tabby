import { For } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Toggle, useTranslate } from '../ui'
import type { TabViewProps } from './tabHost'
import type { WelcomeTabComponent } from './welcomeTab.component'
import './welcomeTab.view.scss'

const COLOR_SCHEME_MODES = [
    { value: 'auto', id: 'colorSchemeModeAuto', label: 'From system' },
    { value: 'dark', id: 'colorSchemeModeDark', label: 'Always dark' },
    { value: 'light', id: 'colorSchemeModeLight', label: 'Always light' },
]

/**
 * View of [[WelcomeTabComponent]]. Reads and writes `config.store` directly:
 * reads are reactive, writes are followed by `config.save()` as before.
 */
export function WelcomeTabView (props: TabViewProps<WelcomeTabComponent>): JSX.Element {
    const t = useTranslate()
    const tab = props.tab
    const store = () => tab.config.store

    return <div class='welcome-page-content container mt-3 mb-3'>
        <div class='mb-3'>
            <div class='tabby-logo' />
            <h1 class='tabby-title'>Tabby<sup>α</sup></h1>
        </div>

        <div class='text-center mb-3'>{t('Thank you for downloading Tabby!')}</div>

        <div class='form-line'>
            <div class='header'><div class='title'>{t('Language')}</div></div>
            <select class='form-control' onChange={e => {
                const index = e.currentTarget.selectedIndex
                store().language = index === 0 ? null : tab.allLanguages[index - 1].code
                tab.config.save()
            }}>
                <option selected={!store().language}>{t('Automatic')}</option>
                <For each={tab.allLanguages}>{lang =>
                    <option value={lang.code} selected={store().language === lang.code}>{lang.name}</option>
                }</For>
            </select>
        </div>

        <div class='form-line'>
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
                            tab.config.save()
                        }}
                    />
                    <label class='btn btn-secondary' for={mode.id}><span>{t(mode.label)}</span></label>
                </>}</For>
            </div>
        </div>

        <div class='form-line'>
            <div class='header'>
                <div class='title'>{t('Enable analytics')}</div>
                <div class='description'>{t('Help track the number of Tabby installs across the world!')}</div>
            </div>
            <Toggle checked={!!store().enableAnalytics} onChange={v => { store().enableAnalytics = v }} />
        </div>

        <div class='form-line'>
            <div class='header'>
                <div class='title'>{t('Enable global hotkey (Ctrl-Space)')}</div>
                <div class='description'>{t('Toggles the Tabby window visibility')}</div>
            </div>
            <Toggle checked={tab.enableGlobalHotkey} onChange={v => { tab.enableGlobalHotkey = v }} />
        </div>

        <div class='text-center mt-5'>
            <button class='btn btn-primary' onClick={() => tab.closeAndDisable()}>{t('Close and never show again')}</button>
        </div>
    </div>
}
