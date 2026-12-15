import { Show, onCleanup } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { ConfigService, Toggle, useService, useTranslate } from 'tabby-core'
import { FormLine, RadioButtons, SettingsHeading, createConfigSaver } from './settingsForm'

/** "Tabs" settings page: the tab bar and closing tabs, split out of "Window" */
export function TabsSettingsTab (): JSX.Element {
    const t = useTranslate()
    const config = useService(ConfigService)
    const saver = createConfigSaver(config)
    onCleanup(saver.flush)
    const saveConfiguration = () => saver.save()
    const save = () => config.save()
    const store = () => config.store
    const appearance = () => config.store.appearance

    // title and description are already translated (`t('…')` at the call site keeps i18n extraction working)
    const toggleLine = (title: string, description: string|undefined, get: () => boolean, set: (v: boolean) => void, after: () => void, cls?: string) =>
        <FormLine class={cls} title={title} description={description}>
            <Toggle checked={!!get()} onChange={v => { set(v); after() }} />
        </FormLine>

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
        {toggleLine(t('Show tabs in fullscreen mode'), undefined,
            () => appearance().tabsInFullscreen, v => { appearance().tabsInFullscreen = v }, save)}
        {toggleLine(t('Show tab numbers'), undefined,
            () => !store().terminal.hideTabIndex, v => { store().terminal.hideTabIndex = !v }, save)}
        {toggleLine(t('Show profile icon on tab'), undefined,
            () => store().terminal.showTabProfileIcon, v => { store().terminal.showTabProfileIcon = v }, save)}
        {toggleLine(t('Hide tab options button'), undefined,
            () => store().terminal.hideTabOptionsButton, v => { store().terminal.hideTabOptionsButton = v }, save)}
        {toggleLine(t('Hide tab close button'), undefined,
            () => store().terminal.hideCloseButton, v => { store().terminal.hideCloseButton = v }, save)}
        <Show when={!store().terminal.hideCloseButton}>
            {toggleLine(t('Hide close button on inactive tabs'),
                t('The close button only appears once a tab is selected, so clicking a tab to select it can\'t close it by accident. Middle-clicking an inactive tab still closes it.'),
                () => store().terminal.hideCloseButtonOnInactiveTabs, v => { store().terminal.hideCloseButtonOnInactiveTabs = v }, save)}
            <Show when={store().terminal.hideCloseButtonOnInactiveTabs}>
                {toggleLine(t('Double-click to close inactive tabs'),
                    t('Double-clicking the spot where the close button is hidden closes the tab, instead of opening the rename dialog. Double-clicking the rest of the tab still renames it. If "Ask before closing a tab" is on, it asks first.'),
                    () => store().terminal.doubleClickClosesInactiveTabs, v => { store().terminal.doubleClickClosesInactiveTabs = v }, save, 'tw:ms-12')}
            </Show>
        </Show>
        {toggleLine(t('Ask before closing a tab'),
            t('Asks when you use the close button, middle click, the hotkey or a menu. Closing several tabs from the menu asks once. Tabs that already warn about a running process or an open connection show only that warning. Closing the window, or one pane of a split tab, doesn\'t ask.'),
            () => appearance().confirmTabClose, v => { appearance().confirmTabClose = v }, save)}
        {toggleLine(t('Close the window after closing the last tab'), undefined,
            () => appearance().lastTabClosesWindow, v => { appearance().lastTabClosesWindow = v }, save)}
    </div>
}
