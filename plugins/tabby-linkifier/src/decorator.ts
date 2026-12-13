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
        const frontend = tab.frontend
        if (!(frontend instanceof XTermFrontend)) {
            // not xterm
            return
        }
        this.setup(tab, frontend.xterm)
        // An unloaded tab's xterm is re-created when it is shown
        frontend.xtermReplaced$.subscribe(xterm => this.setup(tab, xterm))
    }

    private setup (tab: BaseTerminalTabComponent<any>, xterm: XTermFrontend['xterm']): void {
        // OSC 8 hyperlinks
        xterm.options.linkHandler = {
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

        xterm.loadAddon(addon)
    }

    private willHandleEvent (event: MouseEvent) {
        return modifierHeld(event, this.config.store.clickableLinks.modifier)
    }
}
