import { For, Match, Show, Switch, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import {
    Alert, Button, Card, ConfigService, HostAppService, Input, ModalService, NotificationsService, PlatformService, PromptModal,
    Tabs, TabsContent, TabsList, TabsTrigger, Toggle, TranslateService, formatDate, useService, useTranslate, type PromptResult,
} from 'tabby-core'
import { ConfigSyncService, type Config } from '../services/configSync.service'
import { FormLine, SettingsHeading } from './settingsForm'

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

    const loadConfigs = async () => {
        setConfigs(await configSync.getConfigs())
    }

    const testConnection = async () => {
        if (!sync().host || !sync().token) {
            return
        }
        setConnectionSuccessful(null)
        try {
            await configSync.getUser()
            setConnectionSuccessful(true)
            await loadConfigs()
        } catch (e) {
            setConnectionSuccessful(false)
            setConnectionError(e)
            setConfigs(null)
        }
    }
    testConnection()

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
        const cfg = await configSync.createNewConfig(name)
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

    const partToggle = (title: string, part: 'hotkeys'|'appearance'|'vault') =>
        <FormLine title={title}>
            <Toggle checked={!!sync().parts[part]} onChange={v => { sync().parts[part] = v; config.save() }} />
        </FormLine>

    return <div class='content-box config-sync-settings-tab'>
        <SettingsHeading class='tw:mb-4'>{t('Config sync')}</SettingsHeading>
        <Tabs defaultValue='sync'>
            <TabsList>
                <TabsTrigger value='sync'>{t('Sync')}</TabsTrigger>
                <TabsTrigger value='advanced'>{t('Advanced')}</TabsTrigger>
            </TabsList>
            <div>
                <TabsContent value='sync'>
                    <FormLine title={t('Sync host')}>
                        <div class='tw:flex tw:gap-2 tw:w-1/2'>
                            <Input
                                value={sync().host ?? ''}
                                onInput={e => { sync().host = e.currentTarget.value }}
                                onKeyDown={e => { if (e.key === 'Enter') { config.save() } }}
                                onChange={() => { config.save(); testConnection() }}
                            />
                            <Show when={sync().host}>
                                <Button variant='secondary' size='icon' class='tw:shrink-0' aria-label={t('Open')} onClick={openSyncHost}>
                                    <i class='nf nf-fa-up_right_from_square' />
                                </Button>
                            </Show>
                        </div>
                    </FormLine>

                    <Show when={sync().host}>
                        <FormLine title={t('Secret sync token')} description={t('Get it from the Tabby Web settings window')}>
                            <div class='tw:flex tw:items-center tw:gap-2'>
                                <Input
                                    type='password'
                                    value={sync().token ?? ''}
                                    onInput={e => { sync().token = e.currentTarget.value }}
                                    onKeyDown={e => { if (e.key === 'Enter') { config.save(); testConnection() } }}
                                    onChange={() => { config.save(); testConnection() }}
                                />
                                <Show when={sync().token}>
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

                    <Alert variant='info'>
                        <div class='tw:me-auto'>
                            <span>{t('Config sync requires an instance of the Tabby Web service.')}</span>
                            <a class='tw:ms-1 tw:text-primary tw:underline' href='#' onClick={e => {
                                e.preventDefault()
                                platform.openExternal('https://github.com/SilentSpud/tabby/tree/main/web')
                            }}>{t('Learn more')}</a>
                        </div>
                    </Alert>

                    <Show when={sync().token && connectionSuccessful() === false}>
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
                            <Card class='tw:flex tw:flex-col tw:p-1.5'>
                                <For each={list()}>{cfg =>
                                    <div class={['tw:flex tw:items-center tw:px-2 tw:py-1.5 tw:rounded-md', { 'tw:bg-accent': isActiveConfig(cfg) }]}>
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
                                    </div>
                                }</For>
                                <a class='tw:flex tw:items-center tw:px-2 tw:py-2 tw:rounded-md tw:text-foreground tw:no-underline tw:hover:bg-accent' href='#' onClick={e => {
                                    e.preventDefault()
                                    uploadAsNew()
                                }}>
                                    <i class='nf nf-fw' />
                                    <i class='nf nf-fw nf-fa-cloud_arrow_up' />
                                    <div class='tw:ms-2'>{t('Upload as a new config')}</div>
                                </a>
                            </Card>
                        }</Show>
                    </Show>

                    <Show when={hasMatchingRemoteConfig()}>
                        <FormLine title={t('Sync automatically')} description={t('Automatically upload changes and check for updates every minute')}>
                            <Toggle checked={!!sync().auto} onChange={v => { sync().auto = v; config.save() }} />
                        </FormLine>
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
                    </Show>
                </TabsContent>
            </div>
        </Tabs>
    </div>
}
