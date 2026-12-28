import { For, Show, createEffect, createSignal, omit, onCleanup, untrack } from 'solid-js'
import { Portal } from '@solidjs/web'
import { ITEM, MENU } from './dropdown'
import { cn } from './solidui/utils'
import type { JSX } from '@solidjs/web'
import { attachFloating } from './floating'

let nextId = 0

/** Returns the suggestions for the typed text */
export type TypeaheadSearch<T> = (term: string) => readonly T[] | Promise<readonly T[]>

/** Props of `Typeahead` */
export interface TypeaheadProps<T> extends Omit<JSX.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'onSelect' | 'onInput'> {
    /** Text in the input */
    value: string
    /** Called on typing and when a suggestion is picked (with its `inputFormatter` text) */
    onChange: (value: string) => void
    /**
     * Suggestions for a term. Replaces ngbTypeahead's
     * `(text$: Observable<string>) => Observable<T[]>`; debounce by returning a
     * promise if needed. Return `[]` to close the popup.
     */
    search: TypeaheadSearch<T>
    /** Text of a suggestion in the popup (ngbTypeahead `resultFormatter`) */
    resultFormatter?: (item: T) => string
    /** Text put in the input when a suggestion is picked (ngbTypeahead `inputFormatter`) */
    inputFormatter?: (item: T) => string
    /** Custom rendering of a suggestion (ngbTypeahead `resultTemplate`) */
    renderResult?: (item: T, term: string) => JSX.Element
    /** Called after a suggestion is picked (ngbTypeahead `selectItem`) */
    onSelectItem?: (item: T) => void
    /**
     * Show suggestions as soon as the input is focused, for the current text
     * (replaces the `alwaysVisibleTypeahead` directive)
     */
    openOnFocus?: boolean
    /** Highlight the first suggestion so Enter picks it, default true */
    focusFirst?: boolean
    /** Maximum number of suggestions shown, default 50 */
    limit?: number
    /** Extra class on the popup */
    popupClass?: string
    /** Receives the input element */
    ref?: (el: HTMLInputElement) => void
}

/**
 * Text input with a suggestion popup (replaces `[ngbTypeahead]`).
 * Keyboard: ArrowUp/ArrowDown move, Enter/Tab pick, Escape closes.
 *
 * ```tsx
 * <Typeahead
 *     class={inputClass()}
 *     value={host()}
 *     onChange={setHost}
 *     search={term => knownHosts.filter(x => x.includes(term))}
 *     openOnFocus
 * />
 * ```
 */
export function Typeahead<T> (props: TypeaheadProps<T>): JSX.Element {
    const id = `tabby-typeahead-${++nextId}`
    const rest = omit(props, 'value', 'onChange', 'search', 'resultFormatter', 'inputFormatter', 'renderResult',
        'onSelectItem', 'openOnFocus', 'focusFirst', 'limit', 'popupClass', 'ref', 'onKeyDown', 'onFocus', 'onBlur')
    const [results, setResults] = createSignal<readonly T[]>([])
    const [open, setOpen] = createSignal(false)
    const [active, setActive] = createSignal(-1)
    const [term, setTerm] = createSignal('')
    let input!: HTMLInputElement
    let requestId = 0

    const format = (item: T) => (props.resultFormatter ?? props.inputFormatter ?? String)(item)

    const runSearch = async (text: string) => {
        const current = ++requestId
        let found: readonly T[]
        try {
            found = await props.search(text)
        } catch (error) {
            console.error('Typeahead search failed:', error)
            found = []
        }
        if (current !== requestId) {
            return
        }
        found = found.slice(0, props.limit ?? 50)
        setTerm(text)
        setResults(found)
        setActive(found.length && props.focusFirst !== false ? 0 : -1)
        setOpen(found.length > 0 && document.activeElement === input)
    }

    const close = () => {
        requestId++
        setOpen(false)
        setActive(-1)
    }

    const pick = (item: T) => {
        const text = (props.inputFormatter ?? props.resultFormatter ?? String)(item)
        input.value = text
        props.onChange(text)
        props.onSelectItem?.(item)
        close()
    }

    const onKeyDown = (event: KeyboardEvent) => {
        const count = untrack(results).length
        if (untrack(open) && count) {
            if (event.key === 'ArrowDown') {
                event.preventDefault()
                setActive(i => (i + 1) % count)
                return
            }
            if (event.key === 'ArrowUp') {
                event.preventDefault()
                setActive(i => (i <= 0 ? count : i) - 1)
                return
            }
            if (event.key === 'Enter' || event.key === 'Tab') {
                const index = untrack(active)
                if (index >= 0) {
                    event.preventDefault()
                    pick(untrack(results)[index])
                    return
                }
            }
            if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                close()
                return
            }
        }
        callHandler(props.onKeyDown, event)
    }

    let popup: HTMLDivElement | undefined
    createEffect(open, isOpen => {
        if (!isOpen || !popup) {
            return
        }
        return attachFloating(input, popup, { placement: 'bottom-start', offset: 2, matchWidth: true })
    })

    const onDocumentPointerDown = (event: PointerEvent) => {
        const target = event.target as Node
        if (!input.contains(target) && !popup?.contains(target)) {
            close()
        }
    }
    document.addEventListener('pointerdown', onDocumentPointerDown)
    onCleanup(() => document.removeEventListener('pointerdown', onDocumentPointerDown))

    return <>
        <input
            {...rest}
            ref={el => {
                input = el
                props.ref?.(el)
            }}
            type={props.type ?? 'text'}
            autocomplete='off'
            role='combobox'
            aria-autocomplete='list'
            aria-expanded={open() ? 'true' : 'false'}
            aria-controls={open() ? id : undefined}
            aria-activedescendant={open() && active() >= 0 ? `${id}-${active()}` : undefined}
            value={props.value}
            onInput={event => {
                const text = event.currentTarget.value
                props.onChange(text)
                runSearch(text)
            }}
            onFocus={event => {
                if (props.openOnFocus) {
                    runSearch(event.currentTarget.value)
                }
                callHandler(props.onFocus, event)
            }}
            onBlur={event => {
                callHandler(props.onBlur, event)
            }}
            onKeyDown={onKeyDown}
        />
        <Show when={open()}>
            <Portal>
                <div
                    ref={el => {
                        popup = el
                    }}
                    id={id}
                    role='listbox'
                    class={cn(MENU, 'tabby-typeahead', props.popupClass)}
                >
                    <For each={results()}>
                        {(item, index) => <button
                            type='button'
                            id={`${id}-${index()}`}
                            role='option'
                            aria-selected={index() === active() ? 'true' : 'false'}
                            class={cn(ITEM, index() === active() && 'tw:bg-accent')}
                            onPointerDown={event => event.preventDefault()}
                            onMouseEnter={() => setActive(index())}
                            onClick={() => pick(item)}
                        >
                            {props.renderResult ? props.renderResult(item, term()) : format(item)}
                        </button>}
                    </For>
                </div>
            </Portal>
        </Show>
    </>
}

function callHandler<E extends Event> (handler: unknown, event: E): void {
    if (typeof handler === 'function') {
        handler(event)
    } else if (Array.isArray(handler) && typeof handler[0] === 'function') {
        handler[0](handler[1], event)
    }
}
