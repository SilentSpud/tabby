import { For, Show, createSignal, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Checkbox, ColorPicker, ConfigService, Dropdown, PartialProfile, PlatformService, Profile, ProfilesService, Toggle, TranslateService, moveItemInArray, useService, useTranslate } from 'tabby-core'
import { ToggleLine } from './settingsForm'
import { HighlightRule, compileRule } from '../features/highlight/rules'

/** Log levels, offered while the list is empty */
export const EXAMPLE_RULES: HighlightRule[] = [
    { pattern: '\\b(?:ERROR|FATAL|CRITICAL)\\b', regex: true, caseSensitive: true, foreground: '#ffffff', background: '#c62828' },
    { pattern: '\\bWARN(?:ING)?\\b', regex: true, caseSensitive: true, foreground: '#000000', background: '#f9a825' },
    { pattern: '\\bINFO\\b', regex: true, caseSensitive: true, foreground: '#29b6f6' },
    { pattern: '\\bDEBUG\\b', regex: true, caseSensitive: true, foreground: '#9e9e9e' },
]

/** Settings > Highlighting: keyword rules coloured in terminal output */
export function HighlightSettingsTab (): JSX.Element {
    const t = useTranslate()
    const config = useService(ConfigService)
    const platform = useService(PlatformService)
    const translate = useService(TranslateService)
    const profilesService = useService(ProfilesService)

    const settings = () => config.store.terminal.highlight
    const stored = (): HighlightRule[] => settings().rules
    // The stored rules are plain objects, so the list renders copies taken on each edit
    const [revision, setRevision] = createSignal(0)
    const rules = (): HighlightRule[] => {
        revision()
        return stored().map(r => ({ ...r }))
    }
    const save = () => {
        setRevision(n => n + 1)
        config.save()
    }
    const updateRule = (index: number, fn: (rule: HighlightRule) => void) => {
        fn(stored()[index])
        save()
    }

    const [profiles, setProfiles] = createSignal<PartialProfile<Profile>[]>([])
    untrack(() => profilesService.getProfiles().then(list => setProfiles(list.filter(p => !p.isTemplate))))
    const profileLabel = (p: PartialProfile<Profile>) => p.group ? `${profilesService.resolveProfileGroupName(p.group)} / ${p.name}` : p.name

    const addRule = (rule?: HighlightRule) => {
        stored().push(rule ?? { pattern: '', regex: false, caseSensitive: false, foreground: null, background: '#c62828' })
        save()
    }
    const addExamples = () => {
        stored().push(...EXAMPLE_RULES.map(r => ({ ...r })))
        save()
    }
    const moveRule = (index: number, delta: number) => {
        if (index + delta >= 0 && index + delta < stored().length) {
            moveItemInArray(stored(), index, index + delta)
            save()
        }
    }
    const deleteRule = async (index: number) => {
        if ((await platform.showMessageBox({
            type: 'warning',
            message: translate.instant('Delete this rule?'),
            detail: stored()[index].pattern,
            buttons: [translate.instant('Delete'), translate.instant('Keep')],
            defaultId: 0,
            cancelId: 1,
        })).response === 0) {
            stored().splice(index, 1)
            save()
        }
    }
    const toggleProfile = (index: number, id: string) => updateRule(index, rule => {
        const list = rule.profiles ?? []
        rule.profiles = list.includes(id) ? list.filter(x => x !== id) : [...list, id]
    })

    const problem = (rule: HighlightRule) => {
        if (!rule.pattern) {
            return null
        }
        const result = compileRule(rule)
        return typeof result === 'string' ? result : null
    }

    return <div class='highlight-settings-tab content-box'>
        <h3 class='mb-3'>{t('Keyword highlighting')}</h3>

        <ToggleLine
            title={t('Highlight keywords')}
            description={t('Colors text in terminal output that matches the rules below')}
            checked={settings().enabled}
            onChange={v => { settings().enabled = v; save() }}
        />
        <ToggleLine
            title={t('In full-screen apps')}
            description={t('Also highlight in apps like less, vim or htop')}
            checked={settings().alternateScreen}
            onChange={v => { settings().alternateScreen = v; save() }}
        />

        <h3 class='mt-4 mb-2'>{t('Rules')}</h3>
        <div class='text-muted mb-2'>{t('Where rules overlap, the one higher in the list wins.')}</div>

        <For each={rules()} keyed={false}>{(rule, index) =>
            <div class='highlight-rule mb-2'>
                <div class='input-group'>
                    <div class='input-group-text'>
                        <Toggle
                            aria-label={t('Enabled')}
                            checked={rule().enabled !== false}
                            onChange={v => updateRule(index, r => { r.enabled = v })}
                        />
                    </div>
                    <input
                        class={['form-control', 'font-monospace', { 'is-invalid': !!problem(rule()) }]}
                        type='text'
                        placeholder={rule().regex ? t('Regular expression') : t('Text')}
                        aria-label={t('Pattern')}
                        value={rule().pattern}
                        onInput={e => {
                            const value = e.currentTarget.value
                            updateRule(index, r => { r.pattern = value })
                        }}
                    />
                    <div class='input-group-text gap-2'>
                        <Checkbox
                            text={t('Text')}
                            checked={!!rule().foreground}
                            onChange={v => updateRule(index, r => { r.foreground = v ? '#ffffff' : null })}
                        />
                        <Show when={rule().foreground}>
                            <ColorPicker
                                value={rule().foreground!}
                                hint={t('Text color')}
                                onChange={v => updateRule(index, r => { r.foreground = v })}
                            />
                        </Show>
                        <Checkbox
                            text={t('Background')}
                            checked={!!rule().background}
                            onChange={v => updateRule(index, r => { r.background = v ? '#c62828' : null })}
                        />
                        <Show when={rule().background}>
                            <ColorPicker
                                value={rule().background!}
                                hint={t('Background color')}
                                onChange={v => updateRule(index, r => { r.background = v })}
                            />
                        </Show>
                    </div>
                    <div class='input-group-text p-0 border-0'>
                        <Dropdown placement='bottom-end'>
                            <Dropdown.Toggle class='btn btn-link btn-sm' title={t('Options')} aria-label={t('Options')}>
                                <i class='nf nf-fw nf-fa-gear' />
                            </Dropdown.Toggle>
                            <Dropdown.Menu>
                                <Dropdown.Item active={!rule().regex} onSelect={() => updateRule(index, r => { r.regex = false })}>
                                    <i class={['nf', 'nf-fw', { 'nf-fa-check': !rule().regex }]} />
                                    <span>{t('Plain text')}</span>
                                </Dropdown.Item>
                                <Dropdown.Item active={!!rule().regex} onSelect={() => updateRule(index, r => { r.regex = true })}>
                                    <i class={['nf', 'nf-fw', { 'nf-fa-check': !!rule().regex }]} />
                                    <span>{t('Regex')}</span>
                                </Dropdown.Item>
                                <Dropdown.Item active={!!rule().caseSensitive} onSelect={() => updateRule(index, r => { r.caseSensitive = !r.caseSensitive })}>
                                    <i class={['nf', 'nf-fw', { 'nf-fa-check': !!rule().caseSensitive }]} />
                                    <span>{t('Case sensitive')}</span>
                                </Dropdown.Item>
                            </Dropdown.Menu>
                        </Dropdown>
                        <Dropdown placement='bottom-end'>
                            <Dropdown.Toggle
                                class={['btn', 'btn-link', 'btn-sm', { 'text-info': !!rule().profiles?.length }]}
                                title={rule().profiles?.length ? t('Only some profiles') : t('All profiles')}
                                aria-label={t('Profiles')}
                            >
                                <i class='nf nf-fw nf-fa-filter' />
                            </Dropdown.Toggle>
                            <Dropdown.Menu class='highlight-rule-profiles'>
                                <Dropdown.Item active={!rule().profiles?.length} onSelect={() => updateRule(index, r => { r.profiles = [] })}>
                                    <i class={['nf', 'nf-fw', { 'nf-fa-check': !rule().profiles?.length }]} />
                                    <span>{t('All profiles')}</span>
                                </Dropdown.Item>
                                <For each={profiles()}>{profile =>
                                    <Dropdown.Item
                                        active={!!rule().profiles?.includes(profile.id!)}
                                        keepOpen
                                        onSelect={() => toggleProfile(index, profile.id!)}
                                    >
                                        <i class={['nf', 'nf-fw', { 'nf-fa-check': !!rule().profiles?.includes(profile.id!) }]} />
                                        <span>{profileLabel(profile)}</span>
                                    </Dropdown.Item>
                                }</For>
                            </Dropdown.Menu>
                        </Dropdown>
                        <button
                            class='btn btn-link btn-sm'
                            title={t('Move up')}
                            aria-label={t('Move up')}
                            disabled={index === 0}
                            onClick={() => moveRule(index, -1)}
                        >
                            <i class='nf nf-fw nf-fa-arrow_up' />
                        </button>
                        <button
                            class='btn btn-link btn-sm'
                            title={t('Move down')}
                            aria-label={t('Move down')}
                            disabled={index === rules().length - 1}
                            onClick={() => moveRule(index, 1)}
                        >
                            <i class='nf nf-fw nf-fa-arrow_down' />
                        </button>
                        <button class='btn btn-link btn-sm' title={t('Delete')} aria-label={t('Delete')} onClick={() => deleteRule(index)}>
                            <i class='nf nf-fw nf-fa-trash_can' />
                        </button>
                    </div>
                </div>
                <Show when={problem(rule())}>
                    {message => <div class='text-danger small mt-1'>{translate.instant(message())}</div>}
                </Show>
            </div>
        }</For>

        <div class='d-flex gap-2 mt-2'>
            <button class='btn btn-secondary' onClick={() => addRule()}>
                <i class='nf nf-fa-plus' />
                <span>{t('New rule')}</span>
            </button>
            <Show when={!rules().length}>
                <button class='btn btn-secondary' onClick={addExamples}>
                    <i class='nf nf-fa-list' />
                    <span>{t('Add log level examples')}</span>
                </button>
            </Show>
        </div>
    </div>
}
