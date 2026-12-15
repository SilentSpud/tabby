import { createMemo, createSignal, For, onCleanup, Show, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import {
    buildCommandPaletteSections, flattenCommandPaletteSections, navigateCommandPalette, parseCommandPaletteQuery,
    type CommandPaletteEntry, type CommandPaletteItem, type CommandPaletteSection,
} from '../commandPalette/model'
import { highlightSegments } from '../commandPalette/fuzzy'
import { autofocus } from '../ui/refs'
import { ModalBody, useActiveModal } from '../ui/modal'
import { useTranslate, _ } from '../ui/i18n'
import { HotkeyKbd } from '../ui/hotkeyKbd'
import { CommandEmpty, CommandGroup, CommandGroupLabel, CommandInput, CommandItem, CommandList, CommandMenu, Kbd } from '../ui/solidui'
import { ProfileIcon } from './profileIcon.component'
import './commandPalette.component.css'

export interface CommandPaletteProps {
    items: CommandPaletteItem[]
    /** Item ids, most recent first */
    recentIds?: string[]
    /** Quick connect provider ids, which work as query prefixes (`ssh host`) */
    providerIds?: string[]
    initialQuery?: string
}

/** What the palette closes with */
export interface CommandPaletteResult {
    item: CommandPaletteItem
    /** The search text, without a mode prefix */
    query: string
}

const SECTION_TITLES: Record<CommandPaletteSection['id'], string> = {
    recent: _('Recently used'),
    results: _('Results'),
    command: _('Commands'),
    profile: _('Profiles'),
    tab: _('Open tabs'),
    'quick-connect': _('Quick connect'),
}

/** Search results rendered at most; the rest are counted */
export const COMMAND_PALETTE_RESULT_LIMIT = 100

const KIND_LABELS: Record<CommandPaletteItem['kind'], string> = {
    command: _('Command'),
    profile: _('Profile'),
    tab: _('Tab'),
    'quick-connect': _('Quick connect'),
}

/**
 * The command palette: commands, profiles and open tabs in one searchable list.
 * `>` narrows it to commands, `@` to profiles, `#` to tabs.
 */
export function CommandPalette (props: CommandPaletteProps): JSX.Element {
    const t = useTranslate()
    const modal = useActiveModal<CommandPaletteResult>()
    const [query, setQuery] = createSignal(untrack(() => props.initialQuery ?? ''))
    const [selected, setSelected] = createSignal(0)
    const parsed = createMemo(() => parseCommandPaletteQuery(query(), props.providerIds))
    const sections = createMemo(() => buildCommandPaletteSections(props.items, parsed(), props.recentIds, COMMAND_PALETTE_RESULT_LIMIT))
    const entries = createMemo(() => flattenCommandPaletteSections(sections()))
    // Values are positions, not item ids: two providers may well hand out the same id
    const keys = createMemo(() => new Map(entries().map((entry, index) => [entry.item, String(index)])))
    const elements = new Map<CommandPaletteItem, HTMLElement>()
    const highlighted = () => entries().length ? String(selected()) : null

    const choose = (entry: CommandPaletteEntry|undefined) => {
        if (entry) {
            modal.close({ item: entry.item, query: parsed().text })
        }
    }
    const moveTo = (index: number) => {
        setSelected(index)
        elements.get(entries()[index]?.item)?.scrollIntoView?.({ block: 'nearest' })
    }

    const onKeyDown = (event: KeyboardEvent) => {
        if (event.isComposing) {
            return
        }
        if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            modal.dismiss()
            return
        }
        if (event.key === 'Enter') {
            event.preventDefault()
            choose(entries()[selected()])
            return
        }
        // Shift+Home/End still select text in the field
        if ((event.key === 'Home' || event.key === 'End') && event.shiftKey) {
            return
        }
        const index = navigateCommandPalette(event.key, selected(), entries().length)
        if (index !== null) {
            event.preventDefault()
            moveTo(index)
        }
    }

    // Rows are keyed by item, so a keystroke updates the rows that stay instead of rebuilding them
    const Entry = (p: { entry: CommandPaletteEntry }) => {
        const item = () => p.entry.item
        const key = () => keys().get(item()) ?? ''
        const badge = () => item().category ?? (item().kind === 'command' ? null : t(KIND_LABELS[item().kind]))
        const row = untrack(item)
        let element: HTMLElement|undefined
        onCleanup(() => { if (elements.get(row) === element) { elements.delete(row) } })
        return <CommandItem
            class='command-palette-item tw:py-2'
            value={key()}
            label={p.entry.label}
            ref={(el: HTMLElement) => { element = el; elements.set(row, el) }}
            onSelect={() => choose(p.entry)}
        >
            <ProfileIcon class='command-palette-icon' icon={item().icon ?? (item().kind === 'tab' ? 'nf nf-fa-window_maximize' : null)} color={item().color} />
            <span class='command-palette-label tw:truncate'>
                <For each={highlightSegments(p.entry.label, p.entry.positions)}>{segment =>
                    segment.match ? <mark class='command-palette-match'>{segment.text}</mark> : segment.text
                }</For>
            </span>
            <Show when={item().description && item().description !== p.entry.label}>
                <span class='command-palette-description tw:truncate tw:text-muted-foreground'>{item().description}</span>
            </Show>
            <span class='tw:ms-auto' />
            <Show when={badge()}>
                <span class='command-palette-category tw:shrink-0 tw:text-xs tw:text-muted-foreground'>{badge()}</span>
            </Show>
            <Show when={item().hotkey?.length}>
                <HotkeyKbd class='command-palette-hotkey tw:shrink-0 tw:gap-1' strokes={item().hotkey!} />
            </Show>
        </CommandItem>
    }

    return <ModalBody class='command-palette tw:p-0'>
        <CommandMenu
            class='tw:rounded-lg tw:bg-transparent'
            filter={false}
            query={query()}
            onQueryChange={value => {
                setQuery(value)
                setSelected(0)
            }}
            value={highlighted()}
            onValueChange={value => {
                const index = Number(value)
                if (value !== null && index >= 0 && index < entries().length) {
                    setSelected(index)
                }
            }}
        >
            <CommandInput
                wrapperClass='tw:h-11'
                class='tw:h-11 tw:text-base'
                ref={autofocus}
                aria-label={t('Command palette')}
                placeholder={t('Type a command, a profile or a host; > commands, @ profiles, # tabs')}
                onKeyDown={onKeyDown}
            />
            <CommandList class='command-palette-list'>
                <For each={sections()} keyed={section => section.id}>{section =>
                    <CommandGroup class='tw:p-0'>
                        <CommandGroupLabel class='command-palette-group'>{t(SECTION_TITLES[section().id])}</CommandGroupLabel>
                        <For each={section().entries} keyed={entry => entry.item}>{entry => <Entry entry={entry()} />}</For>
                        <Show when={section().more}>{more =>
                            <div class='command-palette-more tw:px-2 tw:py-1.5 tw:text-xs tw:text-muted-foreground'>
                                {t('{count, plural, one {# more match} other {# more matches}}; type more to narrow them down', { count: more() })}
                            </div>
                        }</Show>
                    </CommandGroup>
                }</For>
                <CommandEmpty>{t('Nothing matches')}</CommandEmpty>
            </CommandList>
            <div class='command-palette-footer tw:flex tw:items-center tw:gap-3 tw:border-0 tw:border-t tw:border-solid tw:border-border tw:px-3 tw:py-1.5 tw:text-xs tw:text-muted-foreground' aria-hidden='true'>
                <span><Kbd>↑</Kbd> <Kbd>↓</Kbd> {t('to navigate')}</span>
                <span><Kbd>Enter</Kbd> {t('to run')}</span>
                <span><Kbd>Esc</Kbd> {t('to close')}</span>
            </div>
        </CommandMenu>
    </ModalBody>
}
