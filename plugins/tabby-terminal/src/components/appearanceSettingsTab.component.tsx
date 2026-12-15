import { Show, createSignal, onCleanup } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { ConfigService, InputGroup, NumberInput, PlatformService, Textarea, ThemesService, Typeahead, inputClass, useService, useTranslate } from 'tabby-core'
import { ColorSchemePreview } from './colorSchemePreview.component'
import { ConfigToggle, FormLine, RadioButtons } from 'tabby-settings'
import './appearanceSettingsTab.component.css'

function escapeRegExp (s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Font name autocomplete over the system's fonts (was `[ngbTypeahead]='fontAutocomplete'`) */
function FontInput (props: { fonts: string[], value: string, onChange: (value: string) => void, class?: string }): JSX.Element {
    return <Typeahead<string>
        class={inputClass(props.class)}
        value={props.value ?? ''}
        onChange={props.onChange}
        onSelectItem={props.onChange}
        search={query => {
            let re: RegExp
            try {
                re = new RegExp(query, 'i')
            } catch {
                re = new RegExp(escapeRegExp(query), 'i')
            }
            return Array.from(new Set(props.fonts.filter(v => re.test(v))))
        }}
    />
}

/** Settings > Appearance (was `AppearanceSettingsTabComponent`) */
export function AppearanceSettingsTab (): JSX.Element {
    const t = useTranslate()
    const config = useService(ConfigService)
    const themes = useService(ThemesService)
    const platform = useService(PlatformService)
    const terminal = () => config.store.terminal
    const save = () => config.save()

    const [fonts, setFonts] = createSignal<string[]>([])
    platform.listFonts().then(setFonts, () => null)

    // Custom CSS is applied on save: debounced (was `@debounce(500)`)
    let cssTimer: ReturnType<typeof setTimeout> | undefined
    const saveDebounced = () => {
        clearTimeout(cssTimer)
        cssTimer = setTimeout(save, 500)
    }
    onCleanup(() => clearTimeout(cssTimer))

    const numberInput = (key: string, attrs: { min?: number, max?: number, step?: number } = {}) => <NumberInput
        min={attrs.min}
        max={attrs.max}
        step={attrs.step}
        value={terminal()[key]}
        onChange={value => {
            if (value !== null) {
                terminal()[key] = value
                save()
            }
        }}
    />

    return <div class='appearance-settings-tab'>
        <h3 class='tw:mb-4'>{t('Appearance')}</h3>

        <FormLine title={t('Font')}>
            <InputGroup class='tw:w-3/4'>
                <FontInput
                    fonts={fonts()}
                    value={terminal().font}
                    onChange={v => { terminal().font = v; save() }}
                />
                <NumberInput
                    class='font-size-input tw:[&_input]:rounded-s-none'
                    max={48}
                    aria-label={t('Font size')}
                    value={terminal().fontSize}
                    onChange={value => {
                        if (value !== null) {
                            terminal().fontSize = Math.min(50, Math.max(5, value))
                            save()
                        }
                    }}
                />
            </InputGroup>
        </FormLine>

        <div class='tw:grid tw:grid-cols-12 tw:gap-4'>
            <div class='tw:col-span-12 tw:md:col-span-6'>
                <ConfigToggle title={t('Enable font ligatures')} path='terminal.ligatures' />
                <FormLine title={t('Normal font weight')}>{numberInput('fontWeight', { min: 100, max: 900, step: 100 })}</FormLine>
                <FormLine title={t('Bold font weight')}>{numberInput('fontWeightBold', { min: 100, max: 900, step: 100 })}</FormLine>
            </div>
            <div class='tw:col-span-12 tw:md:col-span-6'>
                <ColorSchemePreview scheme={terminal().colorScheme} fontPreview />
            </div>
        </div>

        <div class='content-box'>
            <Show when={!themes.findCurrentTheme().followsColorScheme}>
                <FormLine title={t('Terminal background')}>
                    <RadioButtons
                        aria-label='background'
                        options={[
                            { value: 'theme', label: t('From theme') },
                            { value: 'colorScheme', label: t('From color scheme') },
                        ]}
                        value={terminal().background}
                        onChange={v => { terminal().background = v; save() }}
                    />
                </FormLine>
            </Show>

            <FormLine title={t('Cursor shape')}>
                <RadioButtons
                    aria-label='cursor'
                    options={[
                        { value: 'block', label: '█' },
                        { value: 'beam', label: '|' },
                        { value: 'underline', label: '▁' },
                    ]}
                    value={terminal().cursor}
                    onChange={v => { terminal().cursor = v; save() }}
                />
            </FormLine>

            <ConfigToggle title={t('Blink cursor')} path='terminal.cursorBlink' />

            <FormLine title={t('Minimum contrast ratio')}>{numberInput('minimumContrastRatio', { min: 1, max: 21, step: 0.5 })}</FormLine>

            <ConfigToggle
                title={t('Nerd Font symbols')}
                description={t('Draws Nerd Font icons without a patched font')}
                path='terminal.nerdFontSymbols'
                default
            />

            <FormLine title={t('Fallback font')} description={t('A second font family used to display characters missing in the main font')}>
                <FontInput fonts={fonts()} value={terminal().fallbackFont} onChange={v => { terminal().fallbackFont = v; save() }} />
            </FormLine>

            <FormLine title={t('Line padding')} description={t('Additional space between lines')}>{numberInput('linePadding')}</FormLine>

            <FormLine title={t('Custom CSS')}><></></FormLine>

            <Textarea
                class='tw:mb-12'
                value={config.store.appearance.css}
                onInput={e => { config.store.appearance.css = e.currentTarget.value; saveDebounced() }}
            />
        </div>
    </div>
}
