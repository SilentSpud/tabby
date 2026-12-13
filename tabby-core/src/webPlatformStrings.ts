// Strings Tabby Web's platform (tabby-web `webapp/src/platform/`) translates with this catalogue.
// Not imported anywhere: it exists so `i18n:extract` keeps them in locale/en-US.json.
import { _ } from './ui/i18n'

export const WEB_PLATFORM_STRINGS = [
    // platform.ts: clipboard read blocked
    _('The browser did not allow reading the clipboard'),
    _('Paste from the browser\'s Edit menu instead'),
    _('Paste with {shortcut} instead'),
    // serial.ts: Web Serial
    _('This browser has no Web Serial support: open serial ports in Chrome, Edge or Opera'),
    _('Choose a device...'),
    _('The browser does not support {setting} for serial ports'),
    _('No serial device was chosen'),
]
