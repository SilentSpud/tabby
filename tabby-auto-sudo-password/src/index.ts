import { definePlugin } from 'tabby-core'
import { TerminalDecorator } from 'tabby-terminal'

import { AutoSudoPasswordDecorator } from './decorator'

export { AutoSudoPasswordDecorator, AutoSudoPasswordMiddleware } from './decorator'

export default definePlugin({
    id: 'tabby-auto-sudo-password',
    providers: [
        { provide: TerminalDecorator, useClass: AutoSudoPasswordDecorator, multi: true },
    ],
})
