import { corePlugin, definePlugin } from 'tabby-core'
import terminalPlugin, { TerminalDecorator } from 'tabby-terminal'
import sshPlugin from 'tabby-ssh'
import localPlugin from 'tabby-local'

import { AutoSudoPasswordDecorator } from './decorator'

export { AutoSudoPasswordDecorator, AutoSudoPasswordMiddleware } from './decorator'
export type { SudoPasswordStore, AskToSave } from './decorator'
export { SudoPasswordStorage, VAULT_SECRET_TYPE_SUDO_PASSWORD } from './storage'
export { sshHostId, localHostId } from './target'
export type { SudoTarget } from './target'
export { SSHSudoContext, LocalSudoContext } from './context'
export type { SudoSessionContext } from './context'

export default definePlugin({
    id: 'tabby-auto-sudo-password',
    imports: [corePlugin, terminalPlugin, sshPlugin, localPlugin],
    providers: [
        { provide: TerminalDecorator, useClass: AutoSudoPasswordDecorator, multi: true },
    ],
})
