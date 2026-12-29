// Preloaded by `bun test` (bunfig.toml), here and in web/webapp
import { plugin } from 'bun'
import { transform } from '@solidjs/compiler'
import '@testing-library/jest-dom/vitest'
import { projectInfo } from '../frontend/projectInfo.ts'

// Bun would compile JSX to React-style calls. It ignores a plugin's source map, so lines in .tsx stacks are off.
plugin({
    name: 'solid',
    setup (build) {
        build.onLoad({ filter: /\.[jt]sx$/ }, async ({ path }) => ({
            contents: transform(await Bun.file(path).text(), { filename: path, generate: 'dom', dev: true }).code,
            loader: 'ts',
        }))
    },
})

// Vite's `define`s
const { version, author } = projectInfo()
Object.assign(globalThis, { __TABBY_VERSION__: version, __TABBY_AUTHOR__: author })
