// Bundles e2e/streams.ts into frontend/dist for the real-app stream test (see run.sh).
import path from 'node:path'
import { defineConfig } from 'vite'

const here = import.meta.dirname

export default defineConfig({
    root: here,
    logLevel: 'warn',
    build: {
        outDir: path.resolve(here, '../../../frontend/dist'),
        emptyOutDir: false,
        minify: false,
        target: 'es2022',
        lib: {
            entry: path.resolve(here, 'streams.ts'),
            formats: ['iife'],
            name: 'tabbyStreamsE2E',
            fileName: () => 'e2e-streams.js',
        },
    },
})
