import { SettingsTabProvider } from 'tabby-settings'
import { Injectable, TranslateService, type ViewComponent } from 'tabby-core'

import { AppearanceSettingsTab } from './components/appearanceSettingsTab.component'
import { TerminalSettingsTab } from './components/terminalSettingsTab.component'
import { ColorSchemeSettingsTab } from './components/colorSchemeSettingsTab.component'
import { HighlightSettingsTab } from './components/highlightSettingsTab.component'
import { SecondaryVerificationSettingsTab } from './components/secondaryVerificationSettingsTab.component'

/** @hidden */
@Injectable()
export class AppearanceSettingsTabProvider extends SettingsTabProvider {
    id = 'terminal-appearance'
    icon = 'nf-fa-swatchbook'
    title = this.translate.instant('Appearance')
    prioritized = true

    constructor (private translate: TranslateService) { super() }

    getComponentType (): ViewComponent {
        return AppearanceSettingsTab
    }
}

/** @hidden */
@Injectable()
export class ColorSchemeSettingsTabProvider extends SettingsTabProvider {
    id = 'terminal-color-scheme'
    icon = 'nf-fa-palette'
    title = this.translate.instant('Color scheme')

    constructor (private translate: TranslateService) { super() }

    getComponentType (): ViewComponent {
        return ColorSchemeSettingsTab
    }
}

/** @hidden */
@Injectable()
export class TerminalSettingsTabProvider extends SettingsTabProvider {
    id = 'terminal'
    icon = 'nf-fa-terminal'
    title = this.translate.instant('Terminal')
    prioritized = true

    constructor (private translate: TranslateService) { super() }

    getComponentType (): ViewComponent {
        return TerminalSettingsTab
    }
}

/** @hidden */
@Injectable()
export class HighlightSettingsTabProvider extends SettingsTabProvider {
    id = 'terminal-highlight'
    icon = 'nf-fa-highlighter'
    title = this.translate.instant('Highlighting')

    constructor (private translate: TranslateService) { super() }

    getComponentType (): ViewComponent {
        return HighlightSettingsTab
    }
}

/** @hidden */
@Injectable()
export class SecondaryVerificationSettingsTabProvider extends SettingsTabProvider {
    id = 'secondary-verification'
    icon = 'nf-fa-user_shield'
    title = this.translate.instant('Secondary verification')

    constructor (private translate: TranslateService) { super() }

    getComponentType (): ViewComponent {
        return SecondaryVerificationSettingsTab
    }
}
