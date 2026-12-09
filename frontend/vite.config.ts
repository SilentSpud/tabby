/// <reference types="vitest/config" />
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import solid from '@solidjs/vite-plugin'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..')

/** @xterm/addon-ligatures ships only an ESM build (lib/*.mjs) although its `main` names a .js file */
const LIGATURES_ESM = path.join(repoRoot, 'node_modules/@xterm/addon-ligatures/lib/addon-ligatures.mjs')

/**
 * Packages that must exist exactly once in the page. Two copies of solid-js
 * silently break reactivity; two copies of rxjs break `instanceof` checks.
 * Third-party plugins get the same instances through the import map built in
 * `src/boot/importMap.ts`.
 */
const SHARED_SINGLETONS = ['solid-js', '@solidjs/web', 'rxjs', '@kobalte/core']

export default defineConfig(({ mode }) => ({
    root: here,
    base: './',
    plugins: [
        solid(),
    ],
    resolve: {
        alias: [
            // webpack-style `~package/...` imports in the existing SCSS
            { find: /^~(.+)$/, replacement: '$1' },
            // tabby-core is a definePlugin() module (src/index.ts)
            { find: /^tabby-core$/, replacement: path.join(repoRoot, 'tabby-core/src/index.ts') },
            // the Tauri platform plugin (src/index.ts), loaded by entry.tsx inside the app
            { find: /^tabby-tauri$/, replacement: path.join(repoRoot, 'tabby-tauri/src/index.ts') },
            // its providers for the built-in tabby-ssh/terminal/local (a separate chunk)
            { find: /^tabby-tauri\/integrations$/, replacement: path.join(repoRoot, 'tabby-tauri/src/integrations.ts') },
            // the browser platform plugin for the tabby-web server (`--mode web`)
            { find: /^tabby-web$/, replacement: path.join(repoRoot, 'tabby-web/src/index.ts') },
            // the tabby.sh website demo (`--mode demo`)
            { find: /^tabby-web-demo$/, replacement: path.join(repoRoot, 'tabby-web-demo/src/index.ts') },
            { find: /^tabby-linkifier$/, replacement: path.join(repoRoot, 'tabby-linkifier/src/index.ts') },
            { find: /^tabby-community-color-schemes$/, replacement: path.join(repoRoot, 'tabby-community-color-schemes/src/index.ts') },
            // ported built-in packages (definePlugin() modules)
            { find: /^tabby-terminal$/, replacement: path.join(repoRoot, 'tabby-terminal/src/index.ts') },
            // ships only an ESM build (lib/*.mjs) although its `main` names a .js file
            { find: /^@xterm\/addon-ligatures$/, replacement: LIGATURES_ESM },
            { find: /^tabby-local$/, replacement: path.join(repoRoot, 'tabby-local/src/index.ts') },
            { find: /^tabby-settings$/, replacement: path.join(repoRoot, 'tabby-settings/src/index.ts') },
            { find: /^tabby-plugin-manager$/, replacement: path.join(repoRoot, 'tabby-plugin-manager/src/index.ts') },
            { find: /^tabby-ssh$/, replacement: path.join(repoRoot, 'tabby-ssh/src/index.ts') },
            { find: /^tabby-telnet$/, replacement: path.join(repoRoot, 'tabby-telnet/src/index.ts') },
            { find: /^tabby-serial$/, replacement: path.join(repoRoot, 'tabby-serial/src/index.ts') },
            { find: /^tabby-auto-sudo-password$/, replacement: path.join(repoRoot, 'tabby-auto-sudo-password/src/index.ts') },
            { find: /^tabby-better-sidebar$/, replacement: path.join(repoRoot, 'tabby-better-sidebar/src/index.ts') },
        ],
        dedupe: SHARED_SINGLETONS,
        // While a component exists as both `x.component.ts` (Angular) and
        // `x.component.tsx` (Solid), an extensionless import gets the Solid one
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
        preprocessorOptions: {
            scss: {
                loadPaths: [path.join(repoRoot, 'node_modules')],
                quietDeps: true,
                silenceDeprecations: ['import', 'slash-div', 'global-builtin', 'color-functions', 'legacy-js-api', 'if-function'],
            },
        },
    },
    server: {
        fs: {
            allow: [repoRoot],
        },
    },
    build: {
        target: 'es2022',
        // `vite build --mode web`: the Tabby Web flavour (no Tauri), see docs/migration/notes/ui-misc.md;
        // `--mode demo`: the tabby.sh website demo, see docs/migration/notes/w3-cleanup.md
        outDir: ({ web: 'dist-web', demo: 'dist-demo' } as Record<string, string>)[mode] ?? 'dist',
        emptyOutDir: true,
        sourcemap: true,
        chunkSizeWarningLimit: 4096,
    },
    test: {
        dir: repoRoot,
        include: [
            'frontend/src/**/*.test.{ts,tsx}',
            'tabby-*/src/**/*.test.{ts,tsx}',
        ],
        exclude: ['**/node_modules/**', '**/dist/**'],
        environment: 'jsdom',
        // Solid libraries must go through Vite with the browser conditions;
        // externalized, Node would load their server builds (and a second solid-js).
        server: {
            deps: {
                inline: [/solid-js/, /@solidjs\//, /@kobalte\//, /@solid-primitives\//, /solid-sonner/],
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
