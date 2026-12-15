import { For, Show, createSignal, onCleanup } from 'solid-js'
import type { JSX } from '@solidjs/web'
import {
    ConfigService, DockingService, HostAppService, NativeSelect, Platform, PlatformService, Screen, Slider, Theme, Toggle,
    WIN_BUILD_FLUENT_BG_SUPPORTED, WIN_BUILD_MICA_SUPPORTED, isWindowsBuild, useService, useServices, useSubscription, useTranslate,
} from 'tabby-core'
import { FormLine, RadioButtons, SettingsHeading, createConfigSaver } from './settingsForm'

interface RangeFieldProps {
    value: number
    min: number
    max: number
    step: number
    label: string
    onChange?: (value: number) => void
    onCommit?: (value: number) => void
}

/** A settings row's slider with its value as a percentage beside it */
function RangeField (props: RangeFieldProps): JSX.Element {
    return <div class='tw:flex tw:w-1/3 tw:min-w-32 tw:flex-none tw:items-center tw:gap-3'>
        <Slider
            value={props.value}
            min={props.min}
            max={props.max}
            step={props.step}
            aria-label={props.label}
            onChange={props.onChange}
            onCommit={props.onCommit}
        />
        <span class='tw:w-10 tw:shrink-0 tw:text-end tw:text-xs tw:tabular-nums tw:text-muted-foreground'>{Math.round(props.value * 100)}%</span>
    </div>
}

/** "Window" settings page (was `WindowSettingsTabComponent`) */
export function WindowSettingsTab (): JSX.Element {
    const t = useTranslate()
    const config = useService(ConfigService)
    const hostApp = useService(HostAppService)
    const platform = useService(PlatformService)
    const docking = useService(DockingService, { optional: true })
    const themes = config.enabledServices(useServices(Theme))
    const saver = createConfigSaver(config)
    onCleanup(saver.flush)
    const saveConfiguration = (requireRestart?: boolean) => saver.save(requireRestart)

    const [screens, setScreens] = createSignal<Screen[]>(docking?.getScreens() ?? [])
    if (docking) {
        useSubscription(docking.screensChanged$, () => setScreens(docking.getScreens()))
    }
    const isFluentVibrancySupported = isWindowsBuild(WIN_BUILD_FLUENT_BG_SUPPORTED)
    const isMicaSupported = isWindowsBuild(WIN_BUILD_MICA_SUPPORTED)
    const fluentOption = () => isFluentVibrancySupported && store().hacks.enableFluentBackground
    const backgroundTypes = () => [
        { value: 'blur', label: t('Blur') },
        ...fluentOption() ? [{ value: 'fluent', label: 'Fluent' }] : [],
        ...isMicaSupported ? [{ value: 'mica', label: 'Mica' }] : [],
    ]

    const store = () => config.store
    const appearance = () => config.store.appearance
    const isPlatform = (p: Platform) => hostApp.platform === p
    const dock = () => {
        saveConfiguration()
        docking?.dock()
    }
    const dockEnabled = () => !!docking && appearance().dock !== 'off'

    // title and description are already translated (`t('…')` at the call site keeps i18n extraction working)
    const toggleLine = (title: string, description: string|undefined, get: () => boolean, set: (v: boolean) => void, after: () => void, cls?: string) =>
        <FormLine class={cls} title={title} description={description}>
            <Toggle checked={!!get()} onChange={v => { set(v); after() }} />
        </FormLine>

    const save = () => config.save()
    const saveAndRestart = () => {
        config.save()
        config.requestRestart()
    }

    return <div class='content-box'>
        <SettingsHeading class='tw:mb-4'>{t('Window')}</SettingsHeading>

        <Show when={themes.length > 1}>
            <FormLine title={t('Theme')}>
                <NativeSelect onChange={e => {
                    appearance().theme = themes[e.currentTarget.selectedIndex].name
                    saveConfiguration()
                }}>
                    <For each={themes}>{theme =>
                        <option selected={appearance().theme === theme.name}>{t(theme.name)}</option>
                    }</For>
                </NativeSelect>
            </FormLine>
        </Show>

        <FormLine title={t('Spaciness')} description={t('Controls the amount of space between elements')}>
            <RangeField min={0.6} max={1.4} step={0.1} label={t('Spaciness')}
                value={appearance().spaciness}
                onChange={v => { appearance().spaciness = v }}
                onCommit={() => saveConfiguration()} />
        </FormLine>

        <Show when={isPlatform(Platform.Web) && store().web}>
            {toggleLine(t('Ask before closing the browser tab'), t('Prevents accidental closing'),
                () => store().web.preventAccidentalTabClosure, v => { store().web.preventAccidentalTabClosure = v }, () => saveConfiguration())}
        </Show>
        <Show when={!isPlatform(Platform.Web)}>
            {toggleLine(t('Ask before closing the window'), t('Shows a confirmation dialog before closing Tabby'),
                () => store().confirmClose, v => { store().confirmClose = v }, () => saveConfiguration())}
        </Show>

        <Show when={platform.supportsWindowControls}>
            <FormLine
                title={isPlatform(Platform.macOS) ? t('Vibrancy') : t('Acrylic background')}
                description={t('Gives the window a blurred transparent background')}
            >
                <Toggle checked={!!appearance().vibrancy} onChange={v => { appearance().vibrancy = v; save() }} />
            </FormLine>
        </Show>

        <Show when={appearance().vibrancy && (fluentOption() || isMicaSupported)}>
            <FormLine title={t('Background type')}>
                <RadioButtons
                    value={appearance().vibrancyType}
                    options={backgroundTypes()}
                    onChange={v => { appearance().vibrancyType = v; save() }}
                />
            </FormLine>
        </Show>

        <Show when={platform.supportsWindowControls}>
            <FormLine title={t('Opacity')}>
                <RangeField min={0.4} max={1} step={0.01} label={t('Opacity')}
                    value={appearance().opacity}
                    onChange={v => { appearance().opacity = v; saveConfiguration() }}
                    onCommit={() => {
                        if (isPlatform(Platform.Linux)) {
                            config.requestRestart()
                        }
                    }} />
            </FormLine>
            <FormLine title={t('Window frame')} description={t('Whether a custom window or an OS native window should be used')}>
                <RadioButtons
                    value={appearance().frame}
                    options={[
                        { value: 'native', label: t('Native') },
                        { value: 'thin', label: t('Thin') },
                        { value: 'full', label: t('Full') },
                    ]}
                    onChange={v => { appearance().frame = v; saveConfiguration(true) }}
                />
            </FormLine>
        </Show>

        <Show when={!isPlatform(Platform.Web) && !isPlatform(Platform.Linux)}>
            {toggleLine(t('Hide tray icon'), t('Hide Tabby from tray or menu bar.'),
                () => store().hideTray, v => { store().hideTray = v }, () => saveConfiguration(true))}
        </Show>

        <Show when={!isPlatform(Platform.Web) && !store().hideTray}>
            {toggleLine(t('Always show tray icon'), t('Keep Tabby in the tray or menu bar while its windows are open'),
                () => store().alwaysShowTray, v => { store().alwaysShowTray = v }, () => saveConfiguration())}
            {toggleLine(t('Minimize to tray'), t('Minimizing or closing the window hides it in the tray or menu bar instead'),
                () => store().minimizeToTray, v => { store().minimizeToTray = v }, () => saveConfiguration())}
        </Show>

        <SettingsHeading class='tw:mt-6'>{t('Docking')}</SettingsHeading>

        <Show when={docking}>
            <FormLine title={t('Dock the terminal')} description={t('Snaps the window to a side of the screen')}>
                <RadioButtons
                    value={appearance().dock}
                    options={[
                        { value: 'off', label: t('Off') },
                        { value: 'top', label: t('Top') },
                        { value: 'left', label: t('Left') },
                        { value: 'right', label: t('Right') },
                        { value: 'bottom', label: t('Bottom') },
                    ]}
                    onChange={v => { appearance().dock = v; dock() }}
                />
            </FormLine>
        </Show>

        <Show when={dockEnabled()}>
            <FormLine class='tw:ms-12' title={t('Display on')} description={t('Snaps the window to a side of the screen')}>
                <RadioButtons
                    value={appearance().dockScreen}
                    options={[
                        { value: 'current', label: t('Current') },
                        ...screens().map(screen => ({ value: screen.id as any, label: screen.name ?? String(screen.id) })),
                    ]}
                    onChange={v => { appearance().dockScreen = v; dock() }}
                />
            </FormLine>
            {toggleLine(t('Dock always on top'), t('Keep docked terminal always on top'),
                () => appearance().dockAlwaysOnTop, v => { appearance().dockAlwaysOnTop = v }, dock, 'tw:ms-12')}
            <FormLine class='tw:ms-12' title={t('Docked terminal size')} description={t('Window dimension away from the edge')}>
                <RangeField min={0.05} max={1} step={0.01} label={t('Docked terminal size')}
                    value={appearance().dockFill}
                    onChange={v => { appearance().dockFill = v }}
                    onCommit={dock} />
            </FormLine>
            <FormLine class='tw:ms-12' title={t('Docked terminal space')} description={t('Window dimension along the edge')}>
                <RangeField min={0.2} max={1} step={0.01} label={t('Docked terminal space')}
                    value={appearance().dockSpace}
                    onChange={v => { appearance().dockSpace = v }}
                    onCommit={dock} />
            </FormLine>
            {toggleLine(t('Hide window on focus loss'), t('Hides the docked terminal when you click away.'),
                () => appearance().dockHideOnBlur, v => { appearance().dockHideOnBlur = v }, () => saveConfiguration(), 'tw:ms-12')}
        </Show>

        <SettingsHeading class='tw:mt-6'>{t('Tabs')}</SettingsHeading>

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

        <SettingsHeading class='tw:mt-6'>{t('Panes')}</SettingsHeading>

        <FormLine title={t('Pane resize step')} description={t('For keyboard shortcuts')}>
            <RangeField min={0.1} max={0.9} step={0.05} label={t('Pane resize step')}
                value={store().terminal.paneResizeStep}
                onChange={v => { store().terminal.paneResizeStep = v }}
                onCommit={() => saveConfiguration()} />
        </FormLine>
        {toggleLine(t('Focus follows mouse'), t('Moving the mouse over an inactive pane will cause it to activate'),
            () => store().terminal.focusFollowsMouse, v => { store().terminal.focusFollowsMouse = v }, saveAndRestart)}

        <SettingsHeading class='tw:mt-6'>{t('Hacks')}</SettingsHeading>

        <Show when={!isPlatform(Platform.Web)}>
            {toggleLine(t('Disable GPU acceleration'), t('Tick this if you\'re experiencing aliasing, ghosting or other visual issues'),
                () => store().hacks.disableGPU, v => { store().hacks.disableGPU = v }, saveAndRestart)}
        </Show>
        <Show when={isPlatform(Platform.macOS)}>
            {toggleLine(t('Disable Touch Bar'), t('Stops showing tabs on the Touch Bar. Turn this on if your Mac has no Touch Bar'),
                () => store().hacks.disableTouchBar, v => { store().hacks.disableTouchBar = v }, saveAndRestart)}
        </Show>
        <Show when={isPlatform(Platform.Windows) && isFluentVibrancySupported}>
            {toggleLine(t('Enable fluent background option'), t('Experimental Windows 10 background style known to cause issues'),
                () => store().hacks.enableFluentBackground, v => { store().hacks.enableFluentBackground = v }, save)}
            {toggleLine(t('Disable fluent background while dragging'), t('Fluent background sometimes causes drag lag'),
                () => store().hacks.disableVibrancyWhileDragging, v => { store().hacks.disableVibrancyWhileDragging = v }, saveAndRestart)}
        </Show>
    </div>
}
