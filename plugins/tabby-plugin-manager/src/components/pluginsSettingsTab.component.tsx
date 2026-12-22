import { BehaviorSubject, EMPTY, catchError, debounceTime, distinctUntilChanged, finalize, first, share, switchMap } from 'rxjs'
import semverGt from 'semver/functions/gt'
import semverValid from 'semver/functions/valid'
import { For, Show, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import {
    Accordion, Alert, BackendError, Badge, Button, ConfigService, Input, InputGroup, InputGroupText, Nav, PlatformService, buttonVariants, cn, useService,
    useSubscription, useTranslate, _, type PluginInfo,
} from 'tabby-core'
import { PluginManagerService } from '../services/pluginManager.service'

export enum BusyState { Installing = 'Installing', Uninstalling = 'Uninstalling' }

_('Search plugins')

function PluginDetails (props: { plugin: PluginInfo, onShowInfo: () => void }): JSX.Element {
    const t = useTranslate()
    return <div>
        <div class='tw:flex tw:items-center tw:gap-4'>
            <strong>{t('Version')}</strong>
            <span>{props.plugin.version}</span>
        </div>
        <div class='tw:flex tw:items-center tw:gap-4'>
            <strong>{t('Author')}</strong>
            <Show when={!props.plugin.isBuiltin} fallback={<span>{props.plugin.author}</span>}>
                <Show when={(props.plugin as any).isOfficial} fallback={
                    <Button variant='link' size='sm' class='tw:px-0 tw:hover:bg-transparent tw:hover:opacity-80' onClick={() => props.onShowInfo()}>
                        <span>{props.plugin.author}</span>
                        <i class='nf nf-fw nf-fa-up_right_from_square' />
                    </Button>
                }>
                    <Badge variant='success'>
                        <i class='nf nf-fa-check' />
                        <span class='tw:ms-1'>{t('Official')}</span>
                    </Badge>
                </Show>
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
    const [searchError, setSearchError] = createSignal<string|null>(null)
    /** The browser can't install plugins */
    const [unsupported, setUnsupported] = createSignal(false)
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
            setSearchError(null)
            return pluginManager.listAvailable(query).pipe(
                catchError(err => {
                    const error = BackendError.from(err)
                    if (error.kind === 'not_supported') {
                        setUnsupported(true)
                    } else {
                        setSearchError(error.message)
                    }
                    setAvailable([])
                    return EMPTY
                }),
                finalize(() => setAvailableReady(true)),
            )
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

    const installedPlugins = () => pluginManager.installedPlugins.filter(x => !x.isBuiltin && x.name.includes(installedFilter()))
    const builtinPlugins = () => pluginManager.installedPlugins.filter(x => x.isBuiltin)
    const installablePlugins = () => (available() ?? []).filter(x => !isAlreadyInstalled(x))
    const isAlreadyInstalled = (plugin: PluginInfo) => pluginManager.installedPlugins.some(x => x.name === plugin.name)
    const isPluginEnabled = (plugin: PluginInfo) => !config.store.pluginBlacklist.includes(plugin.name)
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
        // Also drops built-in names that older versions let the user disable
        const builtins = new Set(builtinPlugins().map(x => x.name))
        const others = config.store.pluginBlacklist.filter(x => x !== plugin.name && !builtins.has(x))
        config.store.pluginBlacklist = enabled ? others : [...others, plugin.name]
        config.save()
        config.requestRestart()
    }

    const showPluginInfo = (plugin: PluginInfo) => platform.openExternal('https://www.npmjs.com/package/' + plugin.packageName)
    const ignore = (p: Promise<unknown>) => { p.catch(() => null) }

    const BuiltinList = () => <>
        <p class='tw:my-4 tw:text-muted-foreground'>{t('Built-in plugins ship with Tabby and cannot be disabled.')}</p>
        <Accordion class='tw:mb-6'>
            <For each={builtinPlugins()}>{plugin =>
                <Accordion.Item value={plugin.name}>
                    <Accordion.Header>
                        <div class='tw:text-left tw:me-auto' data-plugin={plugin.name}>
                            <strong>{plugin.name}</strong>
                            <small class='tw:block tw:text-muted-foreground'>{plugin.description}</small>
                        </div>
                    </Accordion.Header>
                    <Accordion.Body>
                        <div class='tw:flex tw:justify-end'>
                            <PluginDetails plugin={plugin} onShowInfo={() => showPluginInfo(plugin)} />
                        </div>
                    </Accordion.Body>
                </Accordion.Item>
            }</For>
        </Accordion>
    </>

    return <div class='content-box plugins-settings-tab'>
        <div class='tw:flex tw:mb-4'>
            <h3 class='tw:mt-0 tw:mb-2 tw:text-2xl tw:font-medium tw:leading-tight'>{t('Plugins')}</h3>
            <Show when={!unsupported()}>
                <Button variant='secondary' size='sm' class='tw:ms-auto' onClick={() => platform.openPath(pluginManager.userPluginsPath)}>
                    <i class='nf nf-fa-folder' />
                    <span>{t('Plugins folder')}</span>
                </Button>
            </Show>
        </div>

        <Show when={errorMessage()}>
            <Alert variant='destructive' class='tw:block'>
                <strong>{t('Error in {plugin}:', { plugin: erroredPlugin() })}</strong>
                <pre class='tw:mt-1 tw:mb-0 tw:overflow-auto tw:text-sm'>{errorMessage()}</pre>
            </Alert>
        </Show>

        <Show when={!unsupported()} fallback={<>
            <Alert variant='info'>{t('Plugins can only be installed in the desktop app.')}</Alert>
            <BuiltinList />
        </>}>
            <Nav>
                <Nav.List>
                    <Nav.Link value='available'>{t('Available')}</Nav.Link>
                    <Nav.Link value='installed'>{t('Installed')}</Nav.Link>
                    <Nav.Link value='builtin'>{t('Built-in')}</Nav.Link>
                </Nav.List>
                <div class='tw:mb-6'>
                    <Nav.Content value='available'>
                        <InputGroup class='tw:my-4'>
                            <InputGroupText>
                                <i class={['nf nf-fw', availableReady() ? 'nf-fa-magnifying_glass' : 'nf-fa-circle_notch nf-spin']} />
                            </InputGroupText>
                            <Input data-testid='search-available' placeholder={t('Search plugins')}
                                value={availableFilter()}
                                onInput={e => {
                                    setAvailableFilter(e.currentTarget.value)
                                    availableQuery$.next(e.currentTarget.value)
                                }} />
                        </InputGroup>

                        <Show when={searchError()}>
                            <Alert variant='destructive'>{t('Could not search for plugins: {error}', { error: searchError() })}</Alert>
                        </Show>
                        <Show when={availableReady() && !searchError() && !installablePlugins().length}>
                            <p class='tw:text-muted-foreground'>{t('No plugins found')}</p>
                        </Show>

                        <Accordion class='tw:mb-6'>
                            <For each={installablePlugins()}>{plugin =>
                                <Accordion.Item value={plugin.name}>
                                    <Accordion.Header>
                                        <div class='tw:text-left' data-plugin={plugin.name}>
                                            <strong class='tw:block'>{plugin.name}</strong>
                                            <small class='tw:block tw:text-muted-foreground'>{plugin.description}</small>
                                        </div>
                                    </Accordion.Header>
                                    <Accordion.Body>
                                        <div class='tw:flex tw:flex-col tw:md:flex-row tw:gap-4 tw:items-start'>
                                            <Button data-testid='install'
                                                disabled={!!busy()[plugin.name]} onClick={() => ignore(installPlugin(plugin))}>
                                                <i class={['nf nf-fw', busy()[plugin.name] === BusyState.Installing ? 'nf-fa-circle_notch nf-spin' : 'nf-fa-cloud_arrow_down']} />
                                                <span>{t('Get')}</span>
                                            </Button>
                                            <Show when={plugin.homepage}>
                                                <Button variant='secondary' onClick={() => platform.openExternal(plugin.homepage ?? '')}>
                                                    <i class='nf nf-fw nf-fa-up_right_from_square' />
                                                    <span>{t('Homepage')}</span>
                                                </Button>
                                            </Show>
                                            <div class='tw:ms-auto' />
                                            <PluginDetails plugin={plugin} onShowInfo={() => showPluginInfo(plugin)} />
                                        </div>
                                    </Accordion.Body>
                                </Accordion.Item>
                            }</For>
                        </Accordion>
                    </Nav.Content>

                    <Nav.Content value='installed'>
                        <InputGroup class='tw:my-4'>
                            <InputGroupText><i class='nf nf-fw nf-fa-magnifying_glass' /></InputGroupText>
                            <Input placeholder={t('Search plugins')}
                                value={installedFilter()} onInput={e => setInstalledFilter(e.currentTarget.value)} />
                        </InputGroup>

                        <Accordion class='tw:mb-6'>
                            <For each={installedPlugins()}>{plugin =>
                                <Accordion.Item value={plugin.name}>
                                    <Accordion.Header>
                                        <div class='tw:text-left tw:me-auto' data-plugin={plugin.name}>
                                            <div>
                                                <strong>{plugin.name}</strong>
                                                <Show when={!isPluginEnabled(plugin)}>
                                                    <Badge variant='warning' class='tw:ms-2 tw:align-middle'>{t('Disabled')}</Badge>
                                                </Show>
                                            </div>
                                            <small class='tw:block tw:text-muted-foreground'>{plugin.description}</small>
                                        </div>
                                        <Show when={knownUpgrades()[plugin.name]}>{upgrade =>
                                            <span role='button' class={cn(buttonVariants(), 'tw:ms-2', !!busy()[plugin.name] && 'tw:pointer-events-none tw:opacity-50')}
                                                onClick={e => { e.stopPropagation(); ignore(upgradePlugin(plugin)) }}>
                                                <i class={['nf nf-fw', busy()[plugin.name] === BusyState.Installing ? 'nf-fa-circle_notch nf-spin' : 'nf-fa-arrow_up']} />
                                                <span>{t('Upgrade to {version}', { version: upgrade().version })}</span>
                                            </span>
                                        }</Show>
                                    </Accordion.Header>
                                    <Accordion.Body>
                                        <div class='tw:flex tw:flex-col tw:md:flex-row tw:gap-4 tw:items-start'>
                                            <Show when={isPluginEnabled(plugin)} fallback={
                                                <Button variant='success' data-testid='enable' onClick={() => setPluginEnabled(plugin, true)}>
                                                    {t('Enable')}
                                                </Button>
                                            }>
                                                <Button variant='warning' data-testid='disable' onClick={() => setPluginEnabled(plugin, false)}>
                                                    {t('Disable')}
                                                </Button>
                                            </Show>
                                            <Button variant='destructive' data-testid='uninstall'
                                                disabled={!!busy()[plugin.name]} onClick={() => ignore(uninstallPlugin(plugin))}>
                                                <i class={['nf nf-fw', busy()[plugin.name] === BusyState.Uninstalling ? 'nf-fa-circle_notch nf-spin' : 'nf-fa-trash']} />
                                                <span>{t('Uninstall')}</span>
                                            </Button>
                                            <div class='tw:ms-auto' />
                                            <PluginDetails plugin={plugin} onShowInfo={() => showPluginInfo(plugin)} />
                                        </div>
                                    </Accordion.Body>
                                </Accordion.Item>
                            }</For>
                        </Accordion>
                    </Nav.Content>

                    <Nav.Content value='builtin'>
                        <BuiltinList />
                    </Nav.Content>
                </div>
            </Nav>
        </Show>
    </div>
}
