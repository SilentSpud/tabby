import { Component, For, createContext, createSignal, omit, untrack, useContext } from 'solid-js'
import { Dialog } from '@kobalte/core/dialog'
import type { JSX } from '@solidjs/web'
import { Injectable, Injector, InjectorProvider, Provider, inject, useInjector } from '../di'
import { cn } from './solidui/utils'
import { useTranslate } from './i18n'

/** Options of `ModalService.open()` */
export interface ModalOptions {
    /** Dialog width: 300, 500 (default), 800 or 1140px */
    size?: 'sm' | 'lg' | 'xl'
    /** `'static'`: clicks outside do not dismiss. `false`: no backdrop element. Default `true` */
    backdrop?: boolean | 'static'
    /** Escape dismisses the modal. Default `true` */
    keyboard?: boolean
    centered?: boolean
    scrollable?: boolean
    fullscreen?: boolean | 'sm' | 'md' | 'lg' | 'xl' | 'xxl'
    /** Extra class on the `.tabby-modal` element (NgbModal `windowClass`) */
    windowClass?: string
    /** Extra class on `.tabby-modal-dialog` */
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
    /** Closes the modal and resolves `result`; ignored if already closed */
    close (result?: R): void
    /** Closes the modal and rejects `result`; ignored if already closed */
    dismiss (reason?: unknown): void
    readonly closed: boolean
}

/** Handle a modal component uses to finish itself (replaces `NgbActiveModal`) */
export interface ActiveModal<R = unknown> {
    /** Closes this modal, resolving the opener's `result` */
    close (result?: R): void
    /** Closes this modal, rejecting the opener's `result` */
    dismiss (reason?: unknown): void
    /**
     * Adds a check that Escape and outside clicks run after `beforeDismiss`;
     * resolving `false` keeps the modal open. `dismiss()` itself skips it.
     * Returns a remover.
     */
    guardDismiss (guard: () => boolean | Promise<boolean>): () => void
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
    guards: Set<() => boolean | Promise<boolean>>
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
 * Opens components as modals on top of Kobalte's Dialog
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

    /** Whether any modal is open; unlike `count` it is current before the next flush */
    hasOpenModals (): boolean {
        return this.entries.length > 0
    }

    /** Shows `component` in a new modal on top of the others; `props` are passed to it */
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
        const guards = new Set<() => boolean | Promise<boolean>>()
        const entry: ModalEntry = {
            id,
            component,
            props: props ?? {},
            options,
            ref,
            active: {
                // eslint-disable-next-line @typescript-eslint/unbound-method -- both are arrow functions (see `ref` above)
                close: ref.close,
                // eslint-disable-next-line @typescript-eslint/unbound-method
                dismiss: ref.dismiss,
                guardDismiss: guard => {
                    guards.add(guard)
                    return () => { guards.delete(guard) }
                },
            },
            guards,
        }
        this.entries = [...this.entries, entry]
        this.stackSignal[1](this.entries)
        return ref
    }

    /** Dismisses every open modal, topmost first, without running guards */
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

const SIZES = {
    sm: 'tw:max-w-[300px]',
    md: 'tw:max-w-[500px]',
    lg: 'tw:max-w-[800px]',
    xl: 'tw:max-w-[1140px]',
}

const FULLSCREEN = 'tw:m-0 tw:h-full tw:w-screen tw:max-w-none tw:[&>.tabby-modal-content]:h-full tw:[&>.tabby-modal-content]:rounded-none tw:[&>.tabby-modal-content]:border-0'

// Tailwind only sees literal class names, so each breakpoint is spelled out
const FULLSCREEN_BELOW = {
    sm: 'tw:max-sm:m-0 tw:max-sm:h-full tw:max-sm:w-screen tw:max-sm:max-w-none',
    md: 'tw:max-md:m-0 tw:max-md:h-full tw:max-md:w-screen tw:max-md:max-w-none',
    lg: 'tw:max-lg:m-0 tw:max-lg:h-full tw:max-lg:w-screen tw:max-lg:max-w-none',
    xl: 'tw:max-xl:m-0 tw:max-xl:h-full tw:max-xl:w-screen tw:max-xl:max-w-none',
    xxl: 'tw:max-2xl:m-0 tw:max-2xl:h-full tw:max-2xl:w-screen tw:max-2xl:max-w-none',
}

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

    // A guard may be waiting on a confirmation, whose own clicks and Escape reach this dialog too
    let dismissing = false
    const tryDismiss = async (reason: ModalDismissReasons) => {
        if (dismissing) {
            return
        }
        dismissing = true
        try {
            for (const guard of [options.beforeDismiss, ...entry.guards]) {
                if (guard && !await guard()) {
                    return
                }
            }
            entry.ref.dismiss(reason)
        } finally {
            dismissing = false
        }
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
                class={cn('tabby-modal-backdrop tw:fixed tw:inset-0 tw:bg-black/50', options.backdropClass)}
                style={{ 'z-index': zIndex() }}
            />}
            <div
                class={cn('tabby-modal tw:fixed tw:inset-0 tw:overflow-y-auto tw:outline-none', options.windowClass)}
                style={{ 'z-index': zIndex() + 1 }}
                role='presentation'
            >
                <div class={cn(
                    'tabby-modal-dialog tw:relative tw:mx-auto tw:my-7 tw:w-[calc(100%-1rem)]',
                    SIZES[options.size ?? 'md'],
                    options.centered && 'tw:flex tw:min-h-[calc(100%-3.5rem)] tw:items-center',
                    options.scrollable && 'tw:h-[calc(100%-3.5rem)] tw:[&>.tabby-modal-content]:max-h-full tw:[&>.tabby-modal-content]:overflow-hidden tw:[&_.tabby-modal-body]:overflow-y-auto',
                    options.fullscreen === true && FULLSCREEN,
                    typeof options.fullscreen === 'string' && FULLSCREEN_BELOW[options.fullscreen],
                    options.modalDialogClass,
                )}>
                    <Dialog.Content
                        class='tabby-modal-content tw:relative tw:flex tw:w-full tw:flex-col tw:rounded-lg tw:border tw:border-solid tw:border-border tw:bg-background tw:text-foreground tw:shadow-lg tw:outline-none'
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

type DivProps = JSX.HTMLAttributes<HTMLDivElement> & { class?: string }

/** Title row of a modal; put a `ModalTitle` and optionally a `ModalCloseButton` in it */
export function ModalHeader (props: DivProps): JSX.Element {
    const rest = omit(props, 'class')
    return <div {...rest} class={cn('tabby-modal-header tw:flex tw:shrink-0 tw:items-center tw:justify-between tw:gap-2 tw:px-4 tw:pb-2 tw:pt-4', props.class)} />
}

/** The modal's heading, for `ModalHeader` */
export function ModalTitle (props: JSX.HTMLAttributes<HTMLHeadingElement> & { class?: string }): JSX.Element {
    const rest = omit(props, 'class')
    return <h5 {...rest} class={cn('tabby-modal-title tw:m-0 tw:text-lg tw:font-semibold tw:leading-tight', props.class)} />
}

/** The content area between header and footer */
export function ModalBody (props: DivProps): JSX.Element {
    const rest = omit(props, 'class')
    return <div {...rest} class={cn('tabby-modal-body tw:relative tw:flex-auto tw:px-4 tw:py-2', props.class)} />
}

/** Button row; right-aligned */
export function ModalFooter (props: DivProps): JSX.Element {
    const rest = omit(props, 'class')
    return <div {...rest} class={cn('tabby-modal-footer tw:flex tw:shrink-0 tw:flex-wrap tw:items-center tw:justify-end tw:gap-2 tw:px-4 tw:pb-4 tw:pt-2', props.class)} />
}

/** The header's × button; replaces `.btn-close` */
export function ModalCloseButton (props: { onClick: () => void, class?: string }): JSX.Element {
    const t = useTranslate()
    return <button
        type='button'
        aria-label={t('Close')}
        class={cn('tabby-modal-close tw:inline-flex tw:size-7 tw:shrink-0 tw:cursor-pointer tw:items-center tw:justify-center tw:rounded-md tw:border-0 tw:bg-transparent tw:text-foreground tw:opacity-60 tw:hover:bg-accent tw:hover:opacity-100', props.class)}
        onClick={() => props.onClick()}
    >
        <svg viewBox='0 0 16 16' width='12' height='12' aria-hidden='true'><path d='M2 2l12 12M14 2L2 14' stroke='currentColor' stroke-width='2' stroke-linecap='round' /></svg>
    </button>
}
