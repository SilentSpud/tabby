import { Show, createMemo, createSignal, onCleanup } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Button, ConfigService, Input, InputGroup, InputGroupText, TerminalColorScheme, _, useService, useServices, useTranslate } from 'tabby-core'
import { TerminalColorSchemeProvider } from '../api/colorSchemeProvider'
import { ColorSchemeGrid } from './colorSchemeGrid.component'
import { ColorSchemePreview } from './colorSchemePreview.component'

_('Search color schemes')

/**
 * The stock color schemes of all enabled {@link TerminalColorSchemeProvider}s,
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

/** Props of {@link ColorSchemeSelector}. */
export interface ColorSchemeSelectorProps {
    /** The selected scheme, or none (use the app's) */
    value?: TerminalColorScheme|null
    /** Called with the picked scheme, or undefined when the user clears it. */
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
    const visible = createMemo(() => {
        const query = filter().toLowerCase()
        return query ? all().filter(x => x.name.toLowerCase().includes(query)) : all()
    })

    return <div class={['color-scheme-selector', 'content-box', props.class]} style={{ display: 'block', 'max-height': '100vh', 'overflow-y': 'auto' }}>
        <div class='head'>
            <Show when={props.value}>{value =>
                <div class='tw:bg-[var(--theme-dark)] tw:p-4 tw:mb-6'>
                    <div class='tw:flex tw:items-center'>
                        <span>{value().name}</span>
                        <div class='tw:me-auto' />
                        <Button variant='link' size='sm' class='color-scheme-clear' onClick={() => props.onChange(undefined)}>{t('Clear')}</Button>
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
            <ColorSchemeGrid
                class='tw:mb-4'
                label={t('Color schemes')}
                schemes={visible()}
                isSelected={scheme => props.value?.name === scheme.name}
                onSelect={scheme => props.onChange(scheme)}
            />
        </div>
    </div>
}
