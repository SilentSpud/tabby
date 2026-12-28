import { createMemo, createSignal, For, onSettled, Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { iconClass, loadNerdFontGlyphs, NERD_FONT_SETS, type NerdFontGlyph } from '../icons'
import { ModalBody, ModalFooter, ModalHeader, ModalTitle, useActiveModal } from '../ui/modal'
import { Button, Input, ToggleGroup, type ToggleGroupOption } from '../ui/solidui'
import { useTranslate } from '../ui/i18n'
import { autofocus } from '../ui/refs'
import { ProfileIcon } from './profileIcon.component'
import './iconPicker.component.css'

const TILE = 44
const OVERSCAN_ROWS = 3
const RECENT_KEY = 'tabby.iconPicker.recent'
const MAX_RECENT = 24

/** Offered before any search: what profiles are usually about */
const SUGGESTED = [
    'fa-terminal', 'md-console', 'cod-terminal_powershell', 'md-bash', 'fa-server', 'md-server', 'fa-desktop', 'md-laptop',
    'md-remote_desktop', 'cod-remote', 'fa-cloud', 'md-aws', 'md-google_cloud', 'md-microsoft_azure', 'md-kubernetes',
    'md-docker', 'md-database', 'md-nas', 'md-harddisk', 'md-router_network', 'md-lan', 'md-access_point', 'md-wifi',
    'md-serial_port', 'md-usb', 'md-chip', 'linux-tux', 'linux-ubuntu', 'linux-debian', 'linux-fedora',
    'linux-archlinux', 'linux-redhat', 'linux-alpine', 'linux-raspberry_pi', 'linux-nixos', 'linux-freebsd',
    'fa-windows', 'fa-apple', 'fa-github', 'fa-gitlab', 'fa-git_alt', 'dev-python', 'md-nodejs', 'md-language_rust',
    'md-home_assistant', 'fa-house', 'fa-briefcase', 'fa-key', 'md-shield_lock', 'fa-flask', 'fa-bug', 'fa-rocket',
    'fa-globe', 'md-printer', 'md-cctv', 'fa-gamepad', 'fa-star', 'fa-heart',
]

const SET_ORDER = new Map(NERD_FONT_SETS.map((set, i) => [set.prefix, i]))
const setOf = (name: string) => name.slice(0, name.indexOf('-'))
const words = (s: string) => s.toLowerCase().split(/[\s_-]+/).filter(Boolean)
/** Selection value stored in profiles */
const valueOf = (name: string) => `nf nf-${name}`

function readRecent (): string[] {
    try {
        const list = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]')
        return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []
    } catch {
        return []
    }
}

function rememberRecent (value: string): void {
    try {
        localStorage.setItem(RECENT_KEY, JSON.stringify([value, ...readRecent().filter(x => x !== value)].slice(0, MAX_RECENT)))
    } catch { }
}

/** Ranks `name` against the query words: lower is better, undefined if a word is missing */
function score (name: string, query: string[]): number|undefined {
    const nameWords = words(name)
    const joined = nameWords.join(' ')
    let total = 0
    for (const q of query) {
        if (nameWords.includes(q)) {
            continue
        }
        if (nameWords.some(w => w.startsWith(q))) {
            total += 1
        } else if (joined.includes(q)) {
            total += 3
        } else {
            return undefined
        }
    }
    // Fewer extra words reads as a closer match: `md-server` before `md-server_network_off`
    return total * 100 + (nameWords.length - query.length) * 10 + (SET_ORDER.get(setOf(name)) ?? 50)
}

/** Props of `IconPicker` */
export interface IconPickerProps {
    /** The current icon value, highlighted when it is one of the font's glyphs */
    value?: string|null
    /** Colour for the preview, e.g. the profile's */
    color?: string|null
    /** Runs with the picked icon as profile classes (`nf nf-md-server`) */
    onPick: (value: string) => void
}

/**
 * Searchable, virtualised grid of every glyph in the bundled Nerd Font, with set filters, suggestions, recently
 * used icons, a live preview and keyboard navigation (arrows, Enter) from the search box.
 */
export function IconPicker (props: IconPickerProps): JSX.Element {
    const t = useTranslate()
    const [glyphs, setGlyphs] = createSignal<NerdFontGlyph[]|null>(null)
    const [query, setQuery] = createSignal('')
    const [set, setSet] = createSignal<string|null>(null)
    const [active, setActive] = createSignal(-1)
    const [hovered, setHovered] = createSignal<string|null>(null)
    const [scrollTop, setScrollTop] = createSignal(0)
    const [size, setSize] = createSignal({ width: 0, height: 0 })
    const recent = readRecent()
    let scroller!: HTMLDivElement

    loadNerdFontGlyphs().then(setGlyphs)

    const byName = createMemo(() => new Map((glyphs() ?? []).map(g => [g.name, g])))
    const selectedName = createMemo(() => /(?:^|\s)nf-(\S+)/.exec(iconClass(props.value))?.[1] ?? null)
    const counts = createMemo(() => {
        const result = new Map<string, number>()
        for (const g of glyphs() ?? []) {
            result.set(setOf(g.name), (result.get(setOf(g.name)) ?? 0) + 1)
        }
        return result
    })

    const results = createMemo((): NerdFontGlyph[] => {
        const all = glyphs() ?? []
        const filter = set()
        const inSet = filter ? all.filter(g => setOf(g.name) === filter) : all
        const q = words(query())
        if (!q.length) {
            return inSet
        }
        return inSet
            .map(g => ({ g, s: score(g.name, q) }))
            .filter((x): x is { g: NerdFontGlyph, s: number } => x.s !== undefined)
            .sort((a, b) => a.s - b.s || a.g.name.localeCompare(b.g.name))
            .map(x => x.g)
    })

    const browsing = () => !query().trim() && !set()
    const suggested = createMemo(() => SUGGESTED.map(n => byName().get(n)).filter((g): g is NerdFontGlyph => !!g))
    const recentGlyphs = createMemo(() => recent
        .map(v => /(?:^|\s)nf-(\S+)/.exec(v)?.[1])
        .map(n => n ? byName().get(n) : undefined)
        .filter((g): g is NerdFontGlyph => !!g))

    // jsdom and a not yet laid out modal report 0: assume a typical size rather than render one column
    const columns = () => Math.max(1, Math.floor((size().width || 640) / TILE))
    const viewport = () => size().height || 360
    const firstRow = () => Math.max(0, Math.floor(scrollTop() / TILE) - OVERSCAN_ROWS)
    const lastRow = () => Math.ceil((scrollTop() + viewport()) / TILE) + OVERSCAN_ROWS
    const visible = () => results().slice(firstRow() * columns(), lastRow() * columns())

    const preview = (): string|null => {
        const index = active()
        return hovered() ?? (index >= 0 ? results()[index]?.name : undefined) ?? selectedName()
    }

    const pick = (glyph: NerdFontGlyph) => {
        const value = valueOf(glyph.name)
        rememberRecent(value)
        props.onPick(value)
    }

    const scrollToIndex = (index: number) => {
        const top = Math.floor(index / columns()) * TILE
        if (top < scroller.scrollTop) {
            scroller.scrollTop = top
        } else if (top + TILE > scroller.scrollTop + scroller.clientHeight) {
            scroller.scrollTop = top + TILE - scroller.clientHeight
        }
    }

    const onSearchKey = (event: KeyboardEvent) => {
        const count = results().length
        const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns(), ArrowUp: -columns() }[event.key]
        if (step !== undefined && count) {
            event.preventDefault()
            const next = Math.min(count - 1, Math.max(0, active() < 0 ? 0 : active() + step))
            setActive(next)
            scrollToIndex(next)
        } else if (event.key === 'Enter') {
            event.preventDefault()
            const glyph = results()[Math.max(0, active())]
            if (glyph) {
                pick(glyph)
            }
        }
    }

    const changeQuery = (value: string) => {
        setQuery(value)
        setActive(-1)
        scroller.scrollTop = 0
    }

    const changeSet = (prefix: string|null) => {
        setSet(prefix)
        setActive(-1)
        scroller.scrollTop = 0
    }

    onSettled(() => {
        const measure = () => setSize({ width: scroller.clientWidth, height: scroller.clientHeight })
        measure()
        if (typeof ResizeObserver === 'undefined') {
            return
        }
        const observer = new ResizeObserver(measure)
        observer.observe(scroller)
        return () => observer.disconnect()
    })

    const setOptions = createMemo((): ToggleGroupOption<string|null>[] => [
        { value: null, label: <>{t('All')}<span class='count'>{glyphs()?.length ?? ''}</span></> },
        ...NERD_FONT_SETS.filter(s => counts().get(s.prefix)).map(s => ({
            value: s.prefix,
            label: <>{s.name}<span class='count'>{counts().get(s.prefix)}</span></>,
        })),
    ])

    const Tile = (p: { glyph: NerdFontGlyph, index?: number }) =>
        <button type='button' class={['icon-picker-tile', {
            selected: p.glyph.name === selectedName(),
            active: p.index !== undefined && p.index === active(),
        }]} title={p.glyph.name} aria-label={p.glyph.name}
        onClick={() => pick(p.glyph)}
        onMouseEnter={() => setHovered(p.glyph.name)}
        onMouseLeave={() => setHovered(null)}>
            <i class={['nf', `nf-${p.glyph.name}`]} style={{ color: props.color ?? undefined }} />
        </button>

    return <div class='icon-picker'>
        <div class='icon-picker-top'>
            <div class='icon-picker-preview'>
                <Show when={preview()} fallback={<ProfileIcon icon={props.value} color={props.color} />}>
                    {name => <i class={['nf', `nf-${name()}`]} style={{ color: props.color ?? undefined }} />}
                </Show>
            </div>
            <div class='icon-picker-search'>
                <Input type='search' ref={autofocus} data-testid='icon-picker-search'
                    placeholder={t('Search {count} icons', { count: glyphs()?.length ?? 0 })}
                    value={query()} onInput={e => changeQuery(e.currentTarget.value)} onKeyDown={onSearchKey} />
                <div class='icon-picker-name'>
                    <Show when={preview()} fallback={<span class='tw:text-muted-foreground'>{t('Type to search, arrows and Enter to pick')}</span>}>
                        {name => <>
                            <code>nf-{name()}</code>
                            <span class='tw:text-muted-foreground tw:ms-2'>{NERD_FONT_SETS.find(s => s.prefix === setOf(name()))?.name}</span>
                            <span class='tw:text-muted-foreground tw:ms-2'>U+{byName().get(name())?.code.toUpperCase()}</span>
                        </>}
                    </Show>
                </div>
            </div>
        </div>

        <ToggleGroup
            class='icon-picker-sets tw:flex-wrap tw:self-start'
            aria-label={t('Icon set')}
            value={set()}
            options={setOptions()}
            onChange={changeSet}
        />

        <Show when={browsing() && glyphs()}>
            <Show when={recentGlyphs().length}>
                <div class='icon-picker-heading'>{t('Recently used')}</div>
                <div class='icon-picker-row'>
                    <For each={recentGlyphs()}>{g => <Tile glyph={g} />}</For>
                </div>
            </Show>
            <div class='icon-picker-heading'>{t('Suggested')}</div>
            <div class='icon-picker-row'>
                <For each={suggested()}>{g => <Tile glyph={g} />}</For>
            </div>
            <div class='icon-picker-heading'>{t('All icons')}</div>
        </Show>

        <div class='icon-picker-scroller' ref={scroller} onScroll={e => setScrollTop(e.currentTarget.scrollTop)}>
            <Show when={glyphs()} fallback={<div class='icon-picker-empty'>{t('Loading icons...')}</div>}>
                <Show when={results().length} fallback={<div class='icon-picker-empty'>{t('No icons match')}</div>}>
                    <div style={{ height: `${Math.ceil(results().length / columns()) * TILE}px` }}>
                        <div class='icon-picker-grid' style={{
                            transform: `translateY(${firstRow() * TILE}px)`,
                            'grid-template-columns': `repeat(${columns()}, ${TILE}px)`,
                        }}>
                            <For each={visible()}>{(g, i) => <Tile glyph={g} index={firstRow() * columns() + i()} />}</For>
                        </div>
                    </div>
                </Show>
            </Show>
        </div>
    </div>
}

/** Props of `IconPickerModal` */
export interface IconPickerModalProps {
    value?: string|null
    color?: string|null
}

/** {@link IconPicker} in a modal. Closes with the picked value, or `''` for "No icon"; dismissed on Cancel */
export function IconPickerModal (props: IconPickerModalProps): JSX.Element {
    const t = useTranslate()
    const modal = useActiveModal<string>()
    return <>
        <ModalHeader>
            <ModalTitle>{t('Choose an icon')}</ModalTitle>
        </ModalHeader>
        <ModalBody>
            <IconPicker value={props.value} color={props.color} onPick={value => modal.close(value)} />
        </ModalBody>
        <ModalFooter>
            <Button variant='secondary' class='tw:me-auto' onClick={() => modal.close('')}>{t('No icon')}</Button>
            <Button onClick={() => modal.dismiss()}>{t('Cancel')}</Button>
        </ModalFooter>
    </>
}
