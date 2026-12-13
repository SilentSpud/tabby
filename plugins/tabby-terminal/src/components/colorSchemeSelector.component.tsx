import { For, Show, createSignal, onCleanup } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { ConfigService, TerminalColorScheme, _, useService, useServices, useTranslate } from 'tabby-core'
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
                <div class='bg-dark p-3 mb-4'>
                    <div class='d-flex align-items-center'>
                        <span>{value().name}</span>
                        <div class='me-auto' />
                        <a class='btn-link' href='#' onClick={e => { e.preventDefault(); props.onChange(undefined) }}>{t('Clear')}</a>
                    </div>
                    <ColorSchemePreview scheme={value()} />
                </div>
            }</Show>

            <div class='input-group mb-3'>
                <div class='input-group-text'><i class='nf nf-fw nf-fa-magnifying_glass' /></div>
                <input
                    class='form-control'
                    type='search'
                    placeholder={t('Search color schemes')}
                    value={filter()}
                    onInput={e => setFilter(e.currentTarget.value)}
                />
            </div>
        </div>

        <div class='body'>
            <div class='list-group list-group-light mb-3'>
                <For each={all()}>{scheme =>
                    <div
                        class='list-group-item list-group-item-action'
                        hidden={!visible(scheme)}
                        onClick={() => props.onChange(scheme)}
                    >
                        <div class='d-flex w-100 align-items-center'>
                            <i class={['nf', 'nf-fw', { 'nf-fa-check': props.value?.name === scheme.name }]} />
                            <div class='ms-2' />
                            <div class='me-auto'>{scheme.name}</div>
                        </div>
                        <ColorSchemePreview scheme={scheme} />
                    </div>
                }</For>
            </div>
        </div>
    </div>
}
