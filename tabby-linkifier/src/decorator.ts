import { ConfigService, Inject, Injectable, PlatformService } from 'tabby-core'
import { TerminalDecorator, BaseTerminalTabComponent, XTermFrontend } from 'tabby-terminal'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { LinkHandler } from './api'
import { buildLinkRegex, dispatchLink, modifierHeld, safeExternalUrl } from './links'

@Injectable()
export class LinkHighlighterDecorator extends TerminalDecorator {
    constructor (
        private config: ConfigService,
        private platform: PlatformService,
        @Inject(LinkHandler) private handlers: LinkHandler[],
    ) {
        super()
    }

    attach (tab: BaseTerminalTabComponent<any>): void {
        if (!(tab.frontend instanceof XTermFrontend)) {
            // not xterm
            return
        }

        // OSC 8 hyperlinks
        tab.frontend.xterm.options.linkHandler = {
            allowNonHttpProtocols: true,
            activate: (event, uri) => {
                if (!this.willHandleEvent(event)) {
                    return
                }
                const url = safeExternalUrl(uri)
                if (url) {
                    this.platform.openExternal(url)
                }
            },
        }

        const regex = buildLinkRegex(this.handlers)
        if (!regex) {
            return
        }
        console.debug('Linkifier regexp', regex)

        const addon = new WebLinksAddon(
            (event, uri) => {
                if (!this.willHandleEvent(event)) {
                    return
                }
                dispatchLink(this.handlers, uri, tab).catch(error => console.error('Could not open link', uri, error))
            },
            {
                urlRegex: regex,
            },
        )

        tab.frontend.xterm.loadAddon(addon)
    }

    private willHandleEvent (event: MouseEvent) {
        return modifierHeld(event, this.config.store.clickableLinks.modifier)
    }
}
