import { definePlugin } from 'tabby-core'
import { TerminalColorSchemeProvider } from 'tabby-terminal'

import { ColorSchemes } from './colorSchemes'

export { ColorSchemes }
export { parseXresourcesScheme } from './parse'

export default definePlugin({
    id: 'tabby-community-color-schemes',
    providers: [
        { provide: TerminalColorSchemeProvider, useClass: ColorSchemes, multi: true },
    ],
})
