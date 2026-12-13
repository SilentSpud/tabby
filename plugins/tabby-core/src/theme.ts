import { _ } from './ui/i18n'
import { Injectable } from './di'
import { Theme } from './api/theme'
import newThemeCss from './theme.new.scss?inline'

/** @hidden */
@Injectable({ providedIn: 'root' })
export class NewTheme extends Theme {
    name = _('Follow the color scheme')
    css = newThemeCss
    terminalBackground = '#f7f1e0'
    followsColorScheme = true
}
