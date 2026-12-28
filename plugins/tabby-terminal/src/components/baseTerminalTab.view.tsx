import { Show, onSettled } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Button, type TabViewProps } from 'tabby-core'
import type { BaseTerminalTabComponent } from '../api/baseTerminalTab.component'
import { SearchPanel } from './searchPanel.component'
import './baseTerminalTab.component.css'

/** Props of {@link BaseTerminalTabView}. */
export interface BaseTerminalTabViewProps<T extends BaseTerminalTabComponent<any> = BaseTerminalTabComponent<any>> extends TabViewProps<T> {
    /** Extra class on the root element (was the subclass' `:host` styles) */
    class?: string
    /**
     * Rendered after the terminal: the toolbar (`<TerminalToolbar tab>`) and
     * subclass panels. Was the subclass template appended to
     * `BaseTerminalTabComponent.template`.
     */
    children?: JSX.Element
    /** Receives the root element. */
    ref?: (element: HTMLDivElement) => void
}

/**
 * View of {@link BaseTerminalTabComponent} and the base of subclass views:
 *
 * ```tsx
 * export function SSHTabView (props: TabViewProps<SSHTabComponent>) {
 *     return <BaseTerminalTabView tab={props.tab} class='ssh-tab' ref={setRoot}>
 *         <TerminalToolbar tab={props.tab}>…</TerminalToolbar>
 *         <Drawer within={root()} open={props.tab.sftpPanelVisible} …><DrawerContent><SFTPPanel … /></DrawerContent></Drawer>
 *     </BaseTerminalTabView>
 * }
 * ```
 *
 * Renders the frontend's container (`.content`), the search panel and the
 * toolbar pin button. The root element carries the classes the Angular host
 * had (`toolbar-enabled`, `toolbar-pinned`, `toolbar-revealed`,
 * `with-title-inset`) and the terminal background color.
 */
export function BaseTerminalTabView<T extends BaseTerminalTabComponent<any>> (props: BaseTerminalTabViewProps<T>): JSX.Element {
    const tab = props.tab
    let content!: HTMLDivElement

    onSettled(() => {
        tab.attachView(content)
    })

    return <div
        ref={props.ref}
        class={['terminal-tab', props.class, {
            'toolbar-enabled': tab.enableToolbar,
            'toolbar-pinned': tab.pinToolbar,
            'toolbar-revealed': tab.revealToolbar,
            'with-title-inset': tab.hasTitleInset,
            animated: !!tab.config.store.accessibility.animations,
        }]}
        style={{ 'background-color': tab.backgroundColor ?? undefined }}
    >
        <div class='terminal-tab-toolbar-spacer' />
        <div class='content' ref={content} style={{ opacity: tab.frontendIsReady ? 1 : 0 }} />
        <Show when={tab.showSearchPanel && tab.frontend}>
            <SearchPanel tab={tab} class={tab.hasFocus ? undefined : 'tw:hidden'} onClose={() => tab.hideSearch()} />
        </Show>
        <Show when={tab.enableToolbar && !tab.pinToolbar}>
            <Button
                variant='ghost'
                size='sm'
                class='toolbar-pin-button'
                onClick={() => tab.togglePinToolbar()}
                onMouseEnter={() => tab.showToolbar()}
                onMouseLeave={() => tab.hideToolbar()}
            >
                <i class='nf nf-fa-wrench' />
            </Button>
        </Show>
        {props.children}
    </div>
}
