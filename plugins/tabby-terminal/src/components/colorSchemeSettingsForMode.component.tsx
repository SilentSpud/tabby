import { For, Show, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Badge, Button, ColorPicker, ConfigService, deepEqual, Input, InputGroup, InputGroupText, Label, List, ListItem, PlatformService, Separator, TerminalColorScheme, TranslateService, useService, useTranslate } from 'tabby-core'
import { ColorSchemePreview } from './colorSchemePreview.component'
import { useStockColorSchemes } from './colorSchemeSelector.component'
import './colorSchemeSettingsForMode.component.scss'

export type ColorSchemeConfigKey = 'colorScheme' | 'lightColorScheme'

const COLOR_INDEXES = [...new Array(16).keys()]

type SchemeColorField = 'foreground' | 'background' | 'cursor' | 'cursorAccent' | 'selection' | 'selectionForeground'

const COLOR_FIELDS: { key: SchemeColorField, title: string, hint: string }[] = [
    { key: 'foreground', title: 'FG', hint: 'Foreground' },
    { key: 'background', title: 'BG', hint: 'Background' },
    { key: 'cursor', title: 'CU', hint: 'Cursor color' },
    { key: 'cursorAccent', title: 'CA', hint: 'Block cursor foreground' },
    { key: 'selection', title: 'SB', hint: 'Selection background' },
    { key: 'selectionForeground', title: 'SF', hint: 'Selection foreground' },
]

function cloneScheme (scheme: TerminalColorScheme): TerminalColorScheme {
    return JSON.parse(JSON.stringify(scheme))
}

/**
 * Picks and edits the color scheme of one mode (`terminal.colorScheme` or
 * `terminal.lightColorScheme`): was `color-scheme-settings-for-mode`.
 *
 * The scheme in the config is a plain (non-structural) object, so edits
 * replace it with an edited copy: that is what makes them reactive.
 */
export function ColorSchemeSettingsForMode (props: { configKey: ColorSchemeConfigKey }): JSX.Element {
    const t = useTranslate()
    const config = useService(ConfigService)
    const platform = useService(PlatformService)
    const translate = useService(TranslateService)
    const stock = useStockColorSchemes()

    const [filter, setFilter] = createSignal('')
    const [editing, setEditing] = createSignal(false)

    const current = (): TerminalColorScheme => config.store.terminal[props.configKey]
    const custom = (): TerminalColorScheme[] => config.store.terminal.customColorSchemes
    const all = () => [...custom(), ...stock()]
    const findMatching = (schemes: TerminalColorScheme[]) => schemes.find(x => deepEqual(x, current())) ?? null
    const currentCustom = () => findMatching(custom())
    const currentStock = () => findMatching(stock())
    const selected = () => currentCustom() ?? currentStock()

    const setCurrent = (scheme: TerminalColorScheme) => {
        config.store.terminal[props.configKey] = scheme
        config.save()
    }

    const edit = (fn: (scheme: TerminalColorScheme) => void) => {
        const scheme = cloneScheme(current())
        fn(scheme)
        setCurrent(scheme)
    }

    const selectScheme = (scheme: TerminalColorScheme) => {
        setCurrent(cloneScheme(scheme))
        setEditing(false)
    }

    const saveScheme = () => {
        const scheme = cloneScheme(current())
        config.store.terminal.customColorSchemes = [...custom().filter(x => x.name !== scheme.name), scheme]
        config.save()
        setEditing(false)
    }

    const deleteScheme = async (scheme: TerminalColorScheme) => {
        if ((await platform.showMessageBox(
            {
                type: 'warning',
                message: translate.instant('Delete "{name}"?', { name: scheme.name }),
                buttons: [
                    translate.instant('Delete'),
                    translate.instant('Keep'),
                ],
                defaultId: 1,
                cancelId: 1,
            },
        )).response === 0) {
            config.store.terminal.customColorSchemes = custom().filter(x => x.name !== scheme.name)
            config.save()
        }
    }

    return <div class='color-scheme-settings-for-mode content-box'>
        <div class='head'>
            <Show when={!editing()}>
                <div class='tw:flex tw:items-center'>
                    <strong class='tw:me-2'>{t('Current color scheme')}</strong>
                    <span>{selected()?.name ?? 'Custom'}</span>
                    <div class='tw:me-auto' />
                    <div class='tw:flex'>
                        <Button variant='secondary' onClick={() => setEditing(true)}>
                            <i class='nf nf-fa-pen' />
                            <span>{t('Edit')}</span>
                        </Button>
                        <div class='tw:me-1' />
                        <Show when={currentCustom()}>
                            <Button variant='destructive' onClick={() => deleteScheme(current())}>
                                <i class='nf nf-fa-trash' />
                                <span>{t('Delete')}</span>
                            </Button>
                        </Show>
                    </div>
                </div>
            </Show>

            <Show when={editing()}>
                <div>
                    <div class='tw:mb-4'>
                        <Label class='tw:mb-2 tw:block'>{t('Name')}</Label>
                        <Input
                            type='text'
                            value={current().name}
                            onChange={e => {
                                const name = e.currentTarget.value
                                edit(s => { s.name = name })
                            }}
                        />
                    </div>

                    <div class='tw:mb-4'>
                        <For each={COLOR_FIELDS}>{field =>
                            <ColorPicker
                                value={current()[field.key] ?? ''}
                                title={field.title}
                                hint={field.hint}
                                onChange={value => edit(s => { s[field.key] = value })}
                            />
                        }</For>
                        <For each={current().colors} keyed={false}>{(color, idx) =>
                            <ColorPicker
                                value={color()}
                                title={idx.toString()}
                                hint={`ANSI color ${idx}`}
                                onChange={value => edit(s => { s.colors[idx] = value })}
                            />
                        }</For>
                    </div>
                </div>
            </Show>

            <ColorSchemePreview scheme={current()} />

            <Show when={editing()}>
                <div class='tw:flex tw:mt-2'>
                    <div class='tw:me-auto' />
                    <Button onClick={saveScheme}>
                        <i class='nf nf-fa-check' />
                        <span>{t('Save')}</span>
                    </Button>
                    <div class='tw:me-1' />
                    <Button variant='secondary' onClick={() => setEditing(false)}>
                        <i class='nf nf-fa-xmark' />
                        <span>{t('Cancel')}</span>
                    </Button>
                </div>
            </Show>

            <Separator class='tw:mt-4 tw:mb-6' />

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
                        active={selected() === scheme}
                        class='color-scheme-item tw:flex-col tw:items-stretch tw:gap-0'
                        hidden={!!filter() && !scheme.name.toLowerCase().includes(filter().toLowerCase())}
                        onClick={() => selectScheme(scheme)}
                    >
                        <div class='tw:flex tw:w-full tw:items-center'>
                            <i class={['nf', 'nf-fw', { 'nf-fa-check': selected() === scheme }]} />
                            <div class='tw:ms-2' />
                            <div class='tw:me-auto'>
                                <span>{scheme.name}</span>
                                <Show when={custom().includes(scheme)}>
                                    <Badge variant='info' class='tw:ms-2'>{t('Custom')}</Badge>
                                </Show>
                            </div>
                            <div>
                                <div class='tw:flex'>
                                    <For each={COLOR_INDEXES.slice(0, 8)}>{index =>
                                        <div class='swatch' style={{ 'background-color': scheme.colors[index] }} />
                                    }</For>
                                </div>
                                <div class='tw:flex'>
                                    <For each={COLOR_INDEXES.slice(8, 16)}>{index =>
                                        <div class='swatch' style={{ 'background-color': scheme.colors[index] }} />
                                    }</For>
                                </div>
                            </div>
                        </div>
                        <ColorSchemePreview scheme={scheme} />
                    </ListItem>
                }</For>
            </List>
        </div>
    </div>
}
