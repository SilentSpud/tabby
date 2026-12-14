import { For, Show, createSignal, onCleanup } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { ConfigService, Input, InputGroup, InputGroupText, List, ListItem, TerminalColorScheme, _, useService, useServices, useTranslate } from 'tabby-core'
import { TerminalColorSchemeProvider } from '../api/colorSchemeProvider'
import { ColorSchemePreview } from './colorSchemePreview.component'

_('Search color schemes')

/**
 * The stock color schemes of all enabled [[TerminalColorSchemeProvider]]s,
 * sorted by name; `[]` until they have loaded.
 */
export function useStockColorSchemes (): () => TerminalColorScheme[] {
    const config = useService(ConfigService)
    const providers = useServices(TerminalColorSchemeProvider)
    const [schemes, setSchemes] = createSignal<TerminalColorScheme[]>([])
    let alive = true
    onCleanup(() => { alive = false })
    Promise.all(config.enabledServices(providers).map(x => x.getSchemes())).then(lists => {
        if (!alive) {
            return
        }
        const all = lists.reduce((a, b) => a.concat(b), [])
        all.sort((a, b) => a.name.localeCompare(b.name))
        setSchemes(all)
    })
    return schemes
}

export interface ColorSchemeSelectorProps {
    /** The selected scheme, or none (use the app's) */
    value?: TerminalColorScheme|null
    onChange: (scheme: TerminalColorScheme|undefined) => void
    class?: string
}

/**
 * Picks a color scheme for a profile (was `color-scheme-selector` with
 * `[(model)]`): the current one with a preview, a search field and the list
 * of custom and stock schemes.
 */
export function ColorSchemeSelector (props: ColorSchemeSelectorProps): JSX.Element {
    const t = useTranslate()
    const config = useService(ConfigService)
    const stock = useStockColorSchemes()
    const [filter, setFilter] = createSignal('')
    const all = () => [...config.store.terminal.customColorSchemes, ...stock()] as TerminalColorScheme[]
    const visible = (scheme: TerminalColorScheme) => !filter() || scheme.name.toLowerCase().includes(filter().toLowerCase())

    return <div class={['color-scheme-selector', 'content-box', props.class]} style={{ display: 'block', 'max-height': '100vh', 'overflow-y': 'auto' }}>
        <div class='head'>
            <Show when={props.value}>{value =>
                <div class='tw:bg-[var(--theme-dark)] tw:p-4 tw:mb-6'>
                    <div class='tw:flex tw:items-center'>
                        <span>{value().name}</span>
                        <div class='tw:me-auto' />
                        <a class='tw:text-primary tw:no-underline tw:hover:underline' href='#' onClick={e => { e.preventDefault(); props.onChange(undefined) }}>{t('Clear')}</a>
                    </div>
                    <ColorSchemePreview scheme={value()} />
                </div>
            }</Show>

            <InputGroup class='tw:mb-4'>
                <InputGroupText><i class='nf nf-fw nf-fa-magnifying_glass' /></InputGroupText>
                <Input
                    type='search'
                    placeholder={t('Search color schemes')}
                    value={filter()}
                    onInput={e => setFilter(e.currentTarget.value)}
                />
            </InputGroup>
        </div>

        <div class='body'>
            <List class='tw:mb-4'>
                <For each={all()}>{scheme =>
                    <ListItem
                        action
                        class='color-scheme-item tw:flex-col tw:items-stretch tw:gap-0'
                        hidden={!visible(scheme)}
                        onClick={() => props.onChange(scheme)}
                    >
                        <div class='tw:flex tw:w-full tw:items-center'>
                            <i class={['nf', 'nf-fw', { 'nf-fa-check': props.value?.name === scheme.name }]} />
                            <div class='tw:ms-2' />
                            <div class='tw:me-auto'>{scheme.name}</div>
                        </div>
                        <ColorSchemePreview scheme={scheme} />
                    </ListItem>
                }</For>
            </List>
        </div>
    </div>
}
