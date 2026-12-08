import './sftpPanel.component.scss'
import './sftpBrowser.component.scss'
import '../jsxTags'
import { createEffect, onCleanup, onSettled, Show, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { useInjector, useService } from 'tabby-core'
import { SidebarPlusI18nService } from '../i18n'
import { SidebarPlusSftpComponent } from './sftpPanel.component'

export interface SidebarPlusSftpViewProps {
    /** Whether the host is showing the SFTP view (was the `active` input). */
    active: boolean
    /** The bound browser's close button, or the session gone: the host goes back to its profiles. */
    onClosed?: () => void
    /** Hands the controller over, for `unfreeze()` (was a @ViewChild). */
    api?: (ctrl: SidebarPlusSftpComponent) => void
    class?: string
    /** Set while the host shows something else (the sidebar's profile tree); the component stays mounted. */
    hidden?: boolean
}

/**
 * The SFTP view's host (`sidebar-plus-sftp`): header with the bound session
 * and the freeze pin, the waiting placeholder, and the container the cached
 * browsers are attached to (SidebarPlusSftpPanelCacheService). One instance
 * lives in the sidebar or in the right-hand dock.
 */
export function SidebarPlusSftpView (props: SidebarPlusSftpViewProps): JSX.Element {
    const ctrl = useInjector().instantiate(SidebarPlusSftpComponent)
    const i18n = useService(SidebarPlusI18nService)
    const t = (key: string) => i18n.t(key)
    let container!: HTMLDivElement

    untrack(() => props.api?.(ctrl))
    const sub = ctrl.closed.subscribe(() => props.onClosed?.())

    createEffect(() => !!props.active, active => {
        ctrl.active = active
    })
    onSettled(() => {
        ctrl.panelContainer = { nativeElement: container }
        ctrl.ngOnInit()
    })
    onCleanup(() => {
        sub.unsubscribe()
        ctrl.ngOnDestroy()
    })

    return <sidebar-plus-sftp class={props.class} hidden={props.hidden}>
        <div class='sftp-host d-flex flex-column'>
            <Show when={!ctrl.waiting}>
                <div class='sftp-bound-tab d-flex align-items-center'>
                    <div class='fa fa-fw fas fa-server me-1' />
                    <span class='no-wrap me-auto'>{ctrl.boundTabTitle}</span>
                    <a
                        class={['sftp-freeze-toggle', { active: ctrl.frozen }]}
                        href='#'
                        title={ctrl.frozen ? t('Frozen view — click to follow focus again') : t('Freeze view on this session')}
                        onClick={e => {
                            e.preventDefault()
                            ctrl.toggleFreeze()
                        }}
                    >
                        <div class='fa fa-fw fas fa-thumbtack' />
                    </a>
                </div>
            </Show>
            <Show when={ctrl.waiting}>
                <div class='sftp-waiting text-muted small'>
                    <div class='fa fa-fw fas fa-plug mb-2' />
                    <div>{t('Waiting for an active SSH session.')}</div>
                    <div class='mt-1'>{t('Open an SSH profile — the panel will follow the selected tab.')}</div>
                </div>
            </Show>
            {/* Hidden rather than removed while waiting: the cached browsers are re-attached to this very node. */}
            <div class='sftp-panel-container flex-grow-1' ref={container} hidden={ctrl.waiting} />
        </div>
    </sidebar-plus-sftp>
}
