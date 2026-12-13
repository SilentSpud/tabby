import { untrack, type Component } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { InjectionToken, Injector, InjectorProvider } from '../di'
import { ModalHost } from './modal'
import { Toaster } from './notifications'

/**
 * The application's root component (the old `AppRootComponent`), provided by
 * the plugin that owns the main window layout:
 * `{ provide: ROOT_COMPONENT, useValue: AppRoot }`. The last provider wins.
 */
export const ROOT_COMPONENT = new InjectionToken<Component>('ROOT_COMPONENT')

/**
 * Everything the frontend renders: the injector, the root component, and the
 * modal and toast outlets.
 */
export function AppShell (props: { injector: Injector, fallback?: Component }): JSX.Element {
    // Fixed for the app's lifetime: one-time reads
    const injector = untrack(() => props.injector)
    const Root = injector.get(ROOT_COMPONENT, null) ?? untrack(() => props.fallback) ?? (() => null)
    return <InjectorProvider value={injector}>
        <Root />
        <ModalHost />
        <Toaster />
    </InjectorProvider>
}
