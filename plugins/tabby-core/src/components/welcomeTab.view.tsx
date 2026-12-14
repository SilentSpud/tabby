import { For } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Button, NativeSelect, Toggle, ToggleGroup, useTranslate } from '../ui'
import type { TabViewProps } from './tabHost'
import type { WelcomeTabComponent } from './welcomeTab.component'
import './welcomeTab.view.scss'

const COLOR_SCHEME_MODES = [
    { value: 'auto', label: 'From system' },
    { value: 'dark', label: 'Always dark' },
    { value: 'light', label: 'Always light' },
]

/**
 * View of [[WelcomeTabComponent]]. Reads and writes `config.store` directly:
 * reads are reactive, writes are followed by `config.save()` as before.
 */
export function WelcomeTabView (props: TabViewProps<WelcomeTabComponent>): JSX.Element {
    const t = useTranslate()
    const tab = props.tab
    const store = () => tab.config.store

    return <div class='welcome-page-content tw:container tw:mx-auto tw:px-3 tw:my-4'>
        <div class='tw:mb-4'>
            <div class='tabby-logo' />
            <h1 class='tabby-title'>Tabby<sup>α</sup></h1>
        </div>

        <div class='tw:text-center tw:mb-4'>{t('Thank you for downloading Tabby!')}</div>

        <div class='form-line'>
            <div class='header'><div class='title'>{t('Language')}</div></div>
            <NativeSelect onChange={e => {
                const index = e.currentTarget.selectedIndex
                store().language = index === 0 ? null : tab.allLanguages[index - 1].code
                tab.config.save()
            }}>
                <option selected={!store().language}>{t('Automatic')}</option>
                <For each={tab.allLanguages}>{lang =>
                    <option value={lang.code} selected={store().language === lang.code}>{lang.name}</option>
                }</For>
            </NativeSelect>
        </div>

        <div class='form-line'>
            <div class='header'><div class='title'>{t('Switch color scheme')}</div></div>
            <ToggleGroup
                value={store().appearance.colorSchemeMode}
                options={COLOR_SCHEME_MODES.map(mode => ({ value: mode.value, label: t(mode.label) }))}
                onChange={value => {
                    store().appearance.colorSchemeMode = value
                    tab.config.save()
                }}
            />
        </div>

        <div class='form-line'>
            <div class='header'>
                <div class='title'>{t('Enable global hotkey (Ctrl-Space)')}</div>
                <div class='description'>{t('Toggles the Tabby window visibility')}</div>
            </div>
            <Toggle checked={tab.enableGlobalHotkey} onChange={v => { tab.enableGlobalHotkey = v }} />
        </div>

        <div class='tw:text-center tw:mt-12'>
            <Button onClick={() => tab.closeAndDisable()}>{t('Close and never show again')}</Button>
        </div>
    </div>
}
