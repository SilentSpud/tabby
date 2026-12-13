import { SettingsTabProvider } from 'tabby-settings'
import { Injectable, TranslateService, type ViewComponent } from 'tabby-core'

import { AppearanceSettingsTab } from './components/appearanceSettingsTab.component'
import { TerminalSettingsTab } from './components/terminalSettingsTab.component'
import { ColorSchemeSettingsTab } from './components/colorSchemeSettingsTab.component'
import { HighlightSettingsTab } from './components/highlightSettingsTab.component'

/** @hidden */
@Injectable()
export class AppearanceSettingsTabProvider extends SettingsTabProvider {
    id = 'terminal-appearance'
    icon = 'swatchbook'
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
    icon = 'palette'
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
    icon = 'terminal'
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
    icon = 'highlighter'
    title = this.translate.instant('Highlighting')

    constructor (private translate: TranslateService) { super() }

    getComponentType (): ViewComponent {
        return HighlightSettingsTab
    }
}
