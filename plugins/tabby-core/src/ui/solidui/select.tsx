import { createMemo, createSignal, omit, onCleanup, onSettled } from 'solid-js'
import { Select as KSelect } from '@kobalte/core/select'
import type { JSX } from '@solidjs/web'
import { inputClass } from './input'

/** A choice of a `Select` */
export interface SelectOption<T> {
    value: T
    label: string
    disabled?: boolean
}

/** Props of `Select` */
export interface SelectProps<T> {
    value: T
    options: readonly SelectOption<T>[]
    /** Runs when a different option is picked */
    onChange: (value: T) => void
    /** Classes for the trigger, which takes the place of the old `<select>` */
    class?: string
    /** The trigger's id, so a `<label for>` points at it */
    id?: string
    disabled?: boolean
    placeholder?: JSX.Element
    title?: string
    'aria-label'?: string
    'aria-labelledby'?: string
    'data-testid'?: string
}

interface Item {
    key: string
    label: string
    disabled: boolean
}

const TRIGGER = 'sui-select tw:pe-8 tw:cursor-pointer tw:items-center tw:text-left tw:data-expanded:outline-2 tw:data-expanded:outline-ring'
const CONTENT = 'tabby-select-content tw:z-[2000] tw:min-w-(--kb-popper-anchor-width) tw:max-w-[min(32rem,var(--kb-popper-content-available-width))] tw:overflow-hidden tw:rounded-md tw:border tw:border-solid tw:border-border tw:bg-popover tw:text-sm tw:text-popover-foreground tw:shadow-md tw:outline-none'
const ITEM = 'tabby-select-item tw:relative tw:flex tw:w-full tw:cursor-pointer tw:select-none tw:items-center tw:gap-2 tw:rounded-sm tw:py-1.5 tw:ps-2 tw:pe-8 tw:text-popover-foreground tw:outline-none tw:data-highlighted:bg-accent tw:data-disabled:pointer-events-none tw:data-disabled:opacity-50'

/** The visible label of a trigger with no aria-label: its `<label for>`, else the settings row's title */
function findLabel (trigger: HTMLElement): HTMLElement|null {
    const label = trigger.id ? document.querySelector<HTMLElement>(`label[for="${CSS.escape(trigger.id)}"]`) : null
    return label ?? trigger.closest('.form-line')?.querySelector<HTMLElement>(':scope > .header > .title') ?? null
}

let labelCounter = 0

/**
 * SolidUI's Select on Kobalte: a button that opens a listbox, with arrow keys,
 * typeahead, Home/End and Escape. Values may be of any type: items are keyed by index.
 */
export function Select<T> (props: SelectProps<T>): JSX.Element {
    const items = createMemo<Item[]>(() => props.options.map((o, i) => ({ key: String(i), label: o.label, disabled: !!o.disabled })))
    const selected = () => {
        const index = props.options.findIndex(o => Object.is(o.value, props.value))
        return index < 0 ? null : items()[index] ?? null
    }
    const [contextLabel, setContextLabel] = createSignal<string>()
    let trigger!: HTMLButtonElement
    onSettled(() => {
        if (props['aria-label'] || props['aria-labelledby']) {
            return
        }
        const label = findLabel(trigger)
        if (label) {
            label.id ||= `tabby-select-label-${++labelCounter}`
            setContextLabel(label.id)
        }
    })

    return <KSelect<Item>
        class='tabby-select tw:contents'
        options={items()}
        optionValue='key'
        optionTextValue='label'
        optionDisabled='disabled'
        value={selected()}
        onChange={item => {
            const option = item && props.options[Number(item.key)]
            // Kobalte may echo the controlled value back; only real changes reach the caller
            if (option && !Object.is(option.value, props.value)) {
                props.onChange(option.value)
            }
        }}
        disallowEmptySelection
        disabled={props.disabled}
        placeholder={props.placeholder}
        placement='bottom-start'
        gutter={4}
        preventScroll={false}
        itemComponent={itemProps =>
            <KSelect.Item item={itemProps.item} class={ITEM}>
                <KSelect.ItemLabel class='tw:truncate'>{itemProps.item.rawValue.label}</KSelect.ItemLabel>
                <KSelect.ItemIndicator class='tw:absolute tw:end-2 tw:inline-flex tw:items-center'>
                    <i class='nf nf-fa-check tw:text-xs' />
                </KSelect.ItemIndicator>
            </KSelect.Item>
        }
    >
        <KSelect.Trigger
            ref={trigger}
            id={props.id}
            title={props.title}
            aria-label={props['aria-label']}
            aria-labelledby={props['aria-labelledby'] ?? contextLabel()}
            data-testid={props['data-testid']}
            class={inputClass(TRIGGER, props.class)}
        >
            <KSelect.Value<Item> class='tw:min-w-0 tw:flex-1 tw:truncate tw:data-placeholder-shown:text-muted-foreground'>
                {state => state.selectedOption()?.label}
            </KSelect.Value>
        </KSelect.Trigger>
        <KSelect.Portal>
            <KSelect.Content class={CONTENT}>
                <KSelect.Listbox class='tw:max-h-[min(20rem,var(--kb-popper-content-available-height))] tw:overflow-y-auto tw:p-1 tw:outline-none' />
            </KSelect.Content>
        </KSelect.Portal>
    </KSelect>
}

/** Props of `NativeSelect` */
export type NativeSelectProps = JSX.SelectHTMLAttributes<HTMLSelectElement> & { class?: string }

type Watched = { _$selectWatched?: true }

const text = (value: unknown) => typeof value === 'string' ? value : undefined

/** Makes property writes on `el` call `onWrite`: Solid sets `selected` and `value` as properties, which no observer sees */
function reportWrites (el: HTMLElement & Watched, proto: object, names: string[], onWrite: () => void) {
    if (el._$selectWatched) {
        return
    }
    el._$selectWatched = true
    for (const name of names) {
        const descriptor = Object.getOwnPropertyDescriptor(proto, name)
        if (!descriptor?.set || !descriptor.get) {
            continue
        }
        Object.defineProperty(el, name, {
            configurable: true,
            get () { return descriptor.get!.call(this) },
            set (value) {
                descriptor.set!.call(this, value)
                onWrite()
            },
        })
    }
}

/**
 * The `<select>` API drawn as a SolidUI Select. Callers keep writing `<option>`
 * children and reading `e.currentTarget.value` / `selectedIndex` in `onChange`:
 * the options live in a hidden native `<select>`, which receives the change events.
 */
export function NativeSelect (props: NativeSelectProps): JSX.Element {
    const rest = omit(props, 'class', 'id', 'children', 'title', 'aria-label', 'aria-labelledby', 'data-testid' as any)
    const [version, setVersion] = createSignal(0)
    let queued = false
    const changed = () => {
        if (!queued) {
            queued = true
            queueMicrotask(() => {
                queued = false
                setVersion(v => v + 1)
            })
        }
    }

    const native = <select {...rest} hidden data-testid={(props as any)['data-testid']}>{props.children}</select> as HTMLSelectElement
    reportWrites(native, HTMLSelectElement.prototype, ['value', 'selectedIndex'], changed)
    const watchOptions = () => {
        for (const option of Array.from(native.options)) {
            reportWrites(option, HTMLOptionElement.prototype, ['selected', 'value', 'label', 'disabled', 'text'], changed)
        }
    }
    watchOptions()
    const observer = new MutationObserver(() => {
        watchOptions()
        changed()
    })
    observer.observe(native, { childList: true, subtree: true, characterData: true, attributes: true })
    onCleanup(() => observer.disconnect())

    const options = createMemo(() => {
        version()
        return Array.from(native.options).map((option, index) => ({ value: index, label: option.label, disabled: option.disabled }))
    })
    const selectedIndex = () => {
        version()
        return native.selectedIndex
    }

    return <>
        {native}
        <Select
            options={options()}
            value={selectedIndex()}
            onChange={index => {
                native.selectedIndex = index
                native.dispatchEvent(new Event('input', { bubbles: true }))
                native.dispatchEvent(new Event('change', { bubbles: true }))
            }}
            class={props.class}
            id={text(props.id)}
            disabled={(version(), native.disabled)}
            title={text(props.title)}
            aria-label={text(props['aria-label'])}
            aria-labelledby={text(props['aria-labelledby'])}
        />
    </>
}
