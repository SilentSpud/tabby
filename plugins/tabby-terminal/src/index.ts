/**
 * tabby-terminal: terminal tabs, sessions and their middleware, the xterm.js
 * frontend, terminal decorators and settings, as a `definePlugin()` module
 * (was the Angular `TerminalModule`).
 */
import corePlugin, { AppService, BOOTSTRAP_DATA, BaseTabComponent, type BootstrapData, ConfigService, ConfigProvider, HotkeyProvider, CLIHandler, CommandProvider, SplitTabComponent, definePlugin } from 'tabby-core'
import { ConfigSyncPartProvider, SettingsTabProvider } from 'tabby-settings'
import { HighlightingSyncPartProvider } from './highlightSync'

import { TerminalDecorator } from './api/decorator'
import { BaseTerminalTabComponent } from './api/baseTerminalTab.component'
import { TerminalContextMenuItemProvider } from './api/contextMenuProvider'
import { TerminalColorSchemeProvider } from './api/colorSchemeProvider'
import {
    TerminalSettingsTabProvider, AppearanceSettingsTabProvider, ColorSchemeSettingsTabProvider, HighlightSettingsTabProvider, SecondaryVerificationSettingsTabProvider,
} from './settings'
import { DebugDecorator } from './features/debug'
import { HighlightDecorator } from './features/highlight/decorator'
import { ZModemDecorator } from './features/zmodem'
import { TmuxDecorator } from './tmux/decorator'
import { SecondaryVerificationDecorator } from './features/secondaryVerification/decorator'
import { TerminalConfigProvider } from './config'
import { TerminalHotkeyProvider } from './hotkeys'
import { TerminalCommandProvider } from './commands'
import { BundledConptyService } from './services/bundledConpty.service'

import { Frontend } from './frontends/frontend'
import { XTermFrontend, XTermWebGLFrontend } from './frontends/xtermFrontend'
import { TerminalCLIHandler } from './cli'
import { DefaultColorSchemes } from './colorSchemes'

import { LoginScriptsSettings } from './components/loginScriptsSettings.component'
import { StreamProcessingSettings } from './components/streamProcessingSettings.component'
import { InputProcessingSettings } from './components/inputProcessingSettings.component'
import { ColorSchemeSelector } from './components/colorSchemeSelector.component'
import { ColorSchemePreview } from './components/colorSchemePreview.component'
import { TerminalToolbar } from './components/terminalToolbar.component'
import { SearchPanel } from './components/searchPanel.component'

/** The tabby-terminal plugin: its settings tabs, built-in decorators, color schemes, commands and CLI handler. */
export const terminalPlugin = definePlugin({
    id: 'tabby-terminal',
    imports: [corePlugin],
    providers: [
        { provide: SettingsTabProvider, useClass: AppearanceSettingsTabProvider, multi: true },
        { provide: SettingsTabProvider, useClass: ColorSchemeSettingsTabProvider, multi: true },
        { provide: SettingsTabProvider, useClass: TerminalSettingsTabProvider, multi: true },
        { provide: SettingsTabProvider, useClass: HighlightSettingsTabProvider, multi: true },
        { provide: SettingsTabProvider, useClass: SecondaryVerificationSettingsTabProvider, multi: true },
        { provide: ConfigSyncPartProvider, useClass: HighlightingSyncPartProvider, multi: true },

        { provide: ConfigProvider, useClass: TerminalConfigProvider, multi: true },
        { provide: HotkeyProvider, useClass: TerminalHotkeyProvider, multi: true },
        { provide: TerminalDecorator, useClass: ZModemDecorator, multi: true },
        { provide: TerminalDecorator, useClass: DebugDecorator, multi: true },
        { provide: TerminalDecorator, useClass: HighlightDecorator, multi: true },
        { provide: TerminalDecorator, useClass: TmuxDecorator, multi: true },
        { provide: TerminalDecorator, useClass: SecondaryVerificationDecorator, multi: true },

        { provide: CommandProvider, useExisting: TerminalCommandProvider, multi: true },

        { provide: CLIHandler, useClass: TerminalCLIHandler, multi: true },
        { provide: TerminalColorSchemeProvider, useClass: DefaultColorSchemes, multi: true },
    ],
    /** In the main window refreshes the bundled ConPTY, and with `recoverTabsConnect` starts restored terminal tabs without waiting for focus. */
    bootstrap (injector) {
        const app = injector.get(AppService)
        const config = injector.get(ConfigService)
        config.ready$.subscribe(() => {
            if (injector.get<BootstrapData>(BOOTSTRAP_DATA).isMainWindow) {
                void injector.get(BundledConptyService).ensureCurrent()
            }
        })
        app.tabsRecovered$.subscribe(() => {
            if (!config.store.recoverTabsConnect) {
                return
            }
            const start = (tabs: BaseTabComponent[]) => {
                for (const tab of tabs) {
                    if (tab instanceof BaseTerminalTabComponent) {
                        tab.startInBackground()
                    }
                }
            }
            for (const tab of app.tabs) {
                if (tab instanceof SplitTabComponent) {
                    // A restored split recovers its panes after it renders; initialized$ completes then
                    tab.initialized$.subscribe({ complete: () => start(tab.getAllTabs()) })
                } else {
                    start([tab])
                }
            }
        })
    },
})

export default terminalPlugin

export { TerminalDecorator, TerminalContextMenuItemProvider, TerminalColorSchemeProvider }
export { Frontend, XTermFrontend, XTermWebGLFrontend }
export type { SaveStateOptions, SearchOptions, SearchState } from './frontends/frontend'
export { BaseTerminalTabComponent } from './api/baseTerminalTab.component'
export type { ElementRefLike } from './api/baseTerminalTab.component'
export { ConnectableTerminalTabComponent } from './api/connectableTerminalTab.component'
export { ConnectionHotkeyProvider, ConnectionTabRecoveryProvider, RestartSessionCommandProvider, connectionTabProviders } from './api/connectionPlugin'
export type { ConnectionTabProvidersOptions } from './api/connectionPlugin'
export type { ResizeEvent, BaseTerminalProfile, ConnectableTerminalProfile } from './api/interfaces'
export { TerminalStreamProcessor } from './middleware/streamProcessing'
export type { InputMode, OutputMode, NewlineMode, StreamProcessingOptions } from './middleware/streamProcessing'
export { LoginScriptProcessor } from './middleware/loginScriptProcessing'
export type { LoginScript, LoginScriptsOptions } from './middleware/loginScriptProcessing'
export { OSCProcessor, isLocalCWDHost } from './middleware/oscProcessing'
export type { TerminalNotification, TerminalProgress } from './middleware/oscProcessing'
export { UTF8SplitterMiddleware } from './middleware/utf8Splitter'
export { InputProcessor } from './middleware/inputProcessing'
export type { InputProcessingOptions } from './middleware/inputProcessing'
export { SessionMiddleware, SessionMiddlewareStack } from './api/middleware'
export { BaseSession } from './session'
export type { AckableStream } from './session'
export { MultifocusService } from './services/multifocus.service'
export { HighlightRulesService } from './services/highlightRules.service'
export { BundledConptyService } from './services/bundledConpty.service'
export { DefaultColorSchemes }
export { SecondaryVerificationService } from './features/secondaryVerification/service'
export type { VerificationAnswer } from './features/secondaryVerification/service'
export {
    BUILTIN_OTP_RULE, BUILTIN_OTP_RULE_ID, VerificationSession, baseVerificationTarget, globMatches, promptMatches, registerVerificationTargetProvider,
    ruleMatchesTarget, rulesMatchingPrompt, targetForProfile,
} from './features/secondaryVerification/rules'
export type {
    SecondaryVerificationRule, VerificationAnswerSource, VerificationChannel, VerificationProfile, VerificationTarget, VerificationTargetProvider,
} from './features/secondaryVerification/rules'
export { CursorLine, MAX_PROMPT_LENGTH, PromptLineMatcher, altScreenSwitch } from './promptLine'
export { SecondaryVerificationMiddleware } from './features/secondaryVerification/middleware'
export { OTP_PROMPT_PATTERN, formatOtpSecret, isOtpPrompt, parseOtpSecret, totp } from './features/secondaryVerification/otp'
export type { OtpAlgorithm, OtpSecret } from './features/secondaryVerification/otp'
export type { HighlightRule, HighlightConfig, AnyHighlightRule, TableHighlightRule, TableCondition, TableConditionOp } from './features/highlight/rules'
export type { TerminalColorScheme } from 'tabby-core' // was previously defined in this plugin

// Views and components (Solid). The `...Component` aliases keep the names the
// Angular components were exported under.
export { BaseTerminalTabView } from './components/baseTerminalTab.view'
export type { BaseTerminalTabViewProps } from './components/baseTerminalTab.view'
export { TerminalToolbar, TerminalToolbar as TerminalToolbarComponent }
export { ConnectionStatusIcon, ReconnectButton } from './components/connectionToolbar.component'
export type { ConnectionStatusIconProps, ReconnectButtonProps } from './components/connectionToolbar.component'
export type { TerminalToolbarProps } from './components/terminalToolbar.component'
export { SearchPanel, SearchPanel as SearchPanelComponent }
export { LoginScriptsSettings, LoginScriptsSettings as LoginScriptsSettingsComponent }
export type { LoginScriptsSettingsProps } from './components/loginScriptsSettings.component'
export { StreamProcessingSettings, StreamProcessingSettings as StreamProcessingSettingsComponent }
export type { StreamProcessingSettingsProps } from './components/streamProcessingSettings.component'
export { InputProcessingSettings, InputProcessingSettings as InputProcessingSettingsComponent }
export type { InputProcessingSettingsProps } from './components/inputProcessingSettings.component'
export { RuleList } from './components/ruleList.component'
export type { RuleListProps } from './components/ruleList.component'
export { ProfileMultiSelect } from './components/profileMultiSelect.component'
export type { ProfileMultiSelectProps } from './components/profileMultiSelect.component'
export { ColorSchemeSelector, ColorSchemeSelector as ColorSchemeSelectorComponent }
export type { ColorSchemeSelectorProps } from './components/colorSchemeSelector.component'
export { ColorSchemePreview, ColorSchemePreview as ColorSchemePreviewComponent }
export { ColorPicker, ColorPicker as ColorPickerComponent } from 'tabby-core'
