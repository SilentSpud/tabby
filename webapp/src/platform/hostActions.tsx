/**
 * The page's own controls (configs, account settings, admin, log in/out), which had a rail beside the terminal.
 * The page lists which ones apply (bridge `setHostActions`) and runs them; this tab only offers them.
 */
import { For, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Injectable, useService, useTranslate } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'
import { WEB_CONNECTOR, type HostAction, type WebConnector } from './connector'

const LABELS: Record<HostAction, { icon: string, label: string }> = {
    configs: { icon: 'fa-file', label: 'Manage configs' },
    settings: { icon: 'fa-gear', label: 'Account settings' },
    admin: { icon: 'fa-shield-halved', label: 'Admin' },
    login: { icon: 'fa-right-to-bracket', label: 'Log in' },
    logout: { icon: 'fa-right-from-bracket', label: 'Log out' },
}

export function TabbyWebSettingsTab (): JSX.Element {
    const t = useTranslate()
    const connector = useService<WebConnector>(WEB_CONNECTOR as any)
    const [actions, setActions] = createSignal<HostAction[]>([])
    void connector.getHostActions?.().then(setActions)
    return <div class='content-box'>
        <h3 class='mb-3'>Tabby Web</h3>
        <div class='d-flex flex-column gap-2 align-items-start'>
            <For each={actions()}>{action =>
                <button class='btn btn-secondary' onClick={() => void connector.runHostAction?.(action)}>
                    <i class={['fas fa-fw me-2', LABELS[action].icon]} />
                    {t(LABELS[action].label)}
                </button>
            }</For>
        </div>
    </div>
}

/** @hidden */
@Injectable()
export class TabbyWebSettingsTabProvider extends SettingsTabProvider {
    id = 'tabby-web'
    icon = 'globe'
    title = 'Tabby Web'
    // Ahead of the app's own tabs: these used to be one click away
    weight = -10

    getComponentType (): any {
        return TabbyWebSettingsTab
    }
}
