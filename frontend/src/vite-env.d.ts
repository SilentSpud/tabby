/// <reference types="vite/client" />

declare module 'es-module-shims'

/** `[workspace.package] version` of Cargo.toml at build time (vite.config.ts) */
declare const __TABBY_VERSION__: string
/** `author` of the root package.json at build time */
declare const __TABBY_AUTHOR__: string
