import { corePlugin, definePlugin } from 'tabby-core'
import terminalPlugin, { TerminalDecorator } from 'tabby-terminal'
import sshPlugin from 'tabby-ssh'

import { AutoSudoPasswordDecorator } from './decorator'

export { AutoSudoPasswordDecorator, AutoSudoPasswordMiddleware } from './decorator'

export default definePlugin({
    id: 'tabby-auto-sudo-password',
    imports: [corePlugin, terminalPlugin, sshPlugin],
    providers: [
        { provide: TerminalDecorator, useClass: AutoSudoPasswordDecorator, multi: true },
    ],
})
