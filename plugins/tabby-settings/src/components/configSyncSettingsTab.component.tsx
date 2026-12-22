import { For, Match, Show, Switch, createSignal, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import {
    Alert, Button, ConfigService, cn, HostAppService, Input, List, ListButton, ListItem, ModalService, NotificationsService, PasswordInput, PlatformService, PromptModal,
    Tabs, TabsContent, TabsList, TabsTrigger, TranslateService, formatDate, useService, useTranslate, type PromptResult,
} from 'tabby-core'
import { ConfigExistsError, ConfigSyncService, type Config, type ConfigSyncTargetType } from '../services/configSync.service'
import { ConfigToggle, FormLine, RadioButtons, SettingsHeading } from './settingsForm'

/** "Config sync" settings page (was `ConfigSyncSettingsTabComponent`) */
export function ConfigSyncSettingsTab (): JSX.Element {
    const t = useTranslate()
    const config = useService(ConfigService)
    const platform = useService(PlatformService)
    const configSync = useService(ConfigSyncService)
    const hostApp = useService(HostAppService)
    const modals = useService(ModalService)
    const notifications = useService(NotificationsService)
    const translate = useService(TranslateService)

    const [connectionSuccessful, setConnectionSuccessful] = createSignal<boolean|null>(null)
    const [connectionError, setConnectionError] = createSignal<unknown>(null)
    const [configs, setConfigs] = createSignal<Config[]|null>(null)
    const sync = () => config.store.configSync
    const isWebDAV = () => configSync.getTarget() === 'webdav'
    const hasServer = () => isWebDAV() ? !!sync().webdav.url && !!sync().webdav.username : !!sync().host
    // Kept in the system keychain, not in the config store
    const [token, setToken] = createSignal(untrack(() => configSync.getToken() ?? ''))
    // Not bound to the store: an address may be typed with a password in it
    const [webdavURL, setWebdavURL] = createSignal<string>(untrack(() => sync().webdav.url ?? ''))
    const [webdavUsername, setWebdavUsername] = createSignal<string>(untrack(() => sync().webdav.username ?? ''))
    const saveToken = async () => {
        await configSync.setToken(token())
        testConnection()
    }

    const changeHost = async () => {
        await config.save()
        // Each host has its own token
        setToken(await configSync.reloadToken() ?? '')
        testConnection()
    }

    const changeTarget = async (target: ConfigSyncTargetType) => {
        resetConnection()
        await configSync.setTarget(target)
        setToken(await configSync.reloadToken() ?? '')
        testConnection()
    }

    const changeWebDAVServer = async () => {
        resetConnection()
        const password = await configSync.setWebDAVServer(webdavURL(), webdavUsername())
        if (sync().webdav.url) {
            setWebdavURL(sync().webdav.url)
        } else if (webdavURL()) {
            // Left in the field to be corrected
            notifications.error(translate.instant('This is not a valid URL'))
        }
        setWebdavUsername(sync().webdav.username ?? '')
        if (password) {
            await configSync.setToken(password)
        }
        setToken(await configSync.reloadToken() ?? '')
        testConnection()
    }

    // Answers from a server since switched away from are dropped
    let connection = 0
    const resetConnection = () => {
        connection++
        setConnectionSuccessful(null)
        setConfigs(null)
    }

    const loadConfigs = async () => {
        const current = connection
        const list = await configSync.getConfigs()
        if (current === connection) {
            setConfigs(list)
        }
    }

    const testConnection = async () => {
        if (!hasServer() || !configSync.getToken()) {
            return
        }
        const current = connection
        setConnectionSuccessful(null)
        try {
            await configSync.getUser()
            if (current !== connection) {
                return
            }
            setConnectionSuccessful(true)
            await loadConfigs()
        } catch (e) {
            if (current !== connection) {
                return
            }
            setConnectionSuccessful(false)
            setConnectionError(e)
            setConfigs(null)
        }
    }
    untrack(testConnection)

    const isActiveConfig = (c: Config) => c.id === sync().configID
    const hasMatchingRemoteConfig = () => !!configs()?.find(c => isActiveConfig(c))

    const confirm = async (message: string, action: string) => (await platform.showMessageBox({
        type: 'warning',
        message,
        buttons: [action, translate.instant('Cancel')],
        defaultId: 1,
        cancelId: 1,
    })).response === 0

    const uploadAndSync = async (cfg: Config) => {
        if (sync().configID !== cfg.id && !await confirm(
            translate.instant('Overwrite the config on the remote side and start syncing?'),
            translate.instant('Overwrite remote and sync'),
        )) {
            return
        }
        configSync.setConfig(cfg)
        const uploaded = await configSync.upload()
        loadConfigs()
        if (uploaded) {
            notifications.info(translate.instant('Config uploaded'))
        }
    }

    const uploadAsNew = async () => {
        const result = await modals.open<any, PromptResult|null>(PromptModal, {
            prompt: translate.instant('Name for the new config'),
            value: translate.instant('New config on {platform}', { platform: hostApp.platform }),
        }).result.catch(() => null)
        const name = result?.value
        if (!name) {
            return
        }
        const cfg = await configSync.createNewConfig(name).catch(error => {
            if (error instanceof ConfigExistsError) {
                notifications.error(translate.instant('A config with this name already exists'))
                return null
            }
            throw error
        })
        if (!cfg) {
            return
        }
        loadConfigs()
        configSync.setConfig(cfg)
        uploadAndSync(cfg)
    }

    const downloadAndSync = async (cfg: Config) => {
        if (!await confirm(
            translate.instant('Overwrite the local config and start syncing?'),
            translate.instant('Overwrite local and sync'),
        )) {
            return
        }
        configSync.setConfig(cfg)
        await configSync.download()
        notifications.info(translate.instant('Config downloaded'))
    }

    const deleteConfig = async (cfg: Config) => {
        if (!await confirm(translate.instant('Delete the config on the remote side?'), translate.instant('Delete'))) {
            return
        }
        await configSync.delete(cfg)
        loadConfigs()
        notifications.info(translate.instant('Config deleted'))
    }

    const openSyncHost = () => platform.openExternal(sync().host)

    const partToggle = (title: string, part: string) =>
        <ConfigToggle title={title} path={`configSync.parts.${part}`} default />

    return <div class='content-box config-sync-settings-tab'>
        <SettingsHeading class='tw:mb-4'>{t('Config sync')}</SettingsHeading>
        <Tabs defaultValue='sync'>
            <TabsList>
                <TabsTrigger value='sync'>{t('Sync')}</TabsTrigger>
                <TabsTrigger value='advanced'>{t('Advanced')}</TabsTrigger>
            </TabsList>
            <div>
                <TabsContent value='sync'>
                    <FormLine title={t('Sync with')}>
                        <RadioButtons<ConfigSyncTargetType> aria-label={t('Sync with')} value={configSync.getTarget()} onChange={changeTarget}
                            options={[{ value: 'tabby-web', label: 'Tabby Web' }, { value: 'webdav', label: 'WebDAV' }]} />
                    </FormLine>

                    <Show when={!isWebDAV()}>
                        <FormLine title={t('Sync host')}>
                            <div class='tw:flex tw:gap-2 tw:w-1/2'>
                                <Input
                                    value={sync().host ?? ''}
                                    onInput={e => { sync().host = e.currentTarget.value }}
                                    onKeyDown={e => { if (e.key === 'Enter') { config.save() } }}
                                    onChange={() => { changeHost() }}
                                />
                                <Show when={sync().host}>
                                    <Button variant='secondary' size='icon' class='tw:shrink-0' aria-label={t('Open')} onClick={openSyncHost}>
                                        <i class='nf nf-fa-up_right_from_square' />
                                    </Button>
                                </Show>
                            </div>
                        </FormLine>
                    </Show>

                    <Show when={isWebDAV()}>
                        <FormLine title={t('Folder address')} description={t('An existing WebDAV folder, over HTTPS. Each config is a file in it.')}>
                            <Input
                                class='tw:w-1/2'
                                type='url'
                                aria-label={t('Folder address')}
                                placeholder='https://'
                                value={webdavURL()}
                                onInput={e => setWebdavURL(e.currentTarget.value)}
                                onChange={() => { changeWebDAVServer() }}
                            />
                        </FormLine>
                        <FormLine title={t('Username')}>
                            <Input
                                class='tw:w-1/2'
                                autocomplete='off'
                                aria-label={t('Username')}
                                value={webdavUsername()}
                                onInput={e => setWebdavUsername(e.currentTarget.value)}
                                onChange={() => { changeWebDAVServer() }}
                            />
                        </FormLine>
                    </Show>

                    <Show when={hasServer()}>
                        <FormLine
                            title={isWebDAV() ? t('Password') : t('Secret sync token')}
                            description={isWebDAV() ? t('Kept in the system keychain') : t('Get it from the Tabby Web settings window')}
                        >
                            <div class='tw:flex tw:items-center tw:gap-2'>
                                <PasswordInput
                                    autoComplete='off'
                                    aria-label={isWebDAV() ? t('Password') : t('Secret sync token')}
                                    value={token()}
                                    onInput={v => setToken(v)}
                                    onKeyDown={e => { if (e.key === 'Enter') { saveToken() } }}
                                    onChange={() => { saveToken() }}
                                />
                                <Show when={token()}>
                                    <div class='tw:shrink-0'>
                                        <Switch>
                                            <Match when={connectionSuccessful() === null}>
                                                <i class='nf nf-fw nf-fa-circle_notch nf-spin tw:text-warning' />
                                            </Match>
                                            <Match when={connectionSuccessful()}>
                                                <i class='nf nf-fw nf-fa-check tw:text-success' />
                                            </Match>
                                            <Match when={connectionSuccessful() === false}>
                                                <i class='nf nf-fw nf-fa-triangle_exclamation tw:text-destructive' />
                                            </Match>
                                        </Switch>
                                    </div>
                                </Show>
                            </div>
                        </FormLine>
                    </Show>

                    <Show when={!isWebDAV()}>
                        <Alert variant='info'>
                            <div class='tw:me-auto'>
                                <span>{t('Config sync requires an instance of the Tabby Web service.')}</span>
                                <Button variant='link' class='tw:ms-1 tw:h-auto tw:p-0 tw:underline tw:hover:bg-transparent'
                                    onClick={() => platform.openExternal('https://github.com/SilentSpud/tabby/tree/main/web')}>{t('Learn more')}</Button>
                            </div>
                        </Alert>
                    </Show>

                    <Show when={token() && connectionSuccessful() === false}>
                        <Alert variant='destructive'>
                            <i class='nf nf-fa-triangle_exclamation' />
                            <span>{t('Connection failed: {error}', { error: String(connectionError()) })}</span>
                        </Alert>
                    </Show>

                    <Show when={connectionSuccessful()}>
                        <FormLine title={t('Configs')} />
                        <Show when={configs()} fallback={
                            <div>
                                <i class='nf nf-fw nf-fa-circle_notch nf-spin' />
                                <span class='tw:ms-2'>{t('Loading configs...')}</span>
                            </div>
                        }>{list =>
                            <List>
                                <For each={list()}>{cfg =>
                                    <ListItem class={cn('tw:gap-0 tw:py-1.5', isActiveConfig(cfg) && 'tw:bg-accent')}>
                                        <i class={['nf nf-fw tw:text-success', { 'nf-fa-check': isActiveConfig(cfg) }]} />
                                        <i class='nf nf-fw nf-fa-file' />
                                        <div class='tw:ms-2 tw:flex tw:flex-col tw:items-start'>
                                            <div>{cfg.name}</div>
                                            <small class='tw:text-muted-foreground'>{t('Modified on {date}', { date: formatDate(cfg.modified_at) })}</small>
                                        </div>
                                        <div class='tw:me-auto' />
                                        <Button variant='ghost' size='sm' class={isActiveConfig(cfg) ? 'tw:ms-1' : 'tw:ms-1 hover-reveal'} onClick={() => uploadAndSync(cfg)}>
                                            <i class='nf nf-fa-arrow_up' />
                                            <span>{isActiveConfig(cfg) ? t('Upload') : t('Replace')}</span>
                                        </Button>
                                        <Button variant='ghost' size='sm' class={isActiveConfig(cfg) ? 'tw:ms-1' : 'tw:ms-1 hover-reveal'} onClick={() => downloadAndSync(cfg)}>
                                            <i class='nf nf-fa-arrow_down' />
                                            <span>{t('Download')}</span>
                                        </Button>
                                        <Button variant='ghost' size='sm' class={isActiveConfig(cfg) ? 'tw:ms-1' : 'tw:ms-1 hover-reveal'} onClick={() => deleteConfig(cfg)}>
                                            <i class='nf nf-fa-trash' />
                                            <span>{t('Delete')}</span>
                                        </Button>
                                    </ListItem>
                                }</For>
                                <ListButton class='tw:gap-0' onClick={uploadAsNew}>
                                    <i class='nf nf-fw' />
                                    <i class='nf nf-fw nf-fa-cloud_arrow_up' />
                                    <div class='tw:ms-2'>{t('Upload as a new config')}</div>
                                </ListButton>
                            </List>
                        }</Show>
                    </Show>

                    <Show when={hasMatchingRemoteConfig()}>
                        <ConfigToggle title={t('Sync automatically')} description={t('Automatically upload changes and check for updates every minute')}
                            path='configSync.auto' />
                    </Show>
                </TabsContent>

                <TabsContent value='advanced'>
                    <Show when={!config.store.encrypted} fallback={
                        <Alert variant='info'>
                            <div>{t('Partial config sync is not possible when the config is encrypted via Vault.')}</div>
                        </Alert>
                    }>
                        {partToggle(t('Sync hotkeys'), 'hotkeys')}
                        {partToggle(t('Sync window settings'), 'appearance')}
                        {partToggle(t('Sync Vault'), 'vault')}
                        <For each={configSync.parts}>{part => partToggle(t(part.title), part.key)}</For>
                    </Show>
                </TabsContent>
            </div>
        </Tabs>
    </div>
}
