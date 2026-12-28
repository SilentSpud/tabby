import { createMemo, createSignal, For, Show, untrack } from 'solid-js'
import { firstBy } from 'thenby'
import FuzzySearch from 'fuzzy-search'
import type { SelectorOption } from '../api/selector'
import { autofocus } from '../ui/refs'
import { ModalBody, useActiveModal } from '../ui/modal'
import { CommandGroup, CommandGroupLabel, CommandInput, CommandItem, CommandList, CommandMenu, Kbd } from '../ui/solidui'
import { ProfileIcon } from './profileIcon.component'
import './selectorModal.component.css'

/** Props of `SelectorModal` */
export interface SelectorModalProps<T = unknown> {
    name: string
    options: SelectorOption<T>[]
    selectedIndex?: number
}

export function filterSelectorOptions<T> (options: SelectorOption<T>[], filter: string): SelectorOption<T>[] {
    const f = filter.trim().toLowerCase()
    if (!f) {
        return options.slice().sort(
            firstBy<SelectorOption<T>, number>(x => x.weight ?? 0)
                .thenBy<string>(x => x.group ?? '')
                .thenBy<string>(x => x.name),
        ).filter(x => !x.freeInputPattern)
    }
    const result = new FuzzySearch(options, ['name', 'group', 'description'], { sort: true }).search(f)
    options.filter(x => x.freeInputPattern).sort(firstBy<SelectorOption<T>, number>(x => x.weight ?? 0)).forEach(freeOption => {
        if (!result.includes(freeOption)) {
            result.push(freeOption)
        }
    })
    return result
}

interface Section<T> {
    group?: string
    options: { option: SelectorOption<T>, index: number }[]
}

/**
 * Solid port of SelectorModalComponent (the profile selector).
 * Closes with the chosen option's `result` and then runs its `callback`;
 * Escape dismisses.
 */
export function SelectorModal<T> (props: SelectorModalProps<T>) {
    const modal = useActiveModal<T | undefined>()
    const [filter, setFilter] = createSignal('')
    const [selected, setSelected] = createSignal(untrack(() => props.selectedIndex ?? 0))
    const filtered = createMemo(() => filterSelectorOptions(props.options, filter()))
    const hasGroups = () => props.options.some(x => x.group)
    // Fuzzy results can interleave groups, so each run of one group gets its own heading, as before
    const sections = createMemo(() => {
        const result: Section<T>[] = []
        filtered().forEach((option, index) => {
            const last = result[result.length - 1]
            if (last && last.group === option.group) {
                last.options.push({ option, index })
            } else {
                result.push({ group: option.group, options: [{ option, index }] })
            }
        })
        return result
    })
    // Stable item values: positions shift on every keystroke
    const ids = new WeakMap<SelectorOption<T>, string>()
    let nextId = 0
    const idOf = (option: SelectorOption<T>) => {
        let id = ids.get(option)
        if (!id) {
            id = `option-${nextId++}`
            ids.set(option, id)
        }
        return id
    }
    const items = new WeakMap<SelectorOption<T>, HTMLElement>()
    let preventEdit = false

    const optionText = (option: SelectorOption<T>) => option.freeInputPattern
        ? option.freeInputPattern.replace('%s', filter())
        : option.name
    const canEditSelected = () => !filter() && !!filtered()[selected()]?.freeInputEquivalent && props.options.some(x => x.freeInputPattern)
    const select = (option: SelectorOption<T>) => {
        const query = filter()
        modal.close(option.result)
        setTimeout(() => option.callback?.(query))
    }
    const updateFilter = (value: string) => {
        setFilter(value)
        const count = filterSelectorOptions(props.options, value).length
        setSelected(i => Math.max(0, Math.min(count - 1, i)))
    }
    const highlighted = () => {
        const option = filtered()[selected()]
        return option ? idOf(option) : null
    }

    // Arrows, the pointer and clicks are CommandMenu's; paging, Enter and Escape keep the old palette's rules
    const onKeyDown = (event: KeyboardEvent) => {
        const options = filtered()
        if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            modal.dismiss()
            return
        }
        if (!options.length) {
            return
        }
        let index = selected()
        if (event.key === 'PageUp' || event.key === 'ArrowUp' && event.metaKey) {
            index -= Math.min(10, Math.max(1, index))
        } else if (event.key === 'PageDown' || event.key === 'ArrowDown' && event.metaKey) {
            index += Math.min(10, Math.max(1, options.length - index - 1))
        } else if (event.key === 'Enter') {
            event.preventDefault()
            select(options[index])
            return
        } else {
            if (event.key === 'Backspace' && !preventEdit) {
                if (canEditSelected()) {
                    event.preventDefault()
                    updateFilter(options[index].freeInputEquivalent!)
                    return
                }
                preventEdit = true
            }
            return
        }
        event.preventDefault()
        index = (index + options.length) % options.length
        setSelected(index)
        items.get(options[index])?.scrollIntoView?.({ block: 'nearest' })
    }

    const Item = (p: { option: SelectorOption<T>, index: number }) => {
        const active = () => selected() === p.index
        return <CommandItem
            class='selector-option tw:py-2.5'
            value={idOf(p.option)}
            label={optionText(p.option)}
            ref={(el: HTMLElement) => { items.set(p.option, el) }}
            onSelect={() => select(p.option)}
        >
            <ProfileIcon icon={p.option.icon} color={p.option.color} />
            <div class='title tw:me-2'>{optionText(p.option)}</div>
            <Show when={p.option.description !== optionText(p.option)}>
                <div class='description no-wrap tw:text-muted-foreground'>{p.option.description}</div>
            </Show>
            <div class='tw:ms-auto' />
            <Show when={active() && canEditSelected()}>
                <Kbd class='tw:ms-2'>BACKSPACE<i class='nf nf-fa-pencil' /></Kbd>
            </Show>
            <Show when={active()}>
                <Kbd class='tw:ms-2'>ENTER<i class='nf nf-fa-arrow_right' /></Kbd>
            </Show>
        </CommandItem>
    }

    return <ModalBody class='selector-modal tw:p-0'>
        <CommandMenu
            class='tw:rounded-lg tw:bg-transparent'
            filter={false}
            loop
            query={filter()}
            onQueryChange={updateFilter}
            value={highlighted()}
            onValueChange={value => {
                const index = filtered().findIndex(x => idOf(x) === value)
                if (index >= 0) {
                    setSelected(index)
                }
            }}
        >
            <CommandInput
                wrapperClass='tw:h-10'
                class='tw:h-10 tw:text-base'
                ref={autofocus}
                aria-label={props.name}
                placeholder={props.name}
                onKeyDown={onKeyDown}
                onKeyUp={(e: KeyboardEvent) => {
                    if (e.key === 'Backspace') {
                        preventEdit = false
                    }
                }}
            />
            <CommandList class='selector-options'>
                <For each={sections()}>{section =>
                    <Show when={hasGroups()} fallback={<For each={section.options}>{x => <Item option={x.option} index={x.index} />}</For>}>
                        <CommandGroup class='tw:p-0'>
                            <Show when={section.group}>
                                <CommandGroupLabel class='group-header'>{section.group}</CommandGroupLabel>
                            </Show>
                            <For each={section.options}>{x => <Item option={x.option} index={x.index} />}</For>
                        </CommandGroup>
                    </Show>
                }</For>
            </CommandList>
        </CommandMenu>
    </ModalBody>
}
