import { BehaviorSubject, debounceTime, distinctUntilChanged, finalize, first, share, switchMap } from 'rxjs'
import semverGt from 'semver/functions/gt'
import semverValid from 'semver/functions/valid'
import { For, Show, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Accordion, ConfigService, Nav, PlatformService, useService, useSubscription, useTranslate, _, type PluginInfo } from 'tabby-core'
import { PluginManagerService } from '../services/pluginManager.service'
import './pluginsSettingsTab.component.scss'

export enum BusyState { Installing = 'Installing', Uninstalling = 'Uninstalling' }

/** Packages that cannot be disabled */
const FORCE_ENABLE = ['tabby-core', 'tabby-settings', 'tabby-tauri', 'tabby-plugin-manager']

_('Search plugins')

function PluginDetails (props: { plugin: PluginInfo, onShowInfo: () => void }): JSX.Element {
    const t = useTranslate()
    return <div>
        <div class='d-flex align-items-center gap-3'>
            <strong>{t('Version')}</strong>
            <span>{props.plugin.version}</span>
        </div>
        <div class='d-flex align-items-center gap-3'>
            <strong>{t('Author')}</strong>
            <Show when={(props.plugin as any).isOfficial} fallback={
                <a class='btn btn-link px-0 w-auto' onClick={() => props.onShowInfo()}>
                    <span>{props.plugin.author}</span>
                    <i class='nf nf-fw nf-fa-up_right_from_square ms-2' />
                </a>
            }>
                <div class='badge text-bg-success'>
                    <i class='nf nf-fa-check' />
                    <span class='ms-1'>{t('Official')}</span>
                </div>
            </Show>
        </div>
    </div>
}

/** "Plugins" settings page (was `PluginsSettingsTabComponent`) */
export function PluginsSettingsTab (): JSX.Element {
    const t = useTranslate()
    const config = useService(ConfigService)
    const platform = useService(PlatformService)
    const pluginManager = useService(PluginManagerService)

    const [available, setAvailable] = createSignal<PluginInfo[]|null>(null)
    const [availableReady, setAvailableReady] = createSignal(false)
    const [availableFilter, setAvailableFilter] = createSignal('')
    const [installedFilter, setInstalledFilter] = createSignal('')
    const [knownUpgrades, setKnownUpgrades] = createSignal<Record<string, PluginInfo|null>>({})
    const [busy, setBusy] = createSignal<Record<string, BusyState|undefined>>({})
    const [erroredPlugin, setErroredPlugin] = createSignal<string|null>(null)
    const [errorMessage, setErrorMessage] = createSignal<string|null>(null)

    const availableQuery$ = new BehaviorSubject<string>('')
    const available$ = availableQuery$.pipe(
        debounceTime(200),
        distinctUntilChanged(),
        switchMap(query => {
            setAvailableReady(false)
            return pluginManager.listAvailable(query).pipe(finalize(() => setAvailableReady(true)))
        }),
        share(),
    )
    useSubscription(available$, setAvailable)
    useSubscription(available$.pipe(first()), plugins => {
        const upgrades: Record<string, PluginInfo|null> = {}
        for (const plugin of pluginManager.installedPlugins) {
            // Built-in plugins have no version here; semver throws on ''
            upgrades[plugin.name] = plugin.isBuiltin || !semverValid(plugin.version)
                ? null
                : plugins.find(x => x.name === plugin.name && semverValid(x.version) && semverGt(x.version, plugin.version)) ?? null
        }
        setKnownUpgrades(upgrades)
    })

    const installedPlugins = () => pluginManager.installedPlugins.filter(x => x.name.includes(installedFilter()))
    const isAlreadyInstalled = (plugin: PluginInfo) => pluginManager.installedPlugins.some(x => x.name === plugin.name)
    const isPluginEnabled = (plugin: PluginInfo) => !config.store.pluginBlacklist.includes(plugin.name)
    const canDisablePlugin = (plugin: PluginInfo) => !FORCE_ENABLE.includes(plugin.packageName)
    const setBusyState = (name: string, state?: BusyState) => setBusy({ ...busy(), [name]: state })

    const run = async (plugin: PluginInfo, state: BusyState, action: () => Promise<void>) => {
        setBusyState(plugin.name, state)
        try {
            await action()
            setBusyState(plugin.name)
            config.requestRestart()
        } catch (err) {
            console.error(`Error ${state.toLowerCase()} plugin`, plugin.name, err)
            setErroredPlugin(plugin.name)
            setErrorMessage(String(err?.message ?? err))
            setBusyState(plugin.name)
            throw err
        }
    }

    const installPlugin = (plugin: PluginInfo) => run(plugin, BusyState.Installing, () => pluginManager.installPlugin(plugin))
    const uninstallPlugin = (plugin: PluginInfo) => run(plugin, BusyState.Uninstalling, () => pluginManager.uninstallPlugin(plugin))
    const upgradePlugin = async (plugin: PluginInfo) => {
        await installPlugin(knownUpgrades()[plugin.name]!)
        setKnownUpgrades({ ...knownUpgrades(), [plugin.name]: null })
    }

    const setPluginEnabled = (plugin: PluginInfo, enabled: boolean) => {
        config.store.pluginBlacklist = enabled
            ? config.store.pluginBlacklist.filter(x => x !== plugin.name)
            : [...config.store.pluginBlacklist, plugin.name]
        config.save()
        config.requestRestart()
    }

    const showPluginInfo = (plugin: PluginInfo) => platform.openExternal('https://www.npmjs.com/package/' + plugin.packageName)
    const ignore = (p: Promise<unknown>) => { p.catch(() => null) }

    return <div class='content-box plugins-settings-tab'>
        <div class='d-flex mb-3'>
            <h3>{t('Plugins')}</h3>
            <button class='btn btn-secondary btn-sm ms-auto' onClick={() => platform.openPath(pluginManager.userPluginsPath)}>
                <i class='nf nf-fa-folder' />
                <span>{t('Plugins folder')}</span>
            </button>
        </div>

        <Show when={errorMessage()}>
            <div class='alert alert-danger'>
                <strong>{t('Error in {plugin}:', { plugin: erroredPlugin() })}</strong>
                <pre>{errorMessage()}</pre>
            </div>
        </Show>

        <Nav>
            <Nav.List class='nav-tabs mb-2'>
                <Nav.Link value='available'>{t('Available')}</Nav.Link>
                <Nav.Link value='installed'>{t('Installed')}</Nav.Link>
            </Nav.List>
            <div class='tab-content mb-4'>
                <Nav.Content value='available'>
                    <div class='input-group mb-3 mt-3'>
                        <div class='input-group-text'>
                            <i class={['nf nf-fw', availableReady() ? 'nf-fa-magnifying_glass' : 'nf-fa-circle_notch nf-spin']} />
                        </div>
                        <input class='form-control' type='text' data-testid='search-available' placeholder={t('Search plugins')}
                            value={availableFilter()}
                            onInput={e => {
                                setAvailableFilter(e.currentTarget.value)
                                availableQuery$.next(e.currentTarget.value)
                            }} />
                    </div>

                    <Accordion class='mb-4'>
                        <For each={(available() ?? []).filter(x => !isAlreadyInstalled(x))}>{plugin =>
                            <Accordion.Item value={plugin.name}>
                                <Accordion.Header>
                                    <div class='text-start' data-plugin={plugin.name}>
                                        <strong class='d-block'>{plugin.name}</strong>
                                        <small class='d-block text-muted'>{plugin.description}</small>
                                    </div>
                                </Accordion.Header>
                                <Accordion.Body>
                                    <div class='d-flex flex-column flex-md-row gap-3 align-items-start'>
                                        <button class='btn btn-primary btn-block justify-content-center' data-testid='install'
                                            disabled={!!busy()[plugin.name]} onClick={() => ignore(installPlugin(plugin))}>
                                            <i class={['nf nf-fw', busy()[plugin.name] === BusyState.Installing ? 'nf-fa-circle_notch nf-spin' : 'nf-fa-cloud_arrow_down']} />
                                            <span class='ms-2'>{t('Get')}</span>
                                        </button>
                                        <Show when={plugin.homepage}>
                                            <button class='btn btn-secondary btn-block justify-content-center' onClick={() => platform.openExternal(plugin.homepage ?? '')}>
                                                <i class='nf nf-fw nf-fa-up_right_from_square' />
                                                <span class='ms-2'>{t('Homepage')}</span>
                                            </button>
                                        </Show>
                                        <div class='ms-auto' />
                                        <PluginDetails plugin={plugin} onShowInfo={() => showPluginInfo(plugin)} />
                                    </div>
                                </Accordion.Body>
                            </Accordion.Item>
                        }</For>
                    </Accordion>
                </Nav.Content>

                <Nav.Content value='installed'>
                    <div class='input-group mb-3 mt-3'>
                        <div class='input-group-text'><i class='nf nf-fw nf-fa-magnifying_glass' /></div>
                        <input class='form-control' type='text' placeholder={t('Search plugins')}
                            value={installedFilter()} onInput={e => setInstalledFilter(e.currentTarget.value)} />
                    </div>

                    <Accordion class='mb-4'>
                        <For each={installedPlugins()}>{plugin =>
                            <Accordion.Item value={plugin.name}>
                                <Accordion.Header>
                                    <div class='text-start me-auto' data-plugin={plugin.name}>
                                        <div>
                                            <strong>{plugin.name}</strong>
                                            <Show when={plugin.isBuiltin}>
                                                <small class='text-muted ms-2'>{t('Built-in')}</small>
                                            </Show>
                                            <Show when={!isPluginEnabled(plugin)}>
                                                <small class='text-warning ms-2'>{t('Disabled')}</small>
                                            </Show>
                                        </div>
                                        <small class='d-block text-muted'>{plugin.description}</small>
                                    </div>
                                    <Show when={knownUpgrades()[plugin.name]}>{upgrade =>
                                        <span role='button' class={['btn btn-primary ms-2', { disabled: !!busy()[plugin.name] }]}
                                            onClick={e => { e.stopPropagation(); ignore(upgradePlugin(plugin)) }}>
                                            <i class={['nf nf-fw', busy()[plugin.name] === BusyState.Installing ? 'nf-fa-circle_notch nf-spin' : 'nf-fa-arrow_up']} />
                                            <span>{t('Upgrade to {version}', { version: upgrade().version })}</span>
                                        </span>
                                    }</Show>
                                </Accordion.Header>
                                <Accordion.Body>
                                    <div class='d-flex flex-column flex-md-row gap-3 align-items-start'>
                                        <Show when={isPluginEnabled(plugin)}>
                                            <button class='btn btn-warning btn-block justify-content-center' data-testid='disable'
                                                disabled={!canDisablePlugin(plugin)} onClick={() => setPluginEnabled(plugin, false)}>
                                                {t('Disable')}
                                            </button>
                                        </Show>
                                        <Show when={canDisablePlugin(plugin) && !isPluginEnabled(plugin)}>
                                            <button class='btn btn-success btn-block justify-content-center' data-testid='enable'
                                                onClick={() => setPluginEnabled(plugin, true)}>
                                                {t('Enable')}
                                            </button>
                                        </Show>
                                        <Show when={!plugin.isBuiltin}>
                                            <button class='btn btn-danger btn-block justify-content-center' data-testid='uninstall'
                                                disabled={!!busy()[plugin.name]} onClick={() => ignore(uninstallPlugin(plugin))}>
                                                <i class={['nf nf-fw', busy()[plugin.name] === BusyState.Uninstalling ? 'nf-fa-circle_notch nf-spin' : 'nf-fa-trash']} />
                                                <span>{t('Uninstall')}</span>
                                            </button>
                                        </Show>
                                        <div class='ms-auto' />
                                        <PluginDetails plugin={plugin} onShowInfo={() => showPluginInfo(plugin)} />
                                    </div>
                                </Accordion.Body>
                            </Accordion.Item>
                        }</For>
                    </Accordion>
                </Nav.Content>
            </div>
        </Nav>
    </div>
}
