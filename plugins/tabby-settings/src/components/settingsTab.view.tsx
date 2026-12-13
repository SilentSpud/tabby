import { For, Show, createSignal, untrack } from 'solid-js'
import { dynamic } from '@solidjs/web'
import type { JSX } from '@solidjs/web'
import { Nav, Platform, Toggle, iconClass, useTranslate, useSubscription, type TabViewProps } from 'tabby-core'
import type { SettingsTabProvider } from '../api'
import type { SettingsTabComponent } from './settingsTab.component'
import { isValidYAML } from './settingsTab.component'
import { FormLine, numberValue } from './settingsForm'
import { LinkConfirmationSettings } from './linkConfirmationSettings.component'
import './settingsTab.component.scss'

/** Renders a provider's page (was `SettingsTabBodyComponent` + `ComponentFactoryResolver`) */
export function SettingsTabBody (props: { provider: SettingsTabProvider }): JSX.Element {
    const Page = dynamic(() => props.provider.getComponentType() ?? undefined)
    return <div class='settings-tab-body'>
        <Page />
    </div>
}

function providerIcon (icon: string|undefined): string {
    return iconClass(icon?.startsWith('nf-') ? icon : `fa-${icon || 'puzzle-piece'}`)
}

function ProviderLink (props: { provider: SettingsTabProvider }): JSX.Element {
    const t = useTranslate()
    return <Nav.Link value={props.provider.id} class='d-flex align-items-center' draggable={false}>
        <i class={['nf-fw me-2', providerIcon(props.provider.icon)]} />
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
                    <i class='nf nf-fw nf-fa-window_maximize me-2' />
                    <span>{t('Application')}</span>
                </Nav.Link>
                <For each={prioritized}>{provider => <ProviderLink provider={provider} />}</For>
                <div class='mb-3' />
                <For each={others}>{provider => <ProviderLink provider={provider} />}</For>
                <Nav.Link value='config-file' class='d-flex align-items-center' draggable={false}>
                    <i class='nf nf-fw nf-fa-code me-2' />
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
function ApplicationSettings (props: { tab: SettingsTabComponent }): JSX.Element {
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
                            <i class={['nf nf-fa-arrows_rotate', { 'nf-spin': tab.checkingForUpdate }]} />
                            <span>{t('Check for updates')}</span>
                        </button>
                    </Show>
                    <Show when={tab.updateAvailable}>
                        <button class='btn btn-info mt-3 mb-2' onClick={() => tab.updater.update()}>
                            <i class='nf nf-fa-arrows_rotate' />
                            <span>{t('Update')}</span>
                        </button>
                    </Show>
                </div>
            </div>

            <div class='col-12 col-md-6'>
                <div class='list-group list-group-light mb-5'>
                    <button class='list-group-item list-group-item-action link-card' onClick={() => tab.homeBase.reportBug()}>
                        <i class='nf nf-fw nf-fa-bug' />
                        <div>
                            <div>{t('Report a problem')}</div>
                            <small class='text-muted'>{t('Generate a pre-filled GitHub issue')}</small>
                        </div>
                    </button>
                    <button class='list-group-item list-group-item-action link-card' onClick={() => tab.homeBase.openGitHub()}>
                        <i class='nf nf-fw nf-fa-github' />
                        <div>
                            <div>GitHub</div>
                            <small class='text-muted'>{t('Source code')}</small>
                        </div>
                    </button>
                    <button class='list-group-item list-group-item-action link-card' onClick={() => tab.showReleaseNotes()}>
                        <i class='nf nf-fw nf-fa-book' />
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

        <Show when={tab.cliCommand}>{status =>
            <FormLine
                title={t('\'tabby\' command in PATH')}
                description={status().conflict
                    ? t('{link} already exists and points elsewhere; enabling replaces it', { link: status().link })
                    : status().installed && !status().onPath
                        ? t('Add {folder} to PATH to use it', { folder: status().link.replace(/\/[^/]*$/, '') })
                        : t('Lets you run "tabby ." in a terminal ({link})', { link: status().link })}
            >
                <Toggle checked={status().installed} onChange={() => tab.toggleCLICommand()} />
            </FormLine>
        }</Show>

        <Show when={notWeb()}>
            <FormLine title={t('Automatic Updates')} description={t('Enable automatic installation of updates when they become available.')}>
                <Toggle checked={!!store().enableAutomaticUpdates} onChange={v => {
                    store().enableAutomaticUpdates = v
                    tab.saveConfiguration()
                }} />
            </FormLine>
            <FormLine title={t('Debugging')}>
                <button class='btn btn-secondary' onClick={() => tab.hostWindow.openDevTools()}>
                    <i class='nf nf-fa-bug' />
                    <span>{t('Open DevTools')}</span>
                </button>
            </FormLine>
        </Show>

        <Show when={notWeb()}>
            <LinkConfirmationSettings />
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
function ConfigFileEditor (props: { tab: SettingsTabComponent }): JSX.Element {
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
                    <i class='nf nf-fa-triangle_exclamation me-2' />
                    <span>{t('Invalid syntax')}</span>
                </button>
            }>
                <button class='btn btn-primary' data-testid='save-config-file' onClick={() => tab.saveConfigFile(content())}>
                    <i class='nf nf-fa-check me-2' />
                    <span>{t('Save and apply')}</span>
                </button>
            </Show>
            <button class='btn btn-secondary ms-auto' onClick={() => setShowDefaults(!showDefaults())}>{t('Show defaults')}</button>
            <Show when={tab.platform.getConfigPath()}>
                <button class='btn btn-secondary ms-3' onClick={() => tab.showConfigFile()}>
                    <i class='nf nf-fa-square_up_right me-2' />
                    <span>{t('Show config file')}</span>
                </button>
            </Show>
        </div>
    </div>
}
