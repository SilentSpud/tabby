import deepEqual from 'deep-equal'
import { For, Show, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { ColorPicker, ConfigService, PlatformService, TerminalColorScheme, TranslateService, useService, useTranslate } from 'tabby-core'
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
    const findMatching = (schemes: TerminalColorScheme[]) => schemes.find(x => deepEqual(x, current(), { strict: false })) ?? null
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
                <div class='d-flex align-items-center'>
                    <strong class='me-2'>{t('Current color scheme')}</strong>
                    <span>{selected()?.name ?? 'Custom'}</span>
                    <div class='me-auto' />
                    <div class='btn-toolbar'>
                        <button class='btn btn-secondary' onClick={() => setEditing(true)}>
                            <i class='fas fa-pen' />
                            <span>{t('Edit')}</span>
                        </button>
                        <div class='me-1' />
                        <Show when={currentCustom()}>
                            <button class='btn btn-danger' onClick={() => deleteScheme(current())}>
                                <i class='fas fa-trash' />
                                <span>{t('Delete')}</span>
                            </button>
                        </Show>
                    </div>
                </div>
            </Show>

            <Show when={editing()}>
                <div>
                    <div class='mb-3'>
                        <label>{t('Name')}</label>
                        <input
                            class='form-control'
                            type='text'
                            value={current().name}
                            onChange={e => {
                                const name = e.currentTarget.value
                                edit(s => { s.name = name })
                            }}
                        />
                    </div>

                    <div class='mb-3'>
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
                <div class='btn-toolbar d-flex mt-2'>
                    <div class='me-auto' />
                    <button class='btn btn-primary' onClick={saveScheme}>
                        <i class='fas fa-check' />
                        <span>{t('Save')}</span>
                    </button>
                    <div class='me-1' />
                    <button class='btn btn-secondary' onClick={() => setEditing(false)}>
                        <i class='fas fa-times' />
                        <span>{t('Cancel')}</span>
                    </button>
                </div>
            </Show>

            <hr class='mt-3 mb-4' />

            <div class='input-group mb-3'>
                <div class='input-group-text'><i class='fas fa-fw fa-search' /></div>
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
                        class={['list-group-item', 'list-group-item-action', { active: selected() === scheme }]}
                        hidden={!!filter() && !scheme.name.toLowerCase().includes(filter().toLowerCase())}
                        onClick={() => selectScheme(scheme)}
                    >
                        <div class='d-flex w-100 align-items-center'>
                            <i class={['fas', 'fa-fw', { 'fa-check': selected() === scheme }]} />
                            <div class='ms-2' />
                            <div class='me-auto'>
                                <span>{scheme.name}</span>
                                <Show when={custom().includes(scheme)}>
                                    <span class='badge text-bg-info ms-2'>{t('Custom')}</span>
                                </Show>
                            </div>
                            <div>
                                <div class='d-flex'>
                                    <For each={COLOR_INDEXES.slice(0, 8)}>{index =>
                                        <div class='swatch' style={{ 'background-color': scheme.colors[index] }} />
                                    }</For>
                                </div>
                                <div class='d-flex'>
                                    <For each={COLOR_INDEXES.slice(8, 16)}>{index =>
                                        <div class='swatch' style={{ 'background-color': scheme.colors[index] }} />
                                    }</For>
                                </div>
                            </div>
                        </div>
                        <ColorSchemePreview scheme={scheme} />
                    </div>
                }</For>
            </div>
        </div>
    </div>
}
