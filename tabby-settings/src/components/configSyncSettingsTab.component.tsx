import { For, Match, Show, Switch, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import {
    ConfigService, HostAppService, ModalService, Nav, NotificationsService, PlatformService, PromptModal, Toggle,
    TranslateService, formatDate, useService, useTranslate, type PromptResult,
} from 'tabby-core'
import { ConfigSyncService, type Config } from '../services/configSync.service'
import { FormLine } from './settingsForm'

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
        await configSync.upload()
        loadConfigs()
        notifications.info(translate.instant('Config uploaded'))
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

    const openSyncHost = () => {
        if (sync().host === 'https://api.tabby.sh') {
            platform.openExternal('https://app.tabby.sh')
        } else {
            platform.openExternal(sync().host)
        }
    }

    const partToggle = (title: string, part: 'hotkeys'|'appearance'|'vault') =>
        <FormLine title={title}>
            <Toggle checked={!!sync().parts[part]} onChange={v => { sync().parts[part] = v; config.save() }} />
        </FormLine>

    return <div class='content-box config-sync-settings-tab'>
        <h3 class='mb-3'>{t('Config sync')}</h3>
        <Nav>
            <Nav.List class='nav-tabs'>
                <Nav.Link value='sync'>{t('Sync')}</Nav.Link>
                <Nav.Link value='advanced'>{t('Advanced')}</Nav.Link>
            </Nav.List>
            <div class='tab-content'>
                <Nav.Content value='sync'>
                    <FormLine title={t('Sync host')}>
                        <div class='input-group w-50'>
                            <input
                                class='form-control'
                                type='text'
                                value={sync().host ?? ''}
                                onInput={e => { sync().host = e.currentTarget.value }}
                                onKeyDown={e => { if (e.key === 'Enter') { config.save() } }}
                                onChange={() => { config.save(); testConnection() }}
                            />
                            <Show when={sync().host}>
                                <button class='btn btn-secondary' aria-label={t('Open')} onClick={openSyncHost}>
                                    <i class='fas fa-external-link-alt' />
                                </button>
                            </Show>
                        </div>
                    </FormLine>

                    <Show when={sync().host}>
                        <FormLine title={t('Secret sync token')} description={t('Get it from the Tabby Web settings window')}>
                            <div class='input-group'>
                                <input
                                    class='form-control'
                                    type='password'
                                    value={sync().token ?? ''}
                                    onInput={e => { sync().token = e.currentTarget.value }}
                                    onKeyDown={e => { if (e.key === 'Enter') { config.save(); testConnection() } }}
                                    onChange={() => { config.save(); testConnection() }}
                                />
                                <Show when={sync().token}>
                                    <div class='input-group-text'>
                                        <Switch>
                                            <Match when={connectionSuccessful() === null}>
                                                <i class='fas fa-fw fa-circle-notch fa-spin text-warning' />
                                            </Match>
                                            <Match when={connectionSuccessful()}>
                                                <i class='fas fa-fw fa-check text-success' />
                                            </Match>
                                            <Match when={connectionSuccessful() === false}>
                                                <i class='fas fa-fw fa-exclamation-triangle text-danger' />
                                            </Match>
                                        </Switch>
                                    </div>
                                </Show>
                            </div>
                        </FormLine>
                    </Show>

                    <div class='alert alert-info d-flex align-items-center'>
                        <div class='me-auto'>
                            <span>{t('Config sync requires an instance of the Tabby Web service.')}</span>
                            <a class='ms-1' href='#' onClick={e => {
                                e.preventDefault()
                                platform.openExternal('https://github.com/Eugeny/tabby-web')
                            }}>{t('Learn more')}</a>
                        </div>
                    </div>

                    <Show when={sync().token && connectionSuccessful() === false}>
                        <div class='alert alert-danger'>
                            <i class='fas fa-exclamation-triangle' />
                            <span class='ms-2'>{t('Connection failed: {error}', { error: String(connectionError()) })}</span>
                        </div>
                    </Show>

                    <Show when={connectionSuccessful()}>
                        <FormLine title={t('Configs')} />
                        <Show when={configs()} fallback={
                            <div>
                                <i class='fas fa-fw fa-circle-notch fa-spin' />
                                <span class='ms-2'>{t('Loading configs...')}</span>
                            </div>
                        }>{list =>
                            <div class='list-group list-group-light'>
                                <For each={list()}>{cfg =>
                                    <div class={['list-group-item d-flex align-items-center', { active: isActiveConfig(cfg) }]}>
                                        <i class={['fas fa-fw text-success', { 'fa-check': isActiveConfig(cfg) }]} />
                                        <i class='fas fa-fw fa-file' />
                                        <div class='ms-2 d-flex flex-column align-items-start'>
                                            <div>{cfg.name}</div>
                                            <small class='text-muted'>{t('Modified on {date}', { date: formatDate(cfg.modified_at) })}</small>
                                        </div>
                                        <div class='me-auto' />
                                        <button class={['btn btn-link ms-1', { 'hover-reveal': !isActiveConfig(cfg) }]} onClick={() => uploadAndSync(cfg)}>
                                            <i class='fas fa-arrow-up' />
                                            <span class='ms-2'>{isActiveConfig(cfg) ? t('Upload') : t('Replace')}</span>
                                        </button>
                                        <button class={['btn btn-link ms-1', { 'hover-reveal': !isActiveConfig(cfg) }]} onClick={() => downloadAndSync(cfg)}>
                                            <i class='fas fa-arrow-down' />
                                            <span class='ms-2'>{t('Download')}</span>
                                        </button>
                                        <button class={['btn btn-link ms-1', { 'hover-reveal': !isActiveConfig(cfg) }]} onClick={() => deleteConfig(cfg)}>
                                            <i class='fas fa-trash' />
                                            <span class='ms-2'>{t('Delete')}</span>
                                        </button>
                                    </div>
                                }</For>
                                <a class='list-group-item list-group-item-action d-flex align-items-center' href='#' onClick={e => {
                                    e.preventDefault()
                                    uploadAsNew()
                                }}>
                                    <i class='fas fa-fw' />
                                    <i class='fas fa-fw fa-cloud-upload-alt' />
                                    <div class='ms-2'>{t('Upload as a new config')}</div>
                                </a>
                            </div>
                        }</Show>
                    </Show>

                    <Show when={hasMatchingRemoteConfig()}>
                        <FormLine title={t('Sync automatically')} description={t('Automatically upload changes and check for updates every minute')}>
                            <Toggle checked={!!sync().auto} onChange={v => { sync().auto = v; config.save() }} />
                        </FormLine>
                    </Show>
                </Nav.Content>

                <Nav.Content value='advanced'>
                    <Show when={!config.store.encrypted} fallback={
                        <div class='alert alert-info'>
                            <div>{t('Partial config sync is not possible when the config is encrypted via Vault.')}</div>
                        </div>
                    }>
                        {partToggle(t('Sync hotkeys'), 'hotkeys')}
                        {partToggle(t('Sync window settings'), 'appearance')}
                        {partToggle(t('Sync Vault'), 'vault')}
                    </Show>
                </Nav.Content>
            </div>
        </Nav>
    </div>
}
