import { Component, For, createContext, createSignal, untrack, useContext } from 'solid-js'
import { Dialog } from '@kobalte/core/dialog'
import type { JSX } from '@solidjs/web'
import { Injectable, Injector, InjectorProvider, Provider, inject, useInjector } from '../di'

export interface ModalOptions {
    /** Bootstrap dialog size */
    size?: 'sm' | 'lg' | 'xl'
    /** `'static'`: clicks outside do not dismiss. `false`: no backdrop element. Default `true` */
    backdrop?: boolean | 'static'
    /** Escape dismisses the modal. Default `true` */
    keyboard?: boolean
    centered?: boolean
    scrollable?: boolean
    fullscreen?: boolean | 'sm' | 'md' | 'lg' | 'xl' | 'xxl'
    /** Extra class on the `.modal` element (NgbModal `windowClass`) */
    windowClass?: string
    /** Extra class on `.modal-dialog` */
    modalDialogClass?: string
    backdropClass?: string
    /** Injector for the modal subtree; defaults to the one that rendered `<ModalHost>` */
    injector?: Injector
    /** Shortcut for a child injector with these providers */
    providers?: Provider[]
    /** Called before dismissal (Escape, outside click); return false to keep the modal open */
    beforeDismiss?: () => boolean | Promise<boolean>
    ariaLabelledBy?: string
    ariaDescribedBy?: string
}

/** What `ModalService.open()` returns; mirrors `NgbModalRef` */
export interface ModalRef<R = unknown> {
    /** Resolves with `close(result)`, rejects with `dismiss(reason)` (like NgbModal) */
    readonly result: Promise<R>
    close (result?: R): void
    dismiss (reason?: unknown): void
    readonly closed: boolean
}

/** Handle a modal component uses to finish itself (replaces `NgbActiveModal`) */
export interface ActiveModal<R = unknown> {
    close (result?: R): void
    dismiss (reason?: unknown): void
}

/** Reasons passed to `dismiss()` by the modal itself (NgbModal's `ModalDismissReasons`) */
export enum ModalDismissReasons {
    BackdropClick = 0,
    Esc = 1,
}

interface ModalEntry {
    id: number
    component: Component<any>
    props: Record<string, unknown>
    options: ModalOptions
    ref: ModalRef<any>
    active: ActiveModal<any>
}

const ActiveModalContext = createContext<ActiveModal<any> | null>(null)

/**
 * The modal this component is rendered in. Replaces injecting `NgbActiveModal`:
 *
 * ```tsx
 * const modal = useActiveModal<string>()
 * <button onClick={() => modal.close(value())}>OK</button>
 * ```
 */
export function useActiveModal<R = unknown> (): ActiveModal<R> {
    const modal = useContext(ActiveModalContext)
    if (!modal) {
        throw new Error('useActiveModal(): not inside a modal opened with ModalService')
    }
    return modal
}

/**
 * Opens components as Bootstrap-styled modals on top of Kobalte's Dialog
 * (focus trap, Escape, outside clicks, stacking, aria). Replaces `NgbModal`:
 *
 * ```ts
 * const modal = this.modals.open(PromptModal, { prompt: 'Name', value: 'x' })
 * const result = await modal.result.catch(() => null)
 * ```
 *
 * `<ModalHost />` must be rendered once (the app root does it).
 */
@Injectable({ providedIn: 'root' })
export class ModalService {
    private nextId = 1
    private stackSignal = createSignal<ModalEntry[]>([])

    /** Open modals, bottom to top */
    get stack (): readonly ModalEntry[] {
        return this.stackSignal[0]()
    }

    /** Number of open modals; reactive */
    get count (): number {
        return this.stackSignal[0]().length
    }

    hasOpenModals (): boolean {
        return this.entries.length > 0
    }

    open<P extends Record<string, any>, R = unknown> (component: Component<P>, props?: P, options: ModalOptions = {}): ModalRef<R> {
        let resolve!: (value: R) => void
        let reject!: (reason: unknown) => void
        const result = new Promise<R>((res, rej) => {
            resolve = res
            reject = rej
        })
        // An unobserved dismissal is not an unhandled rejection: the common
        // pattern `modal.result.then(...)` ignores dismissals, as with NgbModal.
        result.catch(() => null)

        let closed = false
        const id = this.nextId++
        // Like NgbModal: give focus back to what had it (e.g. the terminal) once the
        // modal is gone. The dialog unmounts instead of closing, so Kobalte's own
        // restore never runs.
        const previousFocus = typeof document !== 'undefined' && document.activeElement instanceof HTMLElement && document.activeElement !== document.body
            ? document.activeElement
            : null
        const finish = () => {
            if (closed) {
                return false
            }
            closed = true
            this.entries = this.entries.filter(x => x.id !== id)
            this.stackSignal[1](this.entries)
            if (previousFocus) {
                setTimeout(() => {
                    const active = document.activeElement
                    if (previousFocus.isConnected && (!active || active === document.body || !active.isConnected)) {
                        previousFocus.focus()
                    }
                })
            }
            return true
        }
        const ref: ModalRef<R> = {
            result,
            get closed () {
                return closed
            },
            close: (value?: R) => {
                if (finish()) {
                    resolve(value as R)
                }
            },
            dismiss: (reason?: unknown) => {
                if (finish()) {
                    reject(reason)
                }
            },
        }
        const entry: ModalEntry = {
            id,
            component,
            props: props ?? {},
            options,
            ref,
            // eslint-disable-next-line @typescript-eslint/unbound-method -- both are arrow functions (see `ref` above)
            active: { close: ref.close, dismiss: ref.dismiss },
        }
        this.entries = [...this.entries, entry]
        this.stackSignal[1](this.entries)
        return ref
    }

    dismissAll (reason?: unknown): void {
        for (const entry of [...this.entries].reverse()) {
            entry.ref.dismiss(reason)
        }
    }

    // plain mirror of the signal: writes are staged until the next flush, but
    // open()/close() must see their own changes immediately
    private entries: ModalEntry[] = []
}

const BASE_Z_INDEX = 1050

/** Renders the modal stack. Place once near the root, inside `<InjectorProvider>`. */
export function ModalHost (): JSX.Element {
    const modals = inject(ModalService)
    const hostInjector = useInjector()
    return <For each={modals.stack}>
        {(entry, index) => <ModalWindow entry={entry} index={index()} hostInjector={hostInjector} />}
    </For>
}

function ModalWindow (props: { entry: ModalEntry, index: number, hostInjector: Injector }): JSX.Element {
    // the entry is immutable for the lifetime of the window
    const entry = untrack(() => props.entry)
    const options = entry.options
    const Content = entry.component
    const injector = options.providers
        ? (options.injector ?? props.hostInjector).createChild(options.providers, 'modal')
        : options.injector ?? props.hostInjector
    if (options.providers) {
        void entry.ref.result.finally(() => injector.destroy()).catch(() => null)
    }

    const tryDismiss = async (reason: ModalDismissReasons) => {
        if (options.beforeDismiss && !await options.beforeDismiss()) {
            return
        }
        entry.ref.dismiss(reason)
    }

    const zIndex = () => BASE_Z_INDEX + props.index * 10

    return <Dialog
        open
        modal
        preventScroll={false}
        onOpenChange={open => {
            if (!open) {
                tryDismiss(ModalDismissReasons.BackdropClick)
            }
        }}
    >
        <Dialog.Portal>
            {options.backdrop !== false && <div
                class={['modal-backdrop', 'fade', 'show', options.backdropClass]}
                style={{ 'z-index': zIndex() }}
            />}
            <div
                class={['modal', 'fade', 'show', 'd-block', options.windowClass]}
                style={{ 'z-index': zIndex() + 1 }}
                role='presentation'
            >
                <div class={[
                    'modal-dialog',
                    options.size && `modal-${options.size}`,
                    options.modalDialogClass,
                    {
                        'modal-dialog-centered': !!options.centered,
                        'modal-dialog-scrollable': !!options.scrollable,
                        'modal-fullscreen': options.fullscreen === true,
                    },
                    typeof options.fullscreen === 'string' && `modal-fullscreen-${options.fullscreen}-down`,
                ]}>
                    <Dialog.Content
                        class='modal-content'
                        aria-labelledby={options.ariaLabelledBy}
                        aria-describedby={options.ariaDescribedBy}
                        onEscapeKeyDown={event => {
                            event.preventDefault()
                            if (options.keyboard !== false) {
                                tryDismiss(ModalDismissReasons.Esc)
                            }
                        }}
                        onPointerDownOutside={event => {
                            event.preventDefault()
                            if (options.backdrop !== 'static' && options.backdrop !== false) {
                                tryDismiss(ModalDismissReasons.BackdropClick)
                            }
                        }}
                        onFocusOutside={event => event.preventDefault()}
                        onOpenAutoFocus={(event: Event) => {
                            // Kobalte focuses the first tabbable element (e.g. a dropdown toggle in the
                            // header); prefer an element marked by the `autofocus` ref, like NgbModal did
                            const target = (event.currentTarget as HTMLElement|null)?.querySelector<HTMLElement>('[data-autofocus]')
                            if (target) {
                                event.preventDefault()
                                target.focus()
                            }
                        }}
                    >
                        <InjectorProvider value={injector}>
                            <ActiveModalContext value={entry.active}>
                                <Content {...entry.props} />
                            </ActiveModalContext>
                        </InjectorProvider>
                    </Dialog.Content>
                </div>
            </div>
        </Dialog.Portal>
    </Dialog>
}
