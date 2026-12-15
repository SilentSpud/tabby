import './transfers.component.css'
import '../jsxTags'
import { createSignal, For, Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Badge, Button, ModalService, useService } from 'tabby-core'
import { SidebarPlusTransfersService, TransferEntry } from '../transfersRegistry.service'
import { SidebarPlusI18nService } from '../i18n'
import { ConfirmModal } from './confirmModal.component'

/**
 * The transfer list, at the bottom of the sidebar (or under the dock's file
 * list).
 *
 * Deliberately compact, one line per transfer. The list scrolls past its cap
 * rather than growing into the tree. The progress bar is a 2px track drawn
 * over the row's bottom edge, so the rows did not grow.
 *
 * Hidden entirely when there is nothing to show, like the active sessions and
 * tunnels blocks above it. Entries are plain objects the registry mutates on
 * its tick; the registry is a ReactiveController, so every read below goes
 * through it (`transfers.w(entry)`) to follow those changes.
 */
// Shared with the sidebar, whose resizable panel collapses along with the list
const [transfersCollapsed, setCollapsedSignal] = createSignal(window.localStorage.sidebarPlusTransfersCollapsed === 'true')
export { transfersCollapsed }
export function setTransfersCollapsed (next: boolean): void {
    setCollapsedSignal(next)
    window.localStorage.sidebarPlusTransfersCollapsed = next ? 'true' : 'false'
}

export function SidebarPlusTransfers (props: { onToggle?: () => void } = {}): JSX.Element {
    const transfers = useService(SidebarPlusTransfersService)
    const modals = useService(ModalService)
    const i18n = useService(SidebarPlusI18nService)
    const t = (key: string, params?: Record<string, any>) => i18n.t(key, params)
    const toggle = () => {
        if (props.onToggle) {
            props.onToggle()
        } else {
            setTransfersCollapsed(!transfersCollapsed())
        }
    }
    const collapsed = transfersCollapsed

    const confirm = (message: string, confirmLabel: string) =>
        modals.open(ConfirmModal, { message, confirmLabel, defaultButton: 'cancel' }).result.catch(() => false)

    /**
     * Asks before removing a still-running line, because removing one cancels
     * it (see `SidebarPlusTransfersService.remove()`).
     */
    const remove = async (entry: TransferEntry, event: MouseEvent) => {
        event.preventDefault()
        event.stopPropagation()
        if (entry.state === 'active') {
            if (!await confirm(t('Cancel "{name}" while it is running?', { name: entry.name }), t('Cancel the transfer'))) {
                return
            }
        }
        transfers.remove(entry)
    }

    /** The continuation shows up as a line of its own, so this one goes. */
    const resume = (entry: TransferEntry, event: MouseEvent) => {
        event.preventDefault()
        event.stopPropagation()
        const run = entry.transfer.resume
        transfers.remove(entry)
        run?.().catch(error => console.warn(`[tabby-sidebar] resuming ${entry.name} failed`, error))
    }

    /** Asks before clearing when something is still running, because clearing cancels it. */
    const clear = async () => {
        const active = transfers.activeCount
        if (active > 0) {
            const message = active === 1
                ? t('One transfer is still running. Clearing the list will cancel it. Continue?')
                : t('{count} transfers are still running. Clearing the list will cancel them. Continue?', { count: active })
            if (!await confirm(message, t('Clear and cancel'))) {
                return
            }
        }
        transfers.clear()
    }

    return <sidebar-plus-transfers>
        <Show when={transfers.entries.length}>
            <div class='sidebar-plus-transfers'>
                <div class='transfers-header'>
                    <button type='button' class='transfers-toggle' aria-expanded={collapsed() ? 'false' : 'true'} onClick={toggle}>
                        <div class={['nf nf-fw tw:me-1', { 'nf-fa-chevron_down': !collapsed(), 'nf-fa-chevron_right': collapsed() }]} />
                        <span>{t('Transfers')}</span>
                        <Badge
                            variant={transfers.activeCount > 0 ? 'default' : 'secondary'}
                            class='transfers-count'
                            title={transfers.summaryTitle}
                        >{transfers.summary}</Badge>
                    </button>
                    <Button
                        variant='ghost'
                        size='icon-sm'
                        class='transfer-clear'
                        onClick={() => void clear()}
                        title={t('Clear the list — running transfers will be cancelled')}
                        aria-label={t('Clear the list — running transfers will be cancelled')}
                    >
                        <div class='nf nf-fw nf-fa-broom' />
                    </Button>
                </div>
                <Show when={!collapsed()}>
                    <div class='transfers-list live-block-list'>
                        <For each={transfers.entries}>{entry => {
                            const e = () => transfers.w(entry)
                            return <div
                                class={['transfer-row', {
                                    'transfer-done': e().state === 'done',
                                    'transfer-cancelled': e().state === 'cancelled',
                                    'transfer-failed': e().state === 'failed' || e().state === 'unsound',
                                }]}
                                title={e().tooltip}
                            >
                                <div class={['nf nf-fw transfer-arrow', e().icon]} />
                                <span class='transfer-name no-wrap tw:me-auto'>{e().name}</span>
                                <Show when={e().otherSession}>
                                    <span class='transfer-session no-wrap' title={t('Belongs to another session ({label})', { label: e().sessionLabel })}>{e().sessionLabel}</span>
                                </Show>
                                <Show when={e().state === 'active'}>
                                    <span class='transfer-speed'>{e().speedLabel}</span>
                                    <span class='transfer-figure'>{e().percent}%</span>
                                </Show>
                                <Show when={e().state === 'done'}>
                                    <span class='transfer-figure'>{e().sizeLabel}</span>
                                </Show>
                                <Show when={e().state === 'handover'}>
                                    <span class='transfer-figure' title={t('Transfer finished — the system is still placing the file at its destination. The shown duration is an estimate: nothing signals when this copy ends.')}>{t('handing over to the system…')}</span>
                                </Show>
                                <Show when={e().state === 'cancelled'}>
                                    <span class='transfer-figure'>{t('cancelled')}</span>
                                </Show>
                                <Show when={e().state === 'failed'}>
                                    <span class='transfer-figure' title={e().failureReason}>{t('interrupted at {percent} %', { percent: e().percent })}</span>
                                </Show>
                                <Show when={e().state === 'unsound'}>
                                    <span class='transfer-figure' title={e().failureReason}>{t('incomplete at destination')}</span>
                                </Show>
                                <Show when={e().etaLabel}>
                                    <span class='transfer-eta' title={t('Estimated time remaining')}>~{e().etaLabel}</span>
                                </Show>
                                <span class='transfer-time' title={t('Elapsed time')}>{e().elapsedLabel}</span>
                                <Show when={(e().state === 'failed' || e().state === 'cancelled') && e().transfer.resume}>
                                    <Button variant='ghost' size='icon-sm' class='transfer-resume' onClick={ev => resume(entry, ev)} title={t('Resume this download')} aria-label={t('Resume this download')}>
                                        <div class='nf nf-fw nf-fa-rotate_right' />
                                    </Button>
                                </Show>
                                <Button
                                    variant='ghost'
                                    size='icon-sm'
                                    class='transfer-remove'
                                    onClick={ev => void remove(entry, ev)}
                                    title={e().state === 'active' ? t('Cancel this transfer and remove it') : t('Remove from the list')}
                                    aria-label={e().state === 'active' ? t('Cancel this transfer and remove it') : t('Remove from the list')}
                                >
                                    <div class='nf nf-fw nf-fa-trash' />
                                </Button>
                                <div class='transfer-progress'>
                                    <div class='transfer-progress-fill' style={{ width: `${e().percent}%` }} />
                                </div>
                            </div>
                        }}</For>
                    </div>
                </Show>
            </div>
        </Show>
    </sidebar-plus-transfers>
}
