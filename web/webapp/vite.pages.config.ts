// The site's own pages (src/page), built to the server's site root as /pages/. The server's shell
// (crates/server/src/ui/page.html) names page.js and page.css, so those two keep their names; the rest is hashed.
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, mergeConfig, type ConfigEnv, type UserConfig } from 'vite'
import tabbyConfig from '../../frontend/vite.config'

const here = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig(async (env: ConfigEnv) => {
    const base = await (typeof tabbyConfig === 'function' ? tabbyConfig(env) : tabbyConfig) as UserConfig
    delete base.test
    return mergeConfig(base, {
        root: here,
        base: '/pages/',
        // The stylesheet's /fonts/ URLs are the server's
        publicDir: false,
        build: {
            outDir: path.join(here, '../public/pages'),
            emptyOutDir: true,
            sourcemap: env.mode === 'development',
            rolldownOptions: {
                input: { page: path.join(here, 'src/page/index.tsx') },
                output: {
                    entryFileNames: '[name].js',
                    assetFileNames: asset => asset.names.includes('page.css') ? 'page.css' : 'assets/[name]-[hash][extname]',
                },
            },
        },
    } satisfies UserConfig)
})
