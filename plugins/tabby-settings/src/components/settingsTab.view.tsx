import { For, Show, createSignal, untrack } from 'solid-js'
import { dynamic } from '@solidjs/web'
import type { JSX } from '@solidjs/web'
import {
    Button, Card, Input, NativeSelect, Platform, Tabs, TabsContent, TabsList, TabsTrigger, Textarea, Toggle, iconClass, useTranslate,
    useSubscription, type TabViewProps,
} from 'tabby-core'
import type { SettingsTabProvider } from '../api'
import type { SettingsTabComponent } from './settingsTab.component'
import { isValidYAML } from './settingsTab.component'
import { FormLine, SettingsHeading, numberValue } from './settingsForm'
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
    return <TabsTrigger value={props.provider.id} draggable={false}>
        <i class={['nf-fw', providerIcon(props.provider.icon)]} />
        <span>{t(props.provider.title)}</span>
    </TabsTrigger>
}

/** View of [[SettingsTabComponent]] */
export function SettingsTabView (props: TabViewProps<SettingsTabComponent>): JSX.Element {
    const t = useTranslate()
    const tab = props.tab
    const prioritized = tab.settingsProviders.filter(x => x.prioritized)
    const others = tab.settingsProviders.filter(x => !x.prioritized)

    return <div class={['settings-tab', { 'pad-window-controls': tab.padWindowControls }]}>
        <Tabs value={tab.activeTab} onChange={v => { tab.activeTab = v }} orientation='vertical' class='settings-content tw:gap-0'>
            <TabsList class='settings-nav'>
                <TabsTrigger value='application' draggable={false}>
                    <i class='nf nf-fw nf-fa-window_maximize' />
                    <span>{t('Application')}</span>
                </TabsTrigger>
                <For each={prioritized}>{provider => <ProviderLink provider={provider} />}</For>
                <div class='tw:mb-4' />
                <For each={others}>{provider => <ProviderLink provider={provider} />}</For>
                <TabsTrigger value='config-file' draggable={false}>
                    <i class='nf nf-fw nf-fa-code' />
                    <span>{t('Config file')}</span>
                </TabsTrigger>
            </TabsList>

            <div class='settings-panes'>
                <TabsContent value='application' class='settings-pane'>
                    <ApplicationSettings tab={tab} />
                </TabsContent>
                <For each={tab.settingsProviders}>{provider =>
                    <TabsContent value={provider.id} class='settings-pane'>
                        <SettingsTabBody provider={provider} />
                    </TabsContent>
                }</For>
                <TabsContent value='config-file' class='settings-pane config-file-pane'>
                    <ConfigFileEditor tab={tab} />
                </TabsContent>
            </div>
        </Tabs>

        <Show when={tab.config.restartRequested}>
            <Button variant='warning' class='restart-button' onClick={() => tab.restartApp()}>
                {t('Restart the app to apply changes')}
            </Button>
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
        <div class='tw:grid tw:grid-cols-12 tw:gap-x-6'>
            <div class='tw:col-span-12 tw:md:col-span-6'>
                <div class='logo-area'>
                    <div class='tabby-logo tw:mt-4' />
                    <h1 class='tabby-title'>Tabby<sup>α</sup></h1>
                    <div class='tw:text-muted-foreground'>{tab.homeBase.appVersion}</div>

                    <Show when={!tab.updateAvailable && notWeb()}>
                        <Button variant='secondary' class='tw:mt-4 tw:mb-2' disabled={tab.checkingForUpdate} onClick={() => tab.checkForUpdates()}>
                            <i class={['nf nf-fa-arrows_rotate', { 'nf-spin': tab.checkingForUpdate }]} />
                            <span>{t('Check for updates')}</span>
                        </Button>
                    </Show>
                    <Show when={tab.updateAvailable}>
                        <Button variant='info' class='tw:mt-4 tw:mb-2' onClick={() => tab.updater.update()}>
                            <i class='nf nf-fa-arrows_rotate' />
                            <span>{t('Update')}</span>
                        </Button>
                    </Show>
                </div>
            </div>

            <div class='tw:col-span-12 tw:md:col-span-6'>
                <Card class='tw:flex tw:flex-col tw:p-1.5 tw:mb-12'>
                    <button class='link-card tw:flex tw:items-center tw:gap-3 tw:w-full tw:rounded-md tw:border-0 tw:bg-transparent tw:px-3 tw:py-2.5 tw:text-left tw:text-foreground tw:cursor-pointer tw:hover:bg-accent' onClick={() => tab.homeBase.reportBug()}>
                        <i class='nf nf-fw nf-fa-bug' />
                        <div>
                            <div>{t('Report a problem')}</div>
                            <small class='tw:text-muted-foreground'>{t('Generate a pre-filled GitHub issue')}</small>
                        </div>
                    </button>
                    <button class='link-card tw:flex tw:items-center tw:gap-3 tw:w-full tw:rounded-md tw:border-0 tw:bg-transparent tw:px-3 tw:py-2.5 tw:text-left tw:text-foreground tw:cursor-pointer tw:hover:bg-accent' onClick={() => tab.homeBase.openGitHub()}>
                        <i class='nf nf-fw nf-fa-github' />
                        <div>
                            <div>GitHub</div>
                            <small class='tw:text-muted-foreground'>{t('Source code')}</small>
                        </div>
                    </button>
                    <button class='link-card tw:flex tw:items-center tw:gap-3 tw:w-full tw:rounded-md tw:border-0 tw:bg-transparent tw:px-3 tw:py-2.5 tw:text-left tw:text-foreground tw:cursor-pointer tw:hover:bg-accent' onClick={() => tab.showReleaseNotes()}>
                        <i class='nf nf-fw nf-fa-book' />
                        <div>
                            <div>{t('What\'s new')}</div>
                            <small class='tw:text-muted-foreground'>{t('Show release notes')}</small>
                        </div>
                    </button>
                </Card>
            </div>
        </div>

        <SettingsHeading>{t('Application settings')}</SettingsHeading>
        <div class='form-line'>
            <div class='header'>
                <div class='title'>{t('Language')}</div>
            </div>
            <NativeSelect data-testid='language' onChange={e => {
                const index = e.currentTarget.selectedIndex
                store().language = index === 0 ? null : tab.allLanguages[index - 1].code
                tab.saveConfiguration(true)
            }}>
                <option selected={!store().language}>{t('Automatic')}</option>
                <For each={tab.allLanguages}>{lang =>
                    <option value={lang.code} selected={store().language === lang.code}>{lang.name}</option>
                }</For>
            </NativeSelect>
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
                <Button variant='secondary' onClick={() => tab.hostWindow.openDevTools()}>
                    <i class='nf nf-fa-bug' />
                    <span>{t('Open DevTools')}</span>
                </Button>
            </FormLine>
        </Show>

        <Show when={notWeb()}>
            <LinkConfirmationSettings />
        </Show>

        <SettingsHeading>{t('Accessibility')}</SettingsHeading>
        <FormLine title={t('Enable animations')}>
            <Toggle checked={!!store().accessibility.animations} onChange={v => {
                store().accessibility.animations = v
                tab.saveConfiguration()
            }} />
        </FormLine>
        <FormLine title={t('Minimum contrast ratio')}>
            <Input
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

    return <div class='tw:flex tw:flex-col tw:w-full tw:h-full'>
        <div class='tw:h-full tw:flex'>
            <div class='tw:w-full tw:flex tw:flex-col'>
                <SettingsHeading>{t('Config file')}</SettingsHeading>
                <Textarea
                    class='tw:h-full'
                    data-testid='config-file'
                    value={content()}
                    onInput={e => setContent(e.currentTarget.value)}
                />
            </div>
            <Show when={showDefaults()}>
                <div class='tw:w-full tw:flex tw:flex-col'>
                    <SettingsHeading>{t('Defaults')}</SettingsHeading>
                    <Textarea class='tw:h-full' value={tab.configDefaults} readonly />
                </div>
            </Show>
        </div>
        <div class='tw:mt-4 tw:flex'>
            <Show when={valid()} fallback={
                <Button disabled>
                    <i class='nf nf-fa-triangle_exclamation' />
                    <span>{t('Invalid syntax')}</span>
                </Button>
            }>
                <Button data-testid='save-config-file' onClick={() => tab.saveConfigFile(content())}>
                    <i class='nf nf-fa-check' />
                    <span>{t('Save and apply')}</span>
                </Button>
            </Show>
            <Button variant='secondary' class='tw:ms-auto' onClick={() => setShowDefaults(!showDefaults())}>{t('Show defaults')}</Button>
            <Show when={tab.platform.getConfigPath()}>
                <Button variant='secondary' class='tw:ms-4' onClick={() => tab.showConfigFile()}>
                    <i class='nf nf-fa-square_up_right' />
                    <span>{t('Show config file')}</span>
                </Button>
            </Show>
        </div>
    </div>
}
