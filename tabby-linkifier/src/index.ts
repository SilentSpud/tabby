import { ConfigProvider, definePlugin } from 'tabby-core'
import { TerminalDecorator } from 'tabby-terminal'

import { LinkHandler } from './api'
import { UnixFileHandler, WindowsFileHandler, URLHandler, IPHandler } from './handlers'
import { LinkHighlighterDecorator } from './decorator'
import { ClickableLinksConfigProvider } from './config'

export default definePlugin({
    id: 'tabby-linkifier',
    providers: [
        { provide: LinkHandler, useClass: URLHandler, multi: true },
        { provide: LinkHandler, useClass: IPHandler, multi: true },
        { provide: LinkHandler, useClass: UnixFileHandler, multi: true },
        { provide: LinkHandler, useClass: WindowsFileHandler, multi: true },
        { provide: TerminalDecorator, useClass: LinkHighlighterDecorator, multi: true },
        { provide: ConfigProvider, useClass: ClickableLinksConfigProvider, multi: true },
    ],
})

export * from './api'
export { URLHandler, IPHandler, UnixFileHandler, WindowsFileHandler, BaseFileHandler } from './handlers'
export { buildLinkRegex, dispatchLink, safeExternalUrl } from './links'
