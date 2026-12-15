import { For, Show, createSignal, onCleanup } from 'solid-js'
import type { JSX } from '@solidjs/web'
import {
    ConfigService, DockingService, HostAppService, NativeSelect, Platform, PlatformService, Screen, Slider, Theme,
    WIN_BUILD_FLUENT_BG_SUPPORTED, WIN_BUILD_MICA_SUPPORTED, isWindowsBuild, useService, useServices, useSubscription, useTranslate,
} from 'tabby-core'
import { ConfigToggle, FormLine, RadioButtons, SettingsHeading, createConfigSaver } from './settingsForm'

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

    const save = () => config.save()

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
            <ConfigToggle title={t('Ask before closing the browser tab')}
                description={t('Prevents accidental closing')}
                path='web.preventAccidentalTabClosure' save={() => saveConfiguration()} />
        </Show>
        <Show when={!isPlatform(Platform.Web)}>
            <ConfigToggle title={t('Ask before closing the window')}
                description={t('Shows a confirmation dialog before closing Tabby')}
                path='confirmClose' save={() => saveConfiguration()} />
        </Show>

        <Show when={platform.supportsWindowControls}>
            <ConfigToggle
                title={isPlatform(Platform.macOS) ? t('Vibrancy') : t('Acrylic background')}
                description={t('Gives the window a blurred transparent background')}
                path='appearance.vibrancy'
            />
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
            <ConfigToggle title={t('Hide tray icon')}
                description={t('Hide Tabby from tray or menu bar.')}
                path='hideTray' save={() => saveConfiguration(true)} />
        </Show>

        <Show when={!isPlatform(Platform.Web) && !store().hideTray}>
            <ConfigToggle title={t('Always show tray icon')}
                description={t('Keep Tabby in the tray or menu bar while its windows are open')}
                path='alwaysShowTray' save={() => saveConfiguration()} />
            <ConfigToggle title={t('Minimize to tray')}
                description={t('Minimizing or closing the window hides it in the tray or menu bar instead')}
                path='minimizeToTray' save={() => saveConfiguration()} />
        </Show>

        <Show when={!isPlatform(Platform.Web)}>
            <ConfigToggle title={t('Hide when Tabby loses focus')}
                description={t('Clicking away hides Tabby, for a quake-style terminal; the "Toggle terminal window" hotkey brings it back. Not while a file dialog is open, and only when the hotkey or the tray can bring it back (the hotkey on Linux)')}
                path='hideOnBlur' save={() => saveConfiguration()} />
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
            <ConfigToggle class='tw:ms-12' title={t('Dock always on top')}
                description={t('Keep docked terminal always on top')}
                path='appearance.dockAlwaysOnTop' save={dock} />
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
            <ConfigToggle class='tw:ms-12' title={t('Hide window on focus loss')}
                description={t('Hides the docked terminal when you click away.')}
                path='appearance.dockHideOnBlur' save={() => saveConfiguration()} />
        </Show>

        <SettingsHeading class='tw:mt-6'>{t('Panes')}</SettingsHeading>

        <FormLine title={t('Pane resize step')} description={t('For keyboard shortcuts')}>
            <RangeField min={0.1} max={0.9} step={0.05} label={t('Pane resize step')}
                value={store().terminal.paneResizeStep}
                onChange={v => { store().terminal.paneResizeStep = v }}
                onCommit={() => saveConfiguration()} />
        </FormLine>
        <ConfigToggle title={t('Focus follows mouse')}
            description={t('Moving the mouse over an inactive pane will cause it to activate')}
            path='terminal.focusFollowsMouse' requireRestart />

        <SettingsHeading class='tw:mt-6'>{t('Hacks')}</SettingsHeading>

        <Show when={!isPlatform(Platform.Web)}>
            <ConfigToggle title={t('Disable GPU acceleration')}
                description={t('Tick this if you\'re experiencing aliasing, ghosting or other visual issues')}
                path='hacks.disableGPU' requireRestart />
        </Show>
        <Show when={isPlatform(Platform.Windows) && isFluentVibrancySupported}>
            <ConfigToggle title={t('Enable fluent background option')}
                description={t('Experimental Windows 10 background style known to cause issues')}
                path='hacks.enableFluentBackground' />
            <ConfigToggle title={t('Disable fluent background while dragging')}
                description={t('Fluent background sometimes causes drag lag')}
                path='hacks.disableVibrancyWhileDragging' requireRestart />
        </Show>
    </div>
}
