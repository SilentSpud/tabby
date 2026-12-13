import { corePlugin, definePlugin } from 'tabby-core'
import terminalPlugin, { TerminalColorSchemeProvider } from 'tabby-terminal'

import { ColorSchemes } from './colorSchemes'

export { ColorSchemes }
export { parseXresourcesScheme } from './parse'

export default definePlugin({
    id: 'tabby-community-color-schemes',
    imports: [corePlugin, terminalPlugin],
    providers: [
        { provide: TerminalColorSchemeProvider, useClass: ColorSchemes, multi: true },
    ],
})
