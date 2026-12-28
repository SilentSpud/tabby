import { For, Show, createSignal, untrack } from 'solid-js'
import { dynamic } from '@solidjs/web'
import type { JSX } from '@solidjs/web'
import {
    Backend, Button, List, ListButton, NativeSelect, NumberInput, Platform, Tabs, TabsContent, TabsList, TabsTrigger, Toggle, iconClass, useTranslate,
    useInjector, useSubscription, type TabViewProps,
    CodeEditor, ModalService, NotificationsService, confirmDiff, useService,
} from 'tabby-core'
import { importElectronConfig } from './electronImportModal.component'
import type { SettingsTabProvider } from '../api'
import type { SettingsTabComponent } from './settingsTab.component'
import { isValidYAML } from './settingsTab.component'
import { ConfigToggle, FormLine, SettingsHeading } from './settingsForm'
import { LinkConfirmationSettings } from './linkConfirmationSettings.component'
import './settingsTab.component.css'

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

function LinkRow (props: { icon: string, title: string, description: string, onClick: () => void }): JSX.Element {
    return <ListButton class='tw:gap-3 tw:py-2.5 tw:leading-tight' onClick={props.onClick}>
        <i class={['nf nf-fw', props.icon]} />
        <div>
            <div>{props.title}</div>
            <small class='tw:text-muted-foreground'>{props.description}</small>
        </div>
    </ListButton>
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
                    <h1 class='tabby-title'>Tabby<sup>β</sup></h1>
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
                <List class='tw:mb-12'>
                    <LinkRow icon='nf-fa-bug' title={t('Report a problem')} description={t('Generate a pre-filled GitHub issue')}
                        onClick={() => tab.homeBase.reportBug()} />
                    <LinkRow icon='nf-fa-github' title='GitHub' description={t('Source code')}
                        onClick={() => tab.homeBase.openGitHub()} />
                    <LinkRow icon='nf-fa-book' title={t('What\'s new')} description={t('Show release notes')}
                        onClick={() => tab.showReleaseNotes()} />
                </List>
            </div>
        </div>

        <SettingsHeading>{t('Application settings')}</SettingsHeading>
        <FormLine title={t('Language')}>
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
        </FormLine>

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
            <ConfigToggle title={t('Automatic Updates')} description={t('Enable automatic installation of updates when they become available.')}
                path='enableAutomaticUpdates' save={() => tab.saveConfiguration()} />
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
        <ConfigToggle title={t('Enable animations')} path='accessibility.animations' save={() => tab.saveConfiguration()} />
        <FormLine title={t('Minimum contrast ratio')}>
            <NumberInput
                class='tw:w-1/3 tw:min-w-32 tw:flex-none'
                min={1}
                max={21}
                step={0.5}
                aria-label={t('Minimum contrast ratio')}
                value={store().terminal.minimumContrastRatio}
                onChange={v => {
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
    const modals = useService(ModalService)
    const notifications = useService(NotificationsService)
    const [saved, setSaved] = createSignal(untrack(() => tab.readConfigFile()))
    const [content, setContent] = createSignal(untrack(saved))
    /** The text the edits started from; `saved` moves on with the config while they are kept */
    let loaded = untrack(saved)
    const [showDefaults, setShowDefaults] = createSignal(false)
    const [saving, setSaving] = createSignal(false)
    const injector = useInjector()
    const electronImportAvailable = !!injector.get(Backend).config.readElectron
    const valid = () => isValidYAML(content())
    const dirty = () => content() !== saved()
    // Reload when the config changes on disk or in the UI, unless there are edits to keep
    useSubscription(tab.config.changed$, () => {
        const next = tab.readConfigFile()
        if (!dirty() || content() === next) {
            setContent(next)
            loaded = next
        }
        setSaved(next)
    })

    const save = async () => {
        const edited = content()
        if (saving()) {
            return
        }
        if (edited === saved()) {
            notifications.notice(t('There are no changes to save'))
            return
        }
        if (!isValidYAML(edited)) {
            notifications.error(t('Invalid syntax'))
            return
        }
        setSaving(true)
        try {
            if (await confirmDiff(modals, { title: t('Save the config file?'), original: saved(), modified: edited, language: 'yaml' })) {
                const before = loaded
                await tab.saveConfigFile(edited, before)
                // The vault may differ from the one in the text
                const next = tab.readConfigFile()
                if (content() === edited) {
                    setContent(next)
                    loaded = next
                } else if (loaded === before) {
                    // Typed on while saving: the edits so far are in place
                    loaded = edited
                }
                setSaved(next)
            }
        } finally {
            setSaving(false)
        }
    }

    return <div class='tw:flex tw:flex-col tw:w-full tw:h-full'>
        <div class='tw:h-full tw:flex tw:min-h-0 tw:gap-4'>
            <div class='tw:w-full tw:flex tw:flex-col'>
                <SettingsHeading>{t('Config file')}</SettingsHeading>
                <CodeEditor
                    class='tw:grow'
                    data-testid='config-file'
                    language='yaml'
                    value={content()}
                    onChange={setContent}
                    onSave={() => void save()}
                />
            </div>
            <Show when={showDefaults()}>
                <div class='tw:w-full tw:flex tw:flex-col'>
                    <SettingsHeading>{t('Defaults')}</SettingsHeading>
                    <CodeEditor class='tw:grow' language='yaml' value={tab.configDefaults} readOnly />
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
                {/* A disabled button takes no pointer events, so the click lands here and explains why */}
                <span data-testid='save-config-file-wrapper' onClick={() => {
                    if (!dirty()) {
                        void save()
                    }
                }}>
                    <Button data-testid='save-config-file' disabled={!dirty() || saving()} onClick={() => void save()}>
                        <i class='nf nf-fa-check' />
                        <span>{t('Save and apply')}</span>
                    </Button>
                </span>
            </Show>
            <Show when={electronImportAvailable}>
                <Button variant='secondary' class='tw:ms-4' onClick={() => void importElectronConfig(injector)}>
                    <i class='nf nf-fa-file_import' />
                    <span>{t('Import from Tabby (Electron)...')}</span>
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
