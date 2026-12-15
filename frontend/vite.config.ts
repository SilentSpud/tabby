/// <reference types="vitest/config" />
import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import solid from '@solidjs/vite-plugin'
import tailwindcss from '@tailwindcss/vite'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..')

/** @xterm/addon-ligatures ships only an ESM build (lib/*.mjs) although its `main` names a .js file */
const LIGATURES_ESM = path.join(repoRoot, 'node_modules/@xterm/addon-ligatures/lib/addon-ligatures.mjs')

/** Lightning CSS's form of `build.target` es2022, as Vite converts it for the minifier */
const v = (major: number, minor = 0) => major << 16 | minor << 8
const CSS_TARGETS = { chrome: v(94), edge: v(94), firefox: v(93), opera: v(80), safari: v(16, 4), ios_saf: v(16, 4) }

/**
 * Packages that must exist exactly once in the page. Two copies of solid-js
 * silently break reactivity; two copies of rxjs break `instanceof` checks.
 * Third-party plugins get the same instances through the import map built in
 * `src/boot/importMap.ts`.
 */
const SHARED_SINGLETONS = ['solid-js', '@solidjs/web', 'rxjs', '@kobalte/core']

/**
 * Version and author shown for the built-in plugins: the app's, not each package.json's.
 * Release CI's `scripts/version.mjs --from-git` rewrites Cargo.toml before `tauri build` runs this.
 */
function projectInfo (): { version: string, author: string } {
    const cargo = readFileSync(path.join(repoRoot, 'Cargo.toml'), 'utf8')
    const version = /\[workspace\.package\][^[]*?^version\s*=\s*"([^"]+)"/m.exec(cargo)?.[1]
    const author = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).author
    if (!version || typeof author !== 'string') {
        throw new Error('No [workspace.package] version in Cargo.toml or author in package.json')
    }
    return { version, author }
}

const project = projectInfo()

export default defineConfig(_env => ({
    root: here,
    base: './',
    define: {
        __TABBY_VERSION__: JSON.stringify(project.version),
        __TABBY_AUTHOR__: JSON.stringify(project.author),
    },
    plugins: [
        solid(),
        tailwindcss(),
    ],
    resolve: {
        alias: [
            // webpack-style `~package/...` imports in the existing SCSS
            { find: /^~(.+)$/, replacement: '$1' },
            // tabby-core is a definePlugin() module (src/index.ts)
            { find: /^tabby-core$/, replacement: path.join(repoRoot, 'plugins/tabby-core/src/index.ts') },
            // the Tauri platform plugin (src/index.ts), loaded by entry.tsx inside the app
            { find: /^tabby-tauri$/, replacement: path.join(repoRoot, 'plugins/tabby-tauri/src/index.ts') },
            // its providers for the built-in tabby-ssh/terminal/local (a separate chunk)
            { find: /^tabby-tauri\/integrations$/, replacement: path.join(repoRoot, 'plugins/tabby-tauri/src/integrations.ts') },
            { find: /^tabby-linkifier$/, replacement: path.join(repoRoot, 'plugins/tabby-linkifier/src/index.ts') },
            { find: /^tabby-community-color-schemes$/, replacement: path.join(repoRoot, 'plugins/tabby-community-color-schemes/src/index.ts') },
            // ported built-in packages (definePlugin() modules)
            { find: /^tabby-terminal$/, replacement: path.join(repoRoot, 'plugins/tabby-terminal/src/index.ts') },
            // ships only an ESM build (lib/*.mjs) although its `main` names a .js file
            { find: /^@xterm\/addon-ligatures$/, replacement: LIGATURES_ESM },
            { find: /^tabby-local$/, replacement: path.join(repoRoot, 'plugins/tabby-local/src/index.ts') },
            { find: /^tabby-settings$/, replacement: path.join(repoRoot, 'plugins/tabby-settings/src/index.ts') },
            { find: /^tabby-plugin-manager$/, replacement: path.join(repoRoot, 'plugins/tabby-plugin-manager/src/index.ts') },
            { find: /^tabby-ssh$/, replacement: path.join(repoRoot, 'plugins/tabby-ssh/src/index.ts') },
            { find: /^tabby-telnet$/, replacement: path.join(repoRoot, 'plugins/tabby-telnet/src/index.ts') },
            { find: /^tabby-websocket$/, replacement: path.join(repoRoot, 'plugins/tabby-websocket/src/index.ts') },
            { find: /^tabby-serial$/, replacement: path.join(repoRoot, 'plugins/tabby-serial/src/index.ts') },
            { find: /^tabby-auto-sudo-password$/, replacement: path.join(repoRoot, 'plugins/tabby-auto-sudo-password/src/index.ts') },
            { find: /^tabby-sidebar$/, replacement: path.join(repoRoot, 'plugins/tabby-sidebar/src/index.ts') },
        ],
        dedupe: SHARED_SINGLETONS,
        // `.tsx` before `.ts` (from the Angular port, when both existed; no file has both now)
        extensions: ['.mjs', '.js', '.mts', '.tsx', '.ts', '.jsx', '.json'],
    },
    // Services keep Angular-style constructor injection, which needs legacy
    // decorators and `design:paramtypes` metadata (CONTRACTS 3.3).
    oxc: {
        decorator: {
            legacy: true,
            emitDecoratorMetadata: true,
        },
        typescript: {
            // matches `useDefineForClassFields: false` of the existing code base
            removeClassFieldsWithoutInitializer: true,
        },
        assumptions: {
            setPublicClassFields: true,
        },
    },
    css: {
        // Lowers native nesting for WebKitGTK and older WKWebViews in dev too; the build's
        // minifier lowers to the same targets, which it derives from `build.target`.
        transformer: 'lightningcss',
        lightningcss: {
            targets: CSS_TARGETS,
        },
    },
    server: {
        fs: {
            allow: [repoRoot],
        },
    },
    build: {
        target: 'es2022',
        // The browser build for self-hosting is the tabby-web repository's own, not this one
        outDir: 'dist',
        emptyOutDir: true,
        sourcemap: true,
        chunkSizeWarningLimit: 4096,
    },
    test: {
        dir: repoRoot,
        include: [
            'frontend/src/**/*.test.{ts,tsx}',
            'plugins/tabby-*/src/**/*.test.{ts,tsx}',
        ],
        exclude: ['**/node_modules/**', '**/dist/**'],
        environment: 'jsdom',
        // Solid libraries must go through Vite with the browser conditions;
        // externalized, Node would load their server builds (and a second solid-js).
        server: {
            deps: {
                inline: [/solid-js/, /@solidjs\//, /@kobalte\//, /@solid-primitives\//, /solid-sonner/, /@ui-sdk\//],
            },
        },
        // @xterm/addon-ligatures ships only `lib/*.mjs` while its `main` names a .js
        // file; Vitest's resolver follows `main` (the app build uses `module`)
        alias: [
            { find: /^@xterm\/addon-ligatures$/, replacement: LIGATURES_ESM },
        ],
        setupFiles: [path.join(here, 'src/test/setup.ts')],
        globals: false,
    },
}))
