/**
 * tabby-core: services, the tab model and the Solid UI layer, as a
 * `definePlugin()` module (was the Angular `AppModule`).
 */
import { lastValueFrom } from 'rxjs'
import { definePlugin, Injector, type Provider } from './di'
import { ROOT_COMPONENT, TranslateService } from './ui'

import {
    Theme, CLIHandler, TabRecoveryProvider, HotkeyProvider, ConfigProvider, PlatformService, FileProvider,
    ProfilesService, ProfileProvider, QuickConnectProfileProvider, Profile, SelectorOption, SelectorService,
    CommandProvider, PartialProfileGroup, ProfileGroup, HostWindowService,
} from './api'
import { SplitTabRecoveryProvider } from './components/splitTab.component'
import { WelcomeTabComponent } from './components/welcomeTab.component'
import { AppRoot } from './components/appRoot.component.tsx'

import { AppService } from './services/app.service'
import { ConfigService } from './services/config.service'
import { VaultFileProvider } from './services/vault.service'
import { HotkeysService } from './services/hotkeys.service'
import { LocaleService } from './services/locale.service'
import { COMMAND_PALETTE, CommandService } from './services/commands.service'
import { CommandPaletteService } from './services/commandPalette.service'
import { ThemesService } from './services/themes.service'
import { ProfileReconnectService } from './services/profileReconnect.service'
import { LogService } from './services/log.service'

import { NewTheme } from './theme'
import { CoreConfigProvider } from './config'
import { AppHotkeyProvider } from './hotkeys'
import { LastCLIHandler, ProfileCLIHandler } from './cli'
import { SplitLayoutProfilesService } from './profiles'
import { CoreCommandProvider, TaskCompletionCommandProvider } from './commands'

// The plugin API: every name a plugin can import from 'tabby-core'
export {
    InjectionToken, forwardRef, resolveForwardRef, Injectable, Inject, Optional, Self, SkipSelf, Host, InjectFlags,
    Injector, inject, runInInjectionContext, getCurrentInjector, NoProviderError, CyclicDependencyError,
    THROW_IF_NOT_FOUND, definePlugin, isPluginDefinition, bootstrapPlugins, PluginRegistry, PluginBootstrapError,
    PLUGINS, InjectorProvider, useInjector, useService, useServices,
} from './di'
export type {
    Type, AbstractType, ProviderToken, InjectionTokenOptions, InjectableOptions, InjectOptions, Provider,
    StaticProvider, ClassProvider, ValueProvider, FactoryProvider, ExistingProvider, ConstructorProvider,
    InjectorCreateOptions, PluginDefinition, BootstrapPluginsOptions, BootstrappedApp, InjectorProviderProps,
} from './di'
export {
    ModalService, ModalHost, useActiveModal, ModalDismissReasons, ModalHeader, ModalTitle, ModalBody, ModalFooter,
    ModalCloseButton, Dropdown, ComboInput, Nav, Accordion, tooltip, tooltipDefaults, Typeahead, Checkbox, Toggle,
    ColorPicker, DEFAULT_PALETTE, autofocus, alwaysVisibleTypeahead, fastHtmlBind, dropZone, infiniteScroll, listen,
    dropList, draggable, dragState, moveItemInArray, transferArrayItem, copyArrayItem, Toaster, showContextMenu,
    closeContextMenu, useTranslate, formatDate, ALL_LANGUAGES, _, formatFileSize, useObservable, useSubscription,
    useTicker, attachFloating, ROOT_COMPONENT, AppShell, HotkeyKbd, KeystrokeKbd, splitKeystroke, cn, Button,
    buttonVariants, Input, Textarea, Label, inputClass, Select, NativeSelect, Card, CardHeader, CardTitle,
    CardDescription, CardContent, CardFooter, Badge, badgeVariants, Separator, ToggleGroup, Tabs, TabsList,
    TabsTrigger, TabsContent, Alert, alertVariants, List, ListItem, ListButton, listItemClass, Progress, InputGroup,
    InputGroupText, ContextMenu, ContextMenuTrigger, ContextMenuContent, ContextMenuItem, ContextMenuCheckboxItem,
    ContextMenuSub, ContextMenuSubTrigger, ContextMenuSubContent, ContextMenuSeparator, ContextMenuLabel,
    ContextMenuShortcut, ContextMenuGroup, ContextMenuEntries, PointContextMenu, Resizable, ResizablePanel,
    ResizableHandle, createResizableController, Tree, TreeItem, TreeItemLabel, TreeItemIndicator, TreeGroup, Slider,
    NumberInput, PasswordInput, Kbd, KbdGroup, Collapsible, CollapsibleTrigger, CollapsibleContent,
    CollapsibleChevron, createCollapsibleController, Popover, PopoverTrigger, PopoverContent, PopoverTitle,
    PopoverDescription, PopoverClose, PointPopover, createPopoverController, AlertDialog, AlertDialogTrigger,
    AlertDialogContent, AlertDialogHeader, AlertDialogFooter, AlertDialogTitle, AlertDialogDescription,
    AlertDialogAction, AlertDialogCancel, ConfirmDialog, createAlertDialogController, CommandMenu, CommandInput,
    CommandList, CommandEmpty, CommandGroup, CommandGroupLabel, CommandItem, CommandShortcut, CommandSeparator,
    createCommandController,
} from './ui'
export type {
    ModalOptions, ModalRef, ActiveModal, ComboInputProps, ComboInputOption, DropdownProps, DropdownToggleProps,
    DropdownItemProps, DropdownMenuProps, NavProps, NavLinkProps, NavContentProps, NavListProps, AccordionProps,
    TooltipOptions, TypeaheadProps, TypeaheadSearch, CheckboxProps, ToggleProps, ColorPickerProps, AutofocusOptions,
    DropEvent, DropListOptions, DraggableOptions, DropListRef, DragState, Orientation, TranslationTable,
    TranslationLoader, TranslateParams, LangChangeEvent, Placement, FloatingOptions, HotkeyKbdProps,
    KeystrokeKbdProps, ButtonProps, InputProps, TextareaProps, LabelProps, SelectProps, SelectOption,
    NativeSelectProps, BadgeProps, ToggleGroupProps, ToggleGroupOption, TabsProps, TabsTriggerProps,
    TabsContentProps, AlertProps, ListProps, ListItemProps, ListButtonProps, ProgressProps, InputGroupProps,
    InputGroupTextProps, ContextMenuItemProps, ContextMenuCheckboxItemProps, ContextMenuEntry,
    PointContextMenuProps, ResizableProps, ResizablePanelProps, ResizableHandleProps, ResizableController,
    TreeProps, TreeItemProps, TreeItemLabelProps, TreeItemIndicatorProps, TreeGroupProps, SliderProps,
    NumberInputProps, PasswordInputProps, KbdProps, CollapsibleProps, CollapsibleTriggerProps,
    CollapsibleContentProps, CollapsibleController, PopoverProps, PopoverTriggerProps, PopoverContentProps,
    PopoverTitleProps, PopoverDescriptionProps, PopoverCloseProps, PointPopoverProps, PopoverController,
    AlertDialogProps, AlertDialogTriggerProps, AlertDialogContentProps, AlertDialogTitleProps,
    AlertDialogDescriptionProps, AlertDialogActionProps, ConfirmDialogProps, AlertDialogController,
    CommandMenuProps, CommandInputProps, CommandListProps, CommandEmptyProps, CommandGroupProps,
    CommandGroupLabelProps, CommandItemProps, CommandShortcutProps, CommandSeparatorProps, CommandController,
} from './ui'
export {
    BaseComponent, SubscriptionContainer, BaseTabComponent, canCloseTabs, SplitTabComponent, SplitContainer,
    SplitTabRecoveryProvider, TabRecoveryProvider, ToolbarButtonProvider, ConfigProvider, serializeConfig,
    HotkeyProvider, Theme, TabContextMenuItemProvider, CLIHandler, PlatformService, FileDownload, FileUpload,
    FileTransfer, HTMLFileUpload, DirectoryUpload, DirectoryDownload, BOOTSTRAP_DATA, HostWindowService,
    effectiveFrame, HostAppService, Platform, FileProvider, ProfileProvider, ConnectableProfileProvider,
    QuickConnectProfileProvider, SETTINGS_TAB, parseQuickConnectTarget, QuickConnectModal, PromptModal,
    PromptModalComponent, SelectorModal, PathInput, CodeEditor, CodeDiffEditor, DiffConfirmModal, confirmDiff,
    ProfileIcon, APP_ROOT_SLOT, AppChromeService, Command, CommandLocation, CommandProvider, AppService,
    ConfigService, configMerge, ConfigProxy, DockingService, Screen, Logger, ConsoleLogger, LogService,
    HomeBaseService, HotkeysService, altKeyName, metaKeyName, NotificationsService, LinkConfirmationService,
    LINK_ACTIONS, ThemesService, ProfilesService, ProfileReconnectService, SelectorService, TabRecoveryService,
    TabTransferService, TabsService, UpdaterService, VaultService, VAULT_SECRET_TYPE_FILE,
    VAULT_SECRET_TYPE_GENERIC, VAULT_SECRET_TYPE_TOTP, VAULT_SECRET_TYPE_SSH_OTP, VaultDecryptionError,
    describeVaultSecret, FileProvidersService, LocaleService, CommandService, CommandPaletteService,
    COMMAND_PALETTE_COMMAND_ID, TranslateService, WIN_BUILD_CONPTY_SUPPORTED, WIN_BUILD_CONPTY_STABLE,
    WIN_BUILD_BUNDLED_CONPTY_SUPPORTED, WIN_BUILD_CONPTY_REFLOW_SUPPORTED, WIN_BUILD_WSL_EXE_DISTRO_FLAG,
    WIN_BUILD_WSL_EXE_CD_FLAG, WIN_BUILD_FLUENT_BG_SUPPORTED, WIN_BUILD_MICA_SUPPORTED, getWindows10Build,
    isWindowsBuild, getCSSFontFamily, wrapPromise, deepEqual, ResettableTimeout, TAB_COLORS, serializeFunction,
    UTF8Splitter, Backend, BackendError, BackendNotSupportedError, fetchHttpAPI, stringToBytes, bytesToString,
    toBytes, asPlainBytes, concatBytes, bytesEqual, indexOfBytes, includesBytes, replaceBytes, bytesToHex,
    hexToBytes, bytesToBase64, base64ToBytes, bytesToBinaryString, binaryStringToBytes, randomBytes, hostInfo,
    setHostInfo, normalizeHostPlatform, posixPath, win32Path, hostPath, resolveInsideBase, Version, EventEmitter,
} from './api'
export type {
    TabCloseContext, TabCloseResult, BaseTabProcess, GetRecoveryTokenOptions, TabProgress, TabStatus, TabView,
    TabViewProps, TabHostView, SplitDirection, SplitOrientation, ResizeDirection, SplitSpannerInfo,
    SplitDropZoneInfo, SplitPaneGeometry, RecoveryToken, TabTransfer, TabTransferTarget, IncomingTabTransfer,
    TabTransferResult, ToolbarButton, IToolbarButton, HotkeyDescription, Hotkey, IHotkeyDescription,
    TerminalColorScheme, SelectorOption, CLIEvent, ClipboardContent, MessageBoxResult, MessageBoxOptions,
    FileUploadOptions, PlatformTheme, CLICommandStatus, FileFilter, PickFileOptions, MenuItemOptions, BootstrapData,
    PluginInfo, WindowButton, WindowButtonRect, WindowButtonState, Profile, ConnectableProfile, PartialProfile,
    ProfileSettingsComponent, ProfileSettingsProps, ProfileGroup, PartialProfileGroup, QuickConnectTarget,
    QuickConnectTargetError, QuickConnectTargetResult, QuickConnectModalProps, QuickConnectResolution,
    ViewComponent, PromptModalProps, PromptResult, SelectorModalProps, PathInputProps, CodeEditorProps,
    CodeDiffEditorProps, DiffConfirmModalProps, ProfileIconProps, AppRootSlot, WindowCorner, CommandContext,
    ProxifiedConfig, FullyDefined, KeyEventData, KeyName, Keystroke, LinkAction, LinkConfirmation, NewTabParameters,
    TabComponentType, Vault, VaultSecret, VaultFileSecret, StoredVault, StoredVaultV1, StoredVaultV2,
    VaultSecretKey, CommandPaletteItem, CommandPaletteItemKind, BackendStream, StreamEvent, StreamExitEvent,
    StreamErrorEvent, StreamClosedEvent, StreamCwdEvent, StreamCustomEvent, PtySpawnOptions, PtyStream,
    ChildProcessInfo, TcpConnectOptions, TcpListenOptions, TcpConnection, PendingTcpConnection, TcpListener,
    WebSocketConnectOptions, WebSocketClose, WebSocketConnection, SerialPortInfo, SerialParity, SerialOpenOptions,
    StreamsAPI, ConfigAPI, KeychainAPI, VaultBiometricMethod, VaultBiometricStatus, VaultBiometricAPI, ConptyStatus,
    ConptyProgress, ConptyAPI, OSPlatform, OSInfo, AppInfo, DetectedShell, EnvVarsOptions, SystemAPI, FileStat,
    DirEntry, ReadFileOptions, WriteFileOptions, MkdirOptions, FsAPI, SpawnDetachedOptions, ProcessAPI,
    InstalledPluginInfo, PluginSearchResult, PluginsAPI, HttpRequestOptions, HttpResponse, HttpAPI, HostInfo,
    HostOSPlatform, PathFlavor,
} from './api'
export { AppHotkeyProvider }
export { WelcomeTabComponent }
export { AppRoot }
export { TabBody } from './components/tabBody.component.tsx'
export type { TabBodyProps } from './components/tabBody.component.tsx'
export { TabHeader, TAB_DRAG_GROUP, buildTabHeaderMenu } from './components/tabHeader.component'
export type { TabHeaderProps } from './components/tabHeader.component'
export { TitleBar } from './components/titleBar.component'
export type { TitleBarProps } from './components/titleBar.component'
export { WindowControls, maximizeOnDoubleClick, inTauri } from './components/windowControls.component'
export { StartPage } from './components/startPage.component'
export { SafeModeModal } from './components/safeModeModal.component'
export { ConfirmModal, showConfirmModal } from './components/confirmModal.component'
export type { ConfirmModalProps, ConfirmModalResult } from './components/confirmModal.component'
export type { SafeModeModalProps } from './components/safeModeModal.component'
export { TransfersMenu } from './components/transfersMenu.component'
export type { TransfersMenuProps } from './components/transfersMenu.component'
export { SplitTabView } from './components/splitTab.view'
export { WelcomeTabView } from './components/welcomeTab.view'
export { RenameTabModal } from './components/renameTabModal.component.tsx'
export { UnlockVaultModal } from './components/unlockVaultModal.component.tsx'
export type { UnlockVaultResult } from './components/unlockVaultModal.component.tsx'
export { iconClass, fontAwesomeToNerdFont, nerdFontNameForFontAwesome, loadNerdFontGlyphs, NERD_FONT_SETS, NERD_FONT_FAMILY, NERD_FONT_MONO_FAMILY } from './icons'
export type { NerdFontGlyph } from './icons'
export { IconPicker, IconPickerModal } from './components/iconPicker.component'
export type { IconPickerProps, IconPickerModalProps } from './components/iconPicker.component'

/**
 * The Solid UI layer on its own (modal host, toasts, i18n): no providers,
 * its services are `providedIn: 'root'`. Kept as a separate plugin for tests
 * and for the frontend's dev shell.
 */
export const coreUIPlugin = definePlugin({
    id: 'tabby-core-ui',
    providers: [],
})

const PROVIDERS: Provider[] = [
    { provide: HotkeyProvider, useClass: AppHotkeyProvider, multi: true },
    { provide: Theme, useClass: NewTheme, multi: true },
    { provide: ConfigProvider, useClass: CoreConfigProvider, multi: true },
    { provide: TabRecoveryProvider, useExisting: SplitTabRecoveryProvider, multi: true },
    { provide: CLIHandler, useClass: ProfileCLIHandler, multi: true },
    { provide: CLIHandler, useClass: LastCLIHandler, multi: true },
    { provide: FileProvider, useClass: VaultFileProvider, multi: true },
    { provide: ProfileProvider, useExisting: SplitLayoutProfilesService, multi: true },
    { provide: CommandProvider, useExisting: CoreCommandProvider, multi: true },
    { provide: COMMAND_PALETTE, useExisting: CommandPaletteService },
    { provide: CommandProvider, useExisting: TaskCompletionCommandProvider, multi: true },
    { provide: ROOT_COMPONENT, useValue: AppRoot },
]

/** Was `AppModule.showSelector()` */
async function showProfileSelector (injector: Injector, provider: ProfileProvider<Profile>): Promise<void> {
    const selector = injector.get(SelectorService)
    const profilesService = injector.get(ProfilesService)
    const translate = injector.get(TranslateService)
    if (selector.active) {
        return
    }
    const profiles = (await profilesService.getProfiles()).filter(x => !x.isTemplate && x.type === provider.id)
    const options: SelectorOption<void>[] = profiles.map(p => ({
        ...profilesService.selectorOptionForProfile(p),
        callback: () => profilesService.openNewTabForProfile(p),
    }))
    if (provider instanceof QuickConnectProfileProvider) {
        options.push({
            name: translate.instant('Quick connect'),
            freeInputPattern: translate.instant('Connect to "%s"...'),
            icon: 'nf nf-fa-arrow_right',
            description: `(${provider.name.toUpperCase()})`,
            callback: query => {
                const p = profilesService.quickConnectWith(provider, query)
                if (p) {
                    profilesService.openNewTabForProfile(p)
                }
            },
        })
    }
    await selector.show(translate.instant('Select profile'), options)
}

/** Was `AppModule.showGroupSelector()` */
async function showGroupSelector (injector: Injector, group: PartialProfileGroup<ProfileGroup>): Promise<void> {
    const selector = injector.get(SelectorService)
    const profilesService = injector.get(ProfilesService)
    if (selector.active) {
        return
    }
    const options: SelectorOption<void>[] = (group.profiles ?? []).map(p => ({
        ...profilesService.selectorOptionForProfile(p),
        callback: () => profilesService.openNewTabForProfile(p),
    }))
    await selector.show(injector.get(TranslateService).instant('Select profile'), options)
}

/**
 * Startup wiring that used to live in the `AppModule` constructor and in the
 * non-visual parts of `AppRootComponent`.
 */
function bootstrapCore (injector: Injector): void {
    const app = injector.get(AppService)
    const config = injector.get(ConfigService)
    const platform = injector.get(PlatformService)
    const hotkeys = injector.get(HotkeysService)
    // Eager: it runs the commands bound to hotkeys
    injector.get(CommandService)
    const profilesService = injector.get(ProfilesService)
    const hostWindow = injector.get(HostWindowService)
    const logger = injector.get(LogService).create('main')
    // Eagerly created as before: they react to config changes on their own
    injector.get(LocaleService)
    injector.get(ThemesService)

    const profileReconnect = injector.get(ProfileReconnectService)
    app.tabsRecovered$.subscribe(() => void profileReconnect.restore())

    logger.info('v', platform.getAppVersion())

    app.ready$.subscribe(() => {
        lastValueFrom(config.ready$).then(() => {
            if (config.store.enableWelcomeTab) {
                app.openNewTabRaw({ type: WelcomeTabComponent })
            }
        })
    })

    platform.setErrorHandler(err => {
        console.error('Unhandled exception:', err)
    })

    hotkeys.hotkey$.subscribe(async hotkey => {
        if (hotkey.startsWith('profile.')) {
            const id = hotkey.substring(hotkey.indexOf('.') + 1)
            const profiles = await profilesService.getProfiles()
            const profile = profiles.find(x => ProfilesService.getProfileHotkeyName(x) === id)
            if (profile) {
                profilesService.openNewTabForProfile(profile)
            }
        } else if (hotkey.startsWith('profile-selectors.')) {
            const id = hotkey.substring(hotkey.indexOf('.') + 1)
            const provider = profilesService.getProviders().find(x => x.id === id)
            if (provider) {
                showProfileSelector(injector, provider).catch(() => null)
            }
        } else if (hotkey.startsWith('group-selectors.')) {
            const id = hotkey.substring(hotkey.indexOf('.') + 1)
            const groups = await profilesService.getProfileGroups({ includeProfiles: true })
            const group = groups.find(x => x.id === id)
            if (group) {
                showGroupSelector(injector, group).catch(() => null)
            }
        } else if (hotkey.startsWith('tab-')) {
            const index = parseInt(hotkey.split('-')[1])
            if (index <= app.tabs.length) {
                app.selectTab(app.tabs[index - 1])
            }
        }
    })

    // Commit an in-progress MRU traversal when a modifier key is released
    hotkeys.keyEvent$.subscribe(event => {
        if (!(event instanceof KeyboardEvent) || event.type !== 'keyup') {
            return
        }
        if (['Control', 'Meta', 'Alt', 'Shift'].includes(event.key)) {
            app.commitMRUTraversal()
        }
    })

    hostWindow.windowCloseRequest$.subscribe(() => {
        app.closeWindow()
    })

    // The safe mode notice and the periodic update check (whose result shows
    // in the tab bar) are in AppRoot

    lastValueFrom(config.ready$).then(() => {
        app.emitReady()
    })

    // While the window is being resized, suppress the split-pane layout transition
    let resizeEndTimeout: any = null
    window.addEventListener('resize', () => {
        document.body.classList.add('resizing')
        if (resizeEndTimeout) {
            clearTimeout(resizeEndTimeout)
        }
        resizeEndTimeout = setTimeout(() => {
            document.body.classList.remove('resizing')
        }, 200)
    })
}

/**
 * The tabby-core plugin. A platform plugin (tabby-tauri, tabby-web) must
 * provide `PlatformService`, `HostAppService`, `HostWindowService`,
 * `LogService`, `UpdaterService`, `DockingService` and `Backend`.
 */
export const corePlugin = definePlugin({
    id: 'tabby-core',
    imports: [coreUIPlugin],
    providers: PROVIDERS,
    bootstrap: bootstrapCore,
})

export default corePlugin
