import { For, Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { useService } from '../di'
import { useObservable, useTranslate } from '../ui'
import { AppService } from '../services/app.service'
import { ConfigService } from '../services/config.service'
import { ProfilesService } from '../services/profiles.service'
import { hostInfo } from '../hostInfo'
import { TabBody } from './tabBody.component.tsx'
import './appRoot.solid.scss'

/**
 * Minimal application root: a placeholder tab bar and the tab bodies.
 * Provided as `ROOT_COMPONENT` by the tabby-core plugin.
 *
 * TODO(ui-core): replace with the full port of `appRoot.component.pug`
 * (title bar, window controls, toolbar buttons, transfers menu, drag and drop
 * reordering, vertical tabs, start page, tab headers with context menus).
 * The non-visual parts of the old AppRootComponent (tab-N hotkeys, MRU commit,
 * close requests, `app.emitReady()`, the resize class) already live in the
 * plugin's `bootstrap()` in `tabby-core/src/index.ts`.
 */
export function AppRoot (): JSX.Element {
    const app = useService(AppService)
    const config = useService(ConfigService)
    const profiles = useService(ProfilesService)
    const t = useTranslate()
    const ready = useObservable(config.ready$, false)

    const platformClass = `platform-${hostInfo.platform}`
    const vibrant = () => !!(ready() && config.store?.appearance?.vibrancy)

    return <div class={['app-root', platformClass, { vibrant: vibrant(), 'no-tabs': app.tabs.length === 0 }]}>
        <div class='window d-flex'>
            <Show when={ready()}>
                <div class='content main h-100 tabs-on-top'>
                    <div class='tab-bar'>
                        <div class='tabs' data-testid='tab-bar'>
                            <For each={app.tabs}>{tab =>
                                <div
                                    class={['tab-header', { active: tab === app.activeTab, 'has-activity': tab.hasActivity }]}
                                    style={{ 'border-bottom-color': tab.color ?? undefined }}
                                    title={tab.customTitle || tab.title}
                                    onClick={() => app.selectTab(tab)}
                                    onAuxClick={e => {
                                        if (e.button === 1) {
                                            app.closeTab(tab, true)
                                        }
                                    }}
                                >
                                    <span class='tab-title'>{tab.customTitle || tab.title}</span>
                                    <button class='btn btn-link tab-close' title={t('Close')} onClick={e => {
                                        e.stopPropagation()
                                        app.closeTab(tab, true)
                                    }}>×</button>
                                </div>
                            }</For>
                        </div>
                        <div class='btn-group background'>
                            <button class='btn btn-secondary btn-tab-bar' title={t('New tab')} onClick={() => {
                                profiles.showProfileSelector().then(p => p && profiles.launchProfile(p)).catch(() => null)
                            }}>+</button>
                        </div>
                        <div class='btn-space background' />
                    </div>
                    <div class='content'>
                        <For each={app.tabs}>{tab =>
                            <TabBody
                                tab={tab}
                                active={tab === app.activeTab}
                                class={['content-tab', tab === app.activeTab ? 'content-tab-active' : ''].join(' ')}
                            />
                        }</For>
                    </div>
                </div>
            </Show>
        </div>
    </div>
}
