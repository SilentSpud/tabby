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
    configs: { icon: 'nf-fa-file', label: 'Manage configs' },
    settings: { icon: 'nf-fa-gear', label: 'Account settings' },
    admin: { icon: 'nf-fa-shield_halved', label: 'Admin' },
    login: { icon: 'nf-fa-right_to_bracket', label: 'Log in' },
    logout: { icon: 'nf-fa-right_from_bracket', label: 'Log out' },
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
                    <i class={['nf nf-fw me-2', LABELS[action].icon]} />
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
    icon = 'nf-fa-globe'
    title = 'Tabby Web'
    // Ahead of the app's own tabs: these used to be one click away
    weight = -10

    getComponentType (): any {
        return TabbyWebSettingsTab
    }
}
