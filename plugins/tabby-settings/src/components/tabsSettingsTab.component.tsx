import { Show, onCleanup } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { ConfigService, useService, useTranslate } from 'tabby-core'
import { ConfigToggle, FormLine, RadioButtons, SettingsHeading, createConfigSaver } from './settingsForm'

/** "Tabs" settings page: the tab bar and closing tabs, split out of "Window" */
export function TabsSettingsTab (): JSX.Element {
    const t = useTranslate()
    const config = useService(ConfigService)
    const saver = createConfigSaver(config)
    onCleanup(saver.flush)
    const saveConfiguration = () => saver.save()
    const store = () => config.store
    const appearance = () => config.store.appearance

    return <div class='content-box'>
        <SettingsHeading class='tw:mb-4'>{t('Tabs')}</SettingsHeading>

        <FormLine title={t('Tabs location')}>
            <RadioButtons
                value={appearance().tabsLocation}
                options={[
                    { value: 'top', label: t('Top') },
                    { value: 'bottom', label: t('Bottom') },
                    { value: 'left', label: t('Left') },
                    { value: 'right', label: t('Right') },
                ]}
                onChange={v => { appearance().tabsLocation = v; saveConfiguration() }}
            />
        </FormLine>
        <FormLine title={t('Tabs width')}>
            <RadioButtons
                value={appearance().flexTabs}
                options={[
                    { value: true, label: t('id.tab-width.dynamic') },
                    { value: false, label: t('Fixed') },
                ]}
                onChange={v => { appearance().flexTabs = v; saveConfiguration() }}
            />
        </FormLine>
        <ConfigToggle title={t('Show tabs in fullscreen mode')} path='appearance.tabsInFullscreen' />
        <ConfigToggle title={t('Show tab numbers')} path='terminal.hideTabIndex' invert />
        <ConfigToggle title={t('Show profile icon on tab')} path='terminal.showTabProfileIcon' />
        <ConfigToggle title={t('Hide tab options button')} path='terminal.hideTabOptionsButton' />
        <ConfigToggle title={t('Hide tab close button')} path='terminal.hideCloseButton' />
        <Show when={!store().terminal.hideCloseButton}>
            <ConfigToggle title={t('Hide close button on inactive tabs')}
                description={t('The close button only appears once a tab is selected, so clicking a tab to select it can\'t close it by accident. Middle-clicking an inactive tab still closes it.')}
                path='terminal.hideCloseButtonOnInactiveTabs' />
            <Show when={store().terminal.hideCloseButtonOnInactiveTabs}>
                <ConfigToggle class='tw:ms-12' title={t('Double-click to close inactive tabs')}
                    description={t('Double-clicking the spot where the close button is hidden closes the tab, instead of opening the rename dialog. Double-clicking the rest of the tab still renames it. If "Ask before closing a tab" is on, it asks first.')}
                    path='terminal.doubleClickClosesInactiveTabs' />
            </Show>
        </Show>
        <ConfigToggle title={t('Ask before closing a tab')}
            description={t('Asks when you use the close button, middle click, the hotkey or a menu. Closing several tabs from the menu asks once. Tabs that already warn about a running process or an open connection show only that warning. Closing the window, or one pane of a split tab, doesn\'t ask.')}
            path='appearance.confirmTabClose' />
        <ConfigToggle title={t('Close the window after closing the last tab')} path='appearance.lastTabClosesWindow' />
    </div>
}
