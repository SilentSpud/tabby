/**
 * Solid entry point of tabby-core during the migration: the DI container and
 * the UI primitives. `tabby-core` resolves here in the Vite frontend (and in
 * the import map for third-party plugins) until `index.ts` itself becomes a
 * `definePlugin()` module; ported services and components get added here.
 */
import { definePlugin } from './di'

export * from './di'
export * from './ui'

/**
 * Plugin for the Solid UI layer of tabby-core. Its services are
 * `providedIn: 'root'`, so it has no providers yet; ported tabby-core
 * services and multi providers join it in Wave 2.
 */
export const coreUIPlugin = definePlugin({
    id: 'tabby-core-ui',
    providers: [],
})
