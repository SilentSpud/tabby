import type { Component } from 'solid-js'
import { InjectionToken } from '../di'
import type { BaseTabComponent } from '../components/baseTab.component'
import type { TabComponentType } from '../services/tabs.service'

/**
 * The settings tab class (tabby-settings provides it). Replaces
 * `window.nodeRequire('tabby-settings').SettingsTabComponent`, so core code can
 * open settings without importing the package:
 *
 * ```ts
 * { provide: SETTINGS_TAB, useValue: SettingsTabComponent }
 * app.openNewTabRaw({ type: injector.get(SETTINGS_TAB), inputs: { activeTab: 'profiles' } })
 * ```
 */
export const SETTINGS_TAB = new InjectionToken<TabComponentType<BaseTabComponent>>('SETTINGS_TAB')

/**
 * A Solid component that may be loaded lazily. Providers that used to return
 * an Angular component class return one of these instead (see CONTRACTS.md,
 * "Views and tabs"). Wrap dynamic imports with Solid's `lazy()`:
 *
 * ```ts
 * component = lazy(() => import('./components/sshSettingsTab.component.tsx').then(m => ({ default: m.SSHSettingsTab })))
 * ```
 */
export type ViewComponent<P extends Record<string, any> = Record<string, never>> = Component<P>
