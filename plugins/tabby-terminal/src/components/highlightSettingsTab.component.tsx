import { For, Show, createSignal, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import {
    Button, Checkbox, ColorPicker, ConfigService, Dropdown, Input, InputGroup, InputGroupText, NotificationsService, PartialProfile, PlatformService, Profile, ProfilesService, Toggle,
    NativeSelect, TranslateService, _, buttonVariants, cn, moveItemInArray, useService, useTranslate,
} from 'tabby-core'
import { ToggleLine } from './settingsForm'
import './highlightSettingsTab.component.css'
import {
    AnyHighlightRule, HighlightRule, TABLE_CONDITION_OPS, TableCondition, TableConditionOp, TableHighlightRule, compileRule, compileTableColumn,
    compileTableCondition, isTableRule,
} from '../features/highlight/rules'
import { HighlightRulesService } from '../services/highlightRules.service'
import { HIGHLIGHT_RULES_FILE, RulesDocumentError, mergeRules, parseRulesDocument, serializeRules, translateProblem } from '../features/highlight/storage'

/** Larger files are not rule lists someone meant to import */
const MAX_IMPORT_SIZE = 1024 * 1024

const OP_LABELS: Record<TableConditionOp, string> = {
    regex: _('matches'),
    '>': '>',
    '>=': '≥',
    '<': '<',
    '<=': '≤',
    between: _('between'),
}

/** Log levels, offered while the list is empty */
export const EXAMPLE_RULES: HighlightRule[] = [
    { pattern: '\\b(?:ERROR|FATAL|CRITICAL)\\b', regex: true, caseSensitive: true, foreground: '#ffffff', background: '#c62828' },
    { pattern: '\\bWARN(?:ING)?\\b', regex: true, caseSensitive: true, foreground: '#000000', background: '#f9a825' },
    { pattern: '\\bINFO\\b', regex: true, caseSensitive: true, foreground: '#29b6f6' },
    { pattern: '\\bDEBUG\\b', regex: true, caseSensitive: true, foreground: '#9e9e9e' },
]

interface RuleStyle {
    foreground?: string|null
    background?: string|null
}

/** Text and background colour, each switched on by its checkbox */
function StyleControls (props: { style: RuleStyle, update: (fn: (style: RuleStyle) => void) => void }): JSX.Element {
    const t = useTranslate()
    const swatch = (key: 'foreground'|'background', icon: string, label: string, initial: string) =>
        <span class='tw:flex tw:items-center tw:gap-1.5' title={label}>
            <Checkbox
                aria-label={label}
                checked={!!props.style[key]}
                onChange={v => props.update(s => { s[key] = v ? initial : null })}
            />
            <i class={`nf nf-fw ${icon}`} aria-hidden='true' />
            <Show when={props.style[key]} fallback={<span class='highlight-swatch-off' />}>
                {color => <ColorPicker value={color()} hint={label} onChange={v => props.update(s => { s[key] = v })} />}
            </Show>
        </span>
    return <InputGroupText class='highlight-style tw:gap-3'>
        {swatch('foreground', 'nf-fa-font', t('Text color'), '#ffffff')}
        {swatch('background', 'nf-fa-fill_drip', t('Background color'), '#c62828')}
    </InputGroupText>
}

interface RuleActionsProps {
    profiles: PartialProfile<Profile>[]
    selected: string[]
    profileLabel: (p: PartialProfile<Profile>) => string
    onAllProfiles: () => void
    onToggleProfile: (id: string) => void
    first: boolean
    last: boolean
    onMove: (delta: number) => void
    onDelete: () => void
}

/** The profile filter, reordering and delete buttons at the end of a rule's row */
function RuleActions (props: RuleActionsProps): JSX.Element {
    const t = useTranslate()
    return <>
        <Dropdown placement='bottom-end'>
            <Dropdown.Toggle
                class={cn(buttonVariants({ variant: 'ghost', size: 'icon-sm' }), !!props.selected.length && 'tw:text-info')}
                title={props.selected.length ? t('Only some profiles') : t('All profiles')}
                aria-label={t('Profiles')}
            >
                <i class='nf nf-fw nf-fa-filter' />
            </Dropdown.Toggle>
            <Dropdown.Menu class='highlight-rule-profiles'>
                <Dropdown.Item active={!props.selected.length} onSelect={() => props.onAllProfiles()}>
                    <i class={['nf', 'nf-fw', { 'nf-fa-check': !props.selected.length }]} />
                    <span>{t('All profiles')}</span>
                </Dropdown.Item>
                <For each={props.profiles}>{profile =>
                    <Dropdown.Item
                        active={props.selected.includes(profile.id!)}
                        keepOpen
                        onSelect={() => props.onToggleProfile(profile.id!)}
                    >
                        <i class={['nf', 'nf-fw', { 'nf-fa-check': props.selected.includes(profile.id!) }]} />
                        <span>{props.profileLabel(profile)}</span>
                    </Dropdown.Item>
                }</For>
            </Dropdown.Menu>
        </Dropdown>
        <Button variant='ghost' size='icon-sm' title={t('Move up')} aria-label={t('Move up')} disabled={props.first} onClick={() => props.onMove(-1)}>
            <i class='nf nf-fw nf-fa-arrow_up' />
        </Button>
        <Button variant='ghost' size='icon-sm' title={t('Move down')} aria-label={t('Move down')} disabled={props.last} onClick={() => props.onMove(1)}>
            <i class='nf nf-fw nf-fa-arrow_down' />
        </Button>
        <Button variant='ghost' size='icon-sm' title={t('Delete')} aria-label={t('Delete')} onClick={() => props.onDelete()}>
            <i class='nf nf-fw nf-fa-trash_can' />
        </Button>
    </>
}

/** Settings > Highlighting: keyword rules coloured in terminal output */
export function HighlightSettingsTab (): JSX.Element {
    const t = useTranslate()
    const config = useService(ConfigService)
    const platform = useService(PlatformService)
    const translate = useService(TranslateService)
    const notifications = useService(NotificationsService)
    const profilesService = useService(ProfilesService)
    const rulesService = useService(HighlightRulesService)

    const settings = () => config.store.terminal.highlight
    const stored = (): AnyHighlightRule[] => rulesService.rules
    // The stored rules are plain objects, so the list renders copies taken on each edit
    const [revision, setRevision] = createSignal(0)
    const rules = (): AnyHighlightRule[] => {
        revision()
        return stored().map(r => JSON.parse(JSON.stringify(r)))
    }
    const save = () => {
        setRevision(n => n + 1)
        rulesService.save().catch(error => notifications.error(translate.instant('Could not save the highlighting rules'), String(error?.message ?? error)))
    }
    const saveSettings = () => {
        setRevision(n => n + 1)
        config.save()
    }
    const updateRule = <T extends AnyHighlightRule = HighlightRule> (index: number, fn: (rule: T) => void) => {
        fn(stored()[index] as T)
        save()
    }
    const updateCondition = (index: number, c: number, fn: (condition: TableCondition) => void) =>
        updateRule<TableHighlightRule>(index, rule => fn(rule.conditions[c]))

    const [profiles, setProfiles] = createSignal<PartialProfile<Profile>[]>([])
    untrack(() => profilesService.getProfiles().then(list => setProfiles(list.filter(p => !p.isTemplate))))
    const profileLabel = (p: PartialProfile<Profile>) => p.group ? `${profilesService.resolveProfileGroupName(p.group)} / ${p.name}` : p.name

    const addRule = (rule?: AnyHighlightRule) => {
        stored().push(rule ?? { pattern: '', regex: false, caseSensitive: false, foreground: null, background: '#c62828' })
        save()
    }
    const addTableRule = () => addRule({ type: 'table', column: '', conditions: [{ op: '>', value: 80, foreground: null, background: '#c62828' }] })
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
    const [selected, setSelected] = createSignal<ReadonlySet<AnyHighlightRule>>(new Set())
    const isSelected = (index: number) => selected().has(stored()[index])
    const setRuleSelected = (index: number, value: boolean) => {
        const next = new Set([...selected()].filter(r => stored().includes(r)))
        if (value) {
            next.add(stored()[index])
        } else {
            next.delete(stored()[index])
        }
        setSelected(next)
    }
    const selectedCount = () => (revision(), stored().filter(r => selected().has(r)).length)

    const exportRules = async () => {
        const chosen = stored().filter(r => selected().has(r))
        const data = new TextEncoder().encode(serializeRules(chosen.length ? chosen : stored()))
        const download = await platform.startDownload(HIGHLIGHT_RULES_FILE, 0o644, data.length)
        if (download) {
            await download.write(data)
            download.close()
        }
    }

    const importRules = async () => {
        const [upload] = await platform.startUpload()
        if (!upload) {
            return
        }
        const name = upload.getName()
        const fail = (detail: string) => notifications.error(translate.instant('Could not import {name}', { name }), detail)
        if (upload.getSize() > MAX_IMPORT_SIZE) {
            upload.cancel()
            fail(translate.instant('The file is too large to be a list of rules'))
            return
        }
        let parsed: ReturnType<typeof parseRulesDocument>
        try {
            parsed = parseRulesDocument(new TextDecoder().decode(await upload.readAll()))
        } catch (error) {
            if (error instanceof RulesDocumentError) {
                fail(translate.instant(error.problem.message, error.problem.params))
                return
            }
            throw error
        }
        const problems = parsed.problems.map(p => translate.instant('Rule {index}: {problem}', {
            index: p.index,
            problem: translateProblem(p, (k, params) => translate.instant(k, params)),
        })).join('\n')
        if (!parsed.rules.length) {
            fail(problems || translate.instant('The file has no rules'))
            return
        }

        let mode: 'skip'|'replace' = 'skip'
        const duplicates = mergeRules(stored(), parsed.rules).duplicates.length
        if (duplicates) {
            const response = (await platform.showMessageBox({
                type: 'warning',
                message: translate.instant('{count, plural, one {# imported rule matches} other {# imported rules match}} an existing one', { count: duplicates }),
                detail: translate.instant('Rules match when they have the same pattern and options. Replacing takes the imported colors and profiles.'),
                buttons: [translate.instant('Skip them'), translate.instant('Replace existing'), translate.instant('Cancel')],
                defaultId: 0,
                cancelId: 2,
            })).response
            if (response === 2) {
                return
            }
            mode = response === 1 ? 'replace' : 'skip'
        }
        const merged = mergeRules(stored(), parsed.rules, mode)
        await rulesService.setRules(merged.rules)
        setRevision(n => n + 1)
        const summary = translate.instant('{count, plural, one {Imported # rule} other {Imported # rules}}', { count: merged.added.length + (mode === 'replace' ? merged.duplicates.length : 0) })
        if (problems) {
            notifications.error(summary, translate.instant('Some rules were skipped:') + '\n' + problems)
        } else {
            notifications.info(summary)
        }
    }

    const deleteRule = async (index: number) => {
        if ((await platform.showMessageBox({
            type: 'warning',
            message: translate.instant('Delete this rule?'),
            detail: describeRule(stored()[index]),
            buttons: [translate.instant('Delete'), translate.instant('Keep')],
            defaultId: 0,
            cancelId: 1,
        })).response === 0) {
            stored().splice(index, 1)
            save()
        }
    }
    const describeRule = (rule: AnyHighlightRule) => isTableRule(rule) ? translate.instant('Table column {column}', { column: rule.column }) : rule.pattern
    const toggleProfile = (index: number, id: string) => updateRule<AnyHighlightRule>(index, rule => {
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
    const columnProblem = (rule: TableHighlightRule) => {
        if (!rule.column) {
            return null
        }
        const result = compileTableColumn(rule)
        return typeof result === 'string' ? result : null
    }
    const conditionProblem = (condition: TableCondition) => {
        const result = compileTableCondition(condition)
        return typeof result === 'string' && (condition.op !== 'regex' || condition.pattern) ? result : null
    }
    const numberValue = (e: { currentTarget: HTMLInputElement }) => {
        const value = e.currentTarget.valueAsNumber
        return Number.isFinite(value) ? value : undefined
    }

    const tableRuleRow = (rule: () => TableHighlightRule, index: number) => <>
        <InputGroup class='highlight-row tw:min-h-8 tw:[&>*]:h-8'>
            <InputGroupText class='tw:gap-3'>
                <Checkbox
                    aria-label={t('Select for export')}
                    checked={isSelected(index)}
                    onChange={v => setRuleSelected(index, v)}
                />
                <Toggle
                    aria-label={t('Enabled')}
                    checked={rule().enabled !== false}
                    onChange={v => updateRule<TableHighlightRule>(index, r => { r.enabled = v })}
                />
            </InputGroupText>
            <InputGroupText class='tw:px-2' title={t('Table column')}>
                <i class='nf nf-fw nf-fa-table_columns' aria-hidden='true' />
            </InputGroupText>
            <Input
                class={cn('highlight-pattern tw:font-mono', !!columnProblem(rule()) && 'tw:border-destructive')}
                placeholder={t('Column header (regular expression)')}
                aria-label={t('Column header')}
                value={rule().column}
                onInput={e => {
                    const value = e.currentTarget.value
                    updateRule<TableHighlightRule>(index, r => { r.column = value })
                }}
            />
            <InputGroupText class='tw:gap-0 tw:px-0.5'>
                <Button
                    variant='ghost'
                    size='icon-sm'
                    class={cn(!!rule().caseSensitive && 'tw:text-info')}
                    title={t('Case sensitive')}
                    aria-label={t('Case sensitive')}
                    aria-pressed={rule().caseSensitive ? 'true' : 'false'}
                    onClick={() => updateRule<TableHighlightRule>(index, r => { r.caseSensitive = !r.caseSensitive })}
                >
                    <span class='tw:font-mono tw:text-xs' aria-hidden='true'>Aa</span>
                </Button>
                <RuleActions
                    profiles={profiles()}
                    selected={rule().profiles ?? []}
                    profileLabel={profileLabel}
                    onAllProfiles={() => updateRule<TableHighlightRule>(index, r => { r.profiles = [] })}
                    onToggleProfile={id => toggleProfile(index, id)}
                    first={index === 0}
                    last={index === rules().length - 1}
                    onMove={delta => moveRule(index, delta)}
                    onDelete={() => deleteRule(index)}
                />
            </InputGroupText>
        </InputGroup>
        <Show when={columnProblem(rule())}>
            {message => <div class='tw:text-destructive tw:text-sm tw:mt-1'>{translate.instant(message())}</div>}
        </Show>
        <div class='highlight-conditions tw:ms-8 tw:mt-1'>
            <For each={rule().conditions} keyed={false}>{(condition, c) =>
                <div class='highlight-condition tw:mb-1'>
                    <InputGroup class='highlight-row tw:min-h-8 tw:[&>*]:h-8'>
                        <NativeSelect
                            class='highlight-op tw:w-28 tw:flex-none!'
                            aria-label={t('Condition')}
                            onChange={e => {
                                const op = TABLE_CONDITION_OPS[e.currentTarget.selectedIndex]
                                updateCondition(index, c, x => {
                                    x.op = op
                                    if (op === 'between' && x.max === undefined) {
                                        x.max = (x.value ?? 0) + 10
                                    }
                                })
                            }}
                        >
                            <For each={TABLE_CONDITION_OPS}>{op => <option selected={op === condition().op}>{t(OP_LABELS[op])}</option>}</For>
                        </NativeSelect>
                        <Show when={condition().op === 'regex'} fallback={<>
                            <Input
                                class={cn('highlight-pattern tw:font-mono', !!conditionProblem(condition()) && 'tw:border-destructive')}
                                type='number'
                                step='any'
                                aria-label={condition().op === 'between' ? t('From') : t('Value')}
                                value={condition().value ?? ''}
                                onInput={e => {
                                    const value = numberValue(e)
                                    updateCondition(index, c, x => { x.value = value })
                                }}
                            />
                            <Show when={condition().op === 'between'}>
                                <InputGroupText>{t('and')}</InputGroupText>
                                <Input
                                    class={cn('highlight-pattern tw:font-mono', !!conditionProblem(condition()) && 'tw:border-destructive')}
                                    type='number'
                                    step='any'
                                    aria-label={t('To')}
                                    value={condition().max ?? ''}
                                    onInput={e => {
                                        const value = numberValue(e)
                                        updateCondition(index, c, x => { x.max = value })
                                    }}
                                />
                            </Show>
                        </>}>
                            <Input
                                class={cn('highlight-pattern tw:font-mono', !!conditionProblem(condition()) && 'tw:border-destructive')}
                                placeholder={t('Regular expression')}
                                aria-label={t('Pattern')}
                                value={condition().pattern ?? ''}
                                onInput={e => {
                                    const value = e.currentTarget.value
                                    updateCondition(index, c, x => { x.pattern = value })
                                }}
                            />
                        </Show>
                        <StyleControls style={condition()} update={fn => updateCondition(index, c, fn)} />
                        <InputGroupText class='tw:gap-0 tw:px-0.5'>
                            <Button
                                variant='ghost'
                                size='icon-sm'
                                title={t('Delete condition')}
                                aria-label={t('Delete condition')}
                                onClick={() => updateRule<TableHighlightRule>(index, r => { r.conditions.splice(c, 1) })}
                            >
                                <i class='nf nf-fw nf-fa-xmark' />
                            </Button>
                        </InputGroupText>
                    </InputGroup>
                    <Show when={conditionProblem(condition())}>
                        {message => <div class='tw:text-destructive tw:text-sm tw:mt-1'>{translate.instant(message())}</div>}
                    </Show>
                </div>
            }</For>
            <Button
                variant='ghost'
                size='sm'
                onClick={() => updateRule<TableHighlightRule>(index, r => { r.conditions.push({ op: '>', value: 0, foreground: null, background: '#f9a825' }) })}
            >
                <i class='nf nf-fa-plus' />
                <span>{t('Add condition')}</span>
            </Button>
        </div>
    </>

    return <div class='highlight-settings-tab content-box'>
        <h3 class='tw:mb-4'>{t('Keyword highlighting')}</h3>

        <ToggleLine
            title={t('Highlight keywords')}
            description={t('Colors text in terminal output that matches the rules below')}
            checked={settings().enabled}
            onChange={v => { settings().enabled = v; saveSettings() }}
        />
        <ToggleLine
            title={t('In full-screen apps')}
            description={t('Also highlight in apps like less, vim or htop')}
            checked={settings().alternateScreen}
            onChange={v => { settings().alternateScreen = v; saveSettings() }}
        />

        <h3 class='tw:mt-6 tw:mb-2'>{t('Rules')}</h3>
        <div class='tw:text-muted-foreground tw:mb-2'>{t('Where rules overlap, the one higher in the list wins.')}</div>
        <Show when={rulesService.filePath}>
            {path => <div class='tw:text-muted-foreground tw:text-sm tw:mb-2'>{t('Saved in {path}', { path: path() })}</div>}
        </Show>
        <Show when={rulesService.loadProblem}>
            {problem => <div class='tw:text-destructive tw:mb-2' role='alert'>
                {t('The rules file could not be read and will not be changed until it is fixed:')} {translate.instant(problem().message, problem().params)}
            </div>}
        </Show>

        <For each={rules()} keyed={false}>{(anyRule, index) =>
            <div class={['highlight-rule tw:mb-2', { 'highlight-table-rule': isTableRule(anyRule()) }]}>
                <Show when={!isTableRule(anyRule())} fallback={tableRuleRow(() => anyRule() as TableHighlightRule, index)}>
                {(() => {
                    const rule = () => anyRule() as HighlightRule
                    return <>
                <InputGroup class='highlight-row tw:min-h-8 tw:[&>*]:h-8'>
                    <InputGroupText class='tw:gap-3'>
                        <Checkbox
                            aria-label={t('Select for export')}
                            checked={isSelected(index)}
                            onChange={v => setRuleSelected(index, v)}
                        />
                        <Toggle
                            aria-label={t('Enabled')}
                            checked={rule().enabled !== false}
                            onChange={v => updateRule(index, r => { r.enabled = v })}
                        />
                    </InputGroupText>
                    <Input
                        class={cn('highlight-pattern tw:font-mono', !!problem(rule()) && 'tw:border-destructive')}
                        type='text'
                        placeholder={rule().regex ? t('Regular expression') : t('Text')}
                        aria-label={t('Pattern')}
                        value={rule().pattern}
                        onInput={e => {
                            const value = e.currentTarget.value
                            updateRule(index, r => { r.pattern = value })
                        }}
                    />
                    <StyleControls style={rule()} update={fn => updateRule<HighlightRule>(index, fn)} />
                    <InputGroupText class='tw:gap-0 tw:px-0.5'>
                        <Dropdown placement='bottom-end'>
                            <Dropdown.Toggle class={buttonVariants({ variant: 'ghost', size: 'icon-sm' })} title={t('Options')} aria-label={t('Options')}>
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
                        <RuleActions
                            profiles={profiles()}
                            selected={rule().profiles ?? []}
                            profileLabel={profileLabel}
                            onAllProfiles={() => updateRule(index, r => { r.profiles = [] })}
                            onToggleProfile={id => toggleProfile(index, id)}
                            first={index === 0}
                            last={index === rules().length - 1}
                            onMove={delta => moveRule(index, delta)}
                            onDelete={() => deleteRule(index)}
                        />
                    </InputGroupText>
                </InputGroup>
                <Show when={problem(rule())}>
                    {message => <div class='tw:text-destructive tw:text-sm tw:mt-1'>{translate.instant(message())}</div>}
                </Show>
                    </>
                })()}
                </Show>
            </div>
        }</For>

        <div class='tw:flex tw:gap-2 tw:mt-2'>
            <Button variant='secondary' onClick={() => addRule()}>
                <i class='nf nf-fa-plus' />
                <span>{t('New rule')}</span>
            </Button>
            <Button variant='secondary' onClick={addTableRule}>
                <i class='nf nf-fa-table' />
                <span>{t('New table rule')}</span>
            </Button>
            <Show when={!rules().length}>
                <Button variant='secondary' onClick={addExamples}>
                    <i class='nf nf-fa-list' />
                    <span>{t('Add log level examples')}</span>
                </Button>
            </Show>
            <div class='tw:flex-1' />
            <Button variant='secondary' onClick={() => importRules()}>
                <i class='nf nf-fa-file_import' />
                <span>{t('Import')}</span>
            </Button>
            <Button variant='secondary' disabled={!rules().length} onClick={() => exportRules()}>
                <i class='nf nf-fa-file_export' />
                <span>{selectedCount() ? t('Export {count} selected', { count: selectedCount() }) : t('Export all')}</span>
            </Button>
        </div>
    </div>
}
