import './settingsNav.scss'
import { createSignal, For, Show } from 'solid-js'
import { dynamic } from '@solidjs/web'
import { Injector, InjectorProvider, useInjector } from 'tabby-core'
import { BETTER_PANEL_EMBEDDED, electBetterPanelHost } from '../betterPanel'

/**
 * The unified "Better Tabby" settings tab, when THIS plugin is elected host of
 * a family of more than one: one tab per plugin present, this plugin's own
 * contribution included. Never rendered outside that case — settings.ts
 * returns the plain settings page when the plugin is alone.
 *
 * Each page is rendered under a child injector carrying the
 * BetterPanelEmbedded token, which tells it it is a tab of the unified panel
 * rather than a root page (it then drops its own `content-box` class).
 */
export function SidebarPlusHostPanel () {
    const injector = useInjector()
    const panels = electBetterPanelHost(injector).present
    const asked = panels.find(p => p.openRequested)
    if (asked) {
        asked.openRequested = false
    }
    const [selected, setSelected] = createSignal(asked?.id ?? panels[0]?.id ?? '')
    const embedInjector = Injector.create({
        providers: [{ provide: BETTER_PANEL_EMBEDDED, useValue: true }],
        parent: injector,
    })

    // content-box: Tabby's root-tab convention. sidebar-plus-wide-page lifts
    // its 600 px cap; each embedded page gets its own width back from
    // `.sidebar-plus-host-page` (settingsNav.scss).
    return <div class='content-box sidebar-plus-wide-page'>
        <div class='sidebar-plus-host'>
            <ul class='nav nav-tabs sidebar-plus-settings-nav'>
                <For each={panels}>{panel =>
                    <li class='nav-item'>
                        <a class={['nav-link', { active: selected() === panel.id }]} href='#'
                            onClick={e => { e.preventDefault(); setSelected(panel.id) }}>{panel.title}</a>
                    </li>
                }</For>
            </ul>
            <For each={panels}>{panel => {
                const Page = dynamic(() => panel.componentType)
                return <Show when={selected() === panel.id}>
                    <div class={['sidebar-plus-host-page', { wide: panel.id === 'sidebar' }]}>
                        <InjectorProvider value={embedInjector}>
                            <Page />
                        </InjectorProvider>
                    </div>
                </Show>
            }}</For>
        </div>
    </div>
}
