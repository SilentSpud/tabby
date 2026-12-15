import { For, Show, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Card, ConfigService, cn, TerminalColorScheme, getCSSFontFamily, useService } from 'tabby-core'
import './colorSchemeGrid.component.css'

const NORMAL = [0, 1, 2, 3, 4, 5, 6, 7]
const BRIGHT = [8, 9, 10, 11, 12, 13, 14, 15]

export interface ColorSchemeGridProps {
    schemes: TerminalColorScheme[]
    isSelected: (scheme: TerminalColorScheme) => boolean
    onSelect: (scheme: TerminalColorScheme) => void
    /** Extra content after the name, such as a "Custom" badge */
    badge?: (scheme: TerminalColorScheme) => JSX.Element
    label?: string
    class?: string
}

/** Color schemes as a grid of selectable cards: one tab stop, arrows, Home/End, Enter or Space to pick */
export function ColorSchemeGrid (props: ColorSchemeGridProps): JSX.Element {
    const config = useService(ConfigService)
    const [focused, setFocused] = createSignal<number|null>(null)
    let grid!: HTMLDivElement

    const tabStop = () => {
        const index = focused()
        if (index !== null && index < props.schemes.length) {
            return index
        }
        return Math.max(0, props.schemes.findIndex(x => props.isSelected(x)))
    }

    const cards = () => Array.from(grid.querySelectorAll<HTMLElement>('.color-scheme-card'))

    // The grid is auto-filled, so the column count comes from the layout
    const columns = (items: HTMLElement[]) => {
        let n = 0
        while (n < items.length && items[n].offsetTop === items[0].offsetTop) {
            n++
        }
        return Math.max(1, n)
    }

    const moveTo = (index: number) => {
        const items = cards()
        const target = items[index] as HTMLElement|undefined
        if (target) {
            setFocused(index)
            target.focus()
            target.scrollIntoView?.({ block: 'nearest' })
        }
    }

    const onKeyDown = (e: KeyboardEvent) => {
        const card = (e.target as HTMLElement).closest<HTMLElement>('.color-scheme-card')
        if (!card) {
            return
        }
        const items = cards()
        const index = items.indexOf(card)
        const last = items.length - 1
        const cols = columns(items)
        let next: number|null = null
        switch (e.key) {
            case 'ArrowRight': next = Math.min(index + 1, last); break
            case 'ArrowLeft': next = Math.max(index - 1, 0); break
            case 'ArrowDown':
                // A short last row still takes Down from the row above it
                if (Math.floor(index / cols) < Math.floor(last / cols)) {
                    next = Math.min(index + cols, last)
                }
                break
            case 'ArrowUp':
                if (index >= cols) {
                    next = index - cols
                }
                break
            case 'Home': next = 0; break
            case 'End': next = last; break
            case 'Enter':
            case ' ':
                e.preventDefault()
                props.onSelect(props.schemes[index])
                return
            default:
                return
        }
        e.preventDefault()
        if (next !== null) {
            moveTo(next)
        }
    }

    return <div
        ref={grid}
        class={['color-scheme-grid', props.class]}
        role='listbox'
        aria-label={props.label}
        onKeyDown={onKeyDown}
    >
        <For each={props.schemes}>{(scheme, index) =>
            <Card
                class={cn(
                    'color-scheme-card tw:cursor-pointer tw:overflow-hidden tw:outline-none tw:hover:border-primary',
                    'tw:focus-visible:outline-2 tw:focus-visible:outline-offset-2 tw:focus-visible:outline-ring',
                    props.isSelected(scheme) && 'selected tw:border-primary tw:ring-2 tw:ring-primary',
                )}
                role='option'
                aria-selected={props.isSelected(scheme) ? 'true' : 'false'}
                tabindex={index() === tabStop() ? 0 : -1}
                title={scheme.name}
                onClick={() => {
                    setFocused(index())
                    props.onSelect(scheme)
                }}
                onFocus={() => setFocused(index())}
            >
                <div
                    class='sample'
                    style={{
                        'background-color': scheme.background,
                        color: scheme.foreground,
                        'font-family': getCSSFontFamily(config.store),
                    }}
                >
                    <div class='sample-line'>
                        <span style={{ color: scheme.colors[2] }}>user</span>
                        <span style={{ color: scheme.colors[4] }}>{' ~'}</span>
                        <span style={{ color: scheme.colors[1] }}>{' $'}</span>
                        <span>{' ls '}</span>
                        <span class='cursor' style={{ 'background-color': scheme.cursor }}>{' '}</span>
                    </div>
                    <div class='swatches'>
                        <For each={NORMAL}>{i => <span style={{ 'background-color': scheme.colors[i] }} />}</For>
                    </div>
                    <div class='swatches'>
                        <For each={BRIGHT}>{i => <span style={{ 'background-color': scheme.colors[i] }} />}</For>
                    </div>
                </div>
                <div class='tw:flex tw:items-center tw:gap-1 tw:px-2 tw:py-1.5 tw:text-sm'>
                    <span class='name tw:min-w-0 tw:flex-1 tw:truncate'>{scheme.name}</span>
                    {props.badge?.(scheme)}
                    <Show when={props.isSelected(scheme)}>
                        <i class='nf nf-fa-check tw:text-primary' aria-hidden='true' />
                    </Show>
                </div>
            </Card>
        }</For>
    </div>
}
