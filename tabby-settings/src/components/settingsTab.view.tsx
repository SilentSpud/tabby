import { For, Show, createSignal, untrack } from 'solid-js'
import { dynamic } from '@solidjs/web'
import type { JSX } from '@solidjs/web'
import { Nav, Platform, Toggle, useTranslate, useSubscription, type TabViewProps } from 'tabby-core'
import type { SettingsTabProvider } from '../api'
import type { SettingsTabComponent } from './settingsTab.component'
import { isValidYAML } from './settingsTab.component'
import { FormLine, numberValue } from './settingsForm'
import './settingsTab.component.scss'

/** Renders a provider's page (was `SettingsTabBodyComponent` + `ComponentFactoryResolver`) */
export function SettingsTabBody (props: { provider: SettingsTabProvider }): JSX.Element {
    const Page = dynamic(() => props.provider.getComponentType() ?? undefined)
    return <div class='settings-tab-body'>
        <Page />
    </div>
}

function ProviderLink (props: { provider: SettingsTabProvider }): JSX.Element {
    const t = useTranslate()
    return <Nav.Link value={props.provider.id} class='d-flex align-items-center' draggable={false}>
        <i class={`fas fa-fw me-2 fa-${props.provider.icon || 'puzzle-piece'}`} />
        <span>{t(props.provider.title)}</span>
    </Nav.Link>
}

/** View of [[SettingsTabComponent]] */
export function SettingsTabView (props: TabViewProps<SettingsTabComponent>): JSX.Element {
    const t = useTranslate()
    const tab = props.tab
    const prioritized = tab.settingsProviders.filter(x => x.prioritized)
    const others = tab.settingsProviders.filter(x => !x.prioritized)

    return <div class={['settings-tab', { 'pad-window-controls': tab.padWindowControls }]}>
        <Nav value={tab.activeTab} onChange={v => { tab.activeTab = v }} orientation='vertical' class='settings-content'>
            <Nav.List class='nav-pills flex-column'>
                <Nav.Link value='application' class='d-flex align-items-center' draggable={false}>
                    <i class='fas fa-fw fa-window-maximize me-2' />
                    <span>{t('Application')}</span>
                </Nav.Link>
                <For each={prioritized}>{provider => <ProviderLink provider={provider} />}</For>
                <div class='mb-3' />
                <For each={others}>{provider => <ProviderLink provider={provider} />}</For>
                <Nav.Link value='config-file' class='d-flex align-items-center' draggable={false}>
                    <i class='fas fa-fw fa-code me-2' />
                    <span>{t('Config file')}</span>
                </Nav.Link>
            </Nav.List>

            <div class='tab-content'>
                <Nav.Content value='application'>
                    <ApplicationSettings tab={tab} />
                </Nav.Content>
                <For each={tab.settingsProviders}>{provider =>
                    <Nav.Content value={provider.id}>
                        <SettingsTabBody provider={provider} />
                    </Nav.Content>
                }</For>
                <Nav.Content value='config-file' class='config-file-pane'>
                    <ConfigFileEditor tab={tab} />
                </Nav.Content>
            </div>
        </Nav>

        <Show when={tab.config.restartRequested}>
            <button class='btn btn-warning btn-block restart-button' onClick={() => tab.restartApp()}>
                {t('Restart the app to apply changes')}
            </button>
        </Show>
    </div>
}

/** The "Application" page */
export function ApplicationSettings (props: { tab: SettingsTabComponent }): JSX.Element {
    const t = useTranslate()
    const tab = props.tab
    const store = () => tab.config.store
    const notWeb = () => tab.hostApp.platform !== Platform.Web

    return <div class='content-box'>
        <div class='row'>
            <div class='col-12 col-md-6'>
                <div class='logo-area'>
                    <div class='tabby-logo mt-3' />
                    <h1 class='tabby-title'>Tabby<sup>α</sup></h1>
                    <div class='text-muted'>{tab.homeBase.appVersion}</div>

                    <Show when={!tab.updateAvailable && notWeb()}>
                        <button class='btn btn-secondary mt-3 mb-2' disabled={tab.checkingForUpdate} onClick={() => tab.checkForUpdates()}>
                            <i class={['fas fa-sync', { 'fa-spin': tab.checkingForUpdate }]} />
                            <span>{t('Check for updates')}</span>
                        </button>
                    </Show>
                    <Show when={tab.updateAvailable}>
                        <button class='btn btn-info mt-3 mb-2' onClick={() => tab.updater.update()}>
                            <i class='fas fa-sync' />
                            <span>{t('Update')}</span>
                        </button>
                    </Show>
                </div>
            </div>

            <div class='col-12 col-md-6'>
                <div class='list-group list-group-light mb-5'>
                    <button class='list-group-item list-group-item-action link-card' onClick={() => tab.homeBase.reportBug()}>
                        <i class='fas fa-fw fa-bug' />
                        <div>
                            <div>{t('Report a problem')}</div>
                            <small class='text-muted'>{t('Generate a pre-filled GitHub issue')}</small>
                        </div>
                    </button>
                    <button class='list-group-item list-group-item-action link-card' onClick={() => tab.homeBase.openDiscord()}>
                        <i class='fab fa-fw fa-discord' />
                        <div>
                            <div>{t('Community')}</div>
                            <small class='text-muted'>{t('On Discord')}</small>
                        </div>
                    </button>
                    <button class='list-group-item list-group-item-action link-card' onClick={() => tab.homeBase.openGitHub()}>
                        <i class='fab fa-fw fa-github' />
                        <div>
                            <div>GitHub</div>
                            <small class='text-muted'>{t('Source code')}</small>
                        </div>
                    </button>
                    <button class='list-group-item list-group-item-action link-card' onClick={() => tab.showReleaseNotes()}>
                        <i class='fas fa-fw fa-book' />
                        <div>
                            <div>{t('What\'s new')}</div>
                            <small class='text-muted'>{t('Show release notes')}</small>
                        </div>
                    </button>
                </div>
            </div>
        </div>

        <h3>{t('Application settings')}</h3>
        <div class='form-line'>
            <div class='header'>
                <div class='title'>{t('Language')}</div>
                <a class='description' onClick={() => tab.homeBase.openTranslations()}>
                    <span>{t('Help translate Tabby')}</span>
                    <i class='fas fa-external-link-square-alt ms-1' />
                </a>
            </div>
            <select class='form-control' data-testid='language' onChange={e => {
                const index = e.currentTarget.selectedIndex
                store().language = index === 0 ? null : tab.allLanguages[index - 1].code
                tab.saveConfiguration(true)
            }}>
                <option selected={!store().language}>{t('Automatic')}</option>
                <For each={tab.allLanguages}>{lang =>
                    <option value={lang.code} selected={store().language === lang.code}>{lang.name}</option>
                }</For>
            </select>
        </div>

        <Show when={tab.platform.isShellIntegrationSupported()}>
            <FormLine title={t('Shell integration')} description={t('Allows quickly opening a terminal in the selected folder')}>
                <Toggle checked={tab.isShellIntegrationInstalled} onChange={() => tab.toggleShellIntegration()} />
            </FormLine>
        </Show>

        <Show when={notWeb()}>
            <FormLine title={t('Enable analytics')} description={t('We\'re only tracking your Tabby and OS versions.')}>
                <Toggle checked={!!store().enableAnalytics} onChange={v => {
                    store().enableAnalytics = v
                    tab.saveConfiguration(true)
                }} />
            </FormLine>
            <FormLine title={t('Automatic Updates')} description={t('Enable automatic installation of updates when they become available.')}>
                <Toggle checked={!!store().enableAutomaticUpdates} onChange={v => {
                    store().enableAutomaticUpdates = v
                    tab.saveConfiguration()
                }} />
            </FormLine>
            <FormLine title={t('Debugging')}>
                <button class='btn btn-secondary' onClick={() => tab.hostWindow.openDevTools()}>
                    <i class='fas fa-bug' />
                    <span>{t('Open DevTools')}</span>
                </button>
            </FormLine>
        </Show>

        <h3>{t('Accessibility')}</h3>
        <FormLine title={t('Enable animations')}>
            <Toggle checked={!!store().accessibility.animations} onChange={v => {
                store().accessibility.animations = v
                tab.saveConfiguration()
            }} />
        </FormLine>
        <FormLine title={t('Minimum contrast ratio')}>
            <input
                class='form-control'
                type='number'
                min='1'
                max='21'
                step='0.5'
                value={store().terminal.minimumContrastRatio}
                onInput={e => {
                    const v = numberValue(e.currentTarget)
                    if (v !== null) {
                        store().terminal.minimumContrastRatio = v
                        tab.config.save()
                    }
                }}
            />
        </FormLine>
    </div>
}

/** The "Config file" page: raw YAML editor with the defaults beside it */
export function ConfigFileEditor (props: { tab: SettingsTabComponent }): JSX.Element {
    const t = useTranslate()
    const tab = props.tab
    const [content, setContent] = createSignal(untrack(() => tab.readConfigFile()))
    const [showDefaults, setShowDefaults] = createSignal(false)
    const valid = () => isValidYAML(content())
    // Was `onConfigChange` in the Angular constructor: reload when the config changes on disk or in the UI
    useSubscription(tab.config.changed$, () => setContent(tab.readConfigFile()))

    return <div class='d-flex flex-column w-100 h-100'>
        <div class='h-100 d-flex'>
            <div class='w-100 d-flex flex-column'>
                <h3>{t('Config file')}</h3>
                <textarea
                    class='form-control h-100'
                    data-testid='config-file'
                    value={content()}
                    onInput={e => setContent(e.currentTarget.value)}
                />
            </div>
            <Show when={showDefaults()}>
                <div class='w-100 d-flex flex-column'>
                    <h3>{t('Defaults')}</h3>
                    <textarea class='form-control h-100' value={tab.configDefaults} readonly />
                </div>
            </Show>
        </div>
        <div class='mt-3 d-flex'>
            <Show when={valid()} fallback={
                <button class='btn btn-primary' disabled>
                    <i class='fas fa-exclamation-triangle me-2' />
                    <span>{t('Invalid syntax')}</span>
                </button>
            }>
                <button class='btn btn-primary' data-testid='save-config-file' onClick={() => tab.saveConfigFile(content())}>
                    <i class='fas fa-check me-2' />
                    <span>{t('Save and apply')}</span>
                </button>
            </Show>
            <button class='btn btn-secondary ms-auto' onClick={() => setShowDefaults(!showDefaults())}>{t('Show defaults')}</button>
            <Show when={tab.platform.getConfigPath()}>
                <button class='btn btn-secondary ms-3' onClick={() => tab.showConfigFile()}>
                    <i class='fas fa-external-link-square-alt me-2' />
                    <span>{t('Show config file')}</span>
                </button>
            </Show>
        </div>
    </div>
}
