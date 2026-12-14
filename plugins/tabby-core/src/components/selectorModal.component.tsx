import { createMemo, createSignal, For, Show, untrack } from 'solid-js'
import { firstBy } from 'thenby'
import FuzzySearch from 'fuzzy-search'
import type { SelectorOption } from '../api/selector'
import { autofocus } from '../ui/refs'
import { ModalBody, useActiveModal } from '../ui/modal'
import { Badge, Input, List, listItemClass } from '../ui/solidui'
import { ProfileIcon } from './profileIcon.component'
import './selectorModal.component.scss'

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

/**
 * Solid port of SelectorModalComponent (the profile / command selector).
 * Closes with the chosen option's `result` and then runs its `callback`;
 * Escape dismisses.
 */
export function SelectorModal<T> (props: SelectorModalProps<T>) {
    const modal = useActiveModal<T | undefined>()
    const [filter, setFilter] = createSignal('')
    const [selected, setSelected] = createSignal(untrack(() => props.selectedIndex ?? 0))
    const filtered = createMemo(() => filterSelectorOptions(props.options, filter()))
    const hasGroups = () => props.options.some(x => x.group)
    const items: HTMLElement[] = []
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

    const onKeyDown = (event: KeyboardEvent) => {
        const options = filtered()
        if (event.key === 'Escape') {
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
            event.preventDefault()
        } else if (event.key === 'PageDown' || event.key === 'ArrowDown' && event.metaKey) {
            index += Math.min(10, Math.max(1, options.length - index - 1))
            event.preventDefault()
        } else if (event.key === 'ArrowUp') {
            index--
            event.preventDefault()
        } else if (event.key === 'ArrowDown') {
            index++
            event.preventDefault()
        } else if (event.key === 'Enter') {
            select(options[index])
            return
        } else if (event.key === 'Backspace' && !preventEdit) {
            if (canEditSelected()) {
                event.preventDefault()
                updateFilter(options[index].freeInputEquivalent!)
                return
            }
            preventEdit = true
        }
        index = (index + options.length) % options.length
        setSelected(index)
        items[index]?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
    }

    return <ModalBody class='selector-modal tw:p-0' onKeyDown={onKeyDown} onKeyUp={e => {
        if (e.key === 'Backspace') {
            preventEdit = false
        }
    }}>
        <Input
            class='tw:h-10 tw:rounded-none tw:border-0 tw:text-base'
            type='text'
            ref={autofocus}
            placeholder={props.name}
            value={filter()}
            onInput={e => updateFilter(e.currentTarget.value)}
        />
        <Show when={filtered().length}>
            <List flush class='selector-options'>
                <For each={filtered()}>{(option, i) => <>
                    <Show when={hasGroups() && option.group !== filtered()[i() - 1]?.group}>
                        <label class='group-header tw:font-bold'>{option.group}</label>
                    </Show>
                    <a
                        class={listItemClass({ active: selected() === i() }, 'selector-option tw:cursor-pointer tw:rounded-md tw:py-2.5')}
                        ref={el => { items[i()] = el }}
                        onClick={() => select(option)}
                    >
                        <ProfileIcon icon={option.icon} color={option.color} />
                        <div class='title tw:me-2'>{optionText(option)}</div>
                        <Show when={option.description !== optionText(option)}>
                            <div class={['description no-wrap', selected() === i() ? 'tw:opacity-75' : 'tw:text-muted-foreground']}>{option.description}</div>
                        </Show>
                        <div class='tw:ms-auto' />
                        <Show when={selected() === i() && canEditSelected()}>
                            <Badge variant='secondary' class='tw:ms-2 tw:gap-1'><span>BACKSPACE</span><i class='nf nf-fa-pencil' /></Badge>
                        </Show>
                        <Show when={selected() === i()}>
                            <Badge variant='secondary' class='tw:ms-2 tw:gap-1'><span>ENTER</span><i class='nf nf-fa-arrow_right' /></Badge>
                        </Show>
                    </a>
                </>}</For>
            </List>
        </Show>
    </ModalBody>
}
