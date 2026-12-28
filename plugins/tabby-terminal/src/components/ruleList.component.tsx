import { Accessor, For, Show, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Button, InputGroup, InputGroupText, PlatformService, Toggle, TranslateService, cn, moveItemInArray, useService, useTranslate } from 'tabby-core'

/** Props of {@link RuleList}, an editable list of rules with toggle, reorder and delete controls. */
export interface RuleListProps<T extends { enabled?: boolean }> {
    rules: T[]
    /** `row`: one input-group line per rule; `card`: a bordered card whose body opens below the title */
    variant: 'row'|'card'
    /** Called when a rule's toggle is switched. */
    onEnabledChange: (index: number, enabled: boolean) => void
    /** Called with in-range indices only */
    onMove: (from: number, to: number) => void
    /** Called once the user confirms */
    onDelete: (index: number) => void
    /** Shown under the delete confirmation */
    describe: (rule: T) => string
    /** The rule's summary or, in a row, its inline fields */
    title: (rule: () => T, index: number) => JSX.Element
    /** Before the enable toggle, e.g. a selection checkbox */
    leading?: (rule: () => T, index: number) => JSX.Element
    /** Before the move and delete buttons */
    actions?: (rule: () => T, index: number) => JSX.Element
    /** Below the row; in a card with `expandKey`, only while it is expanded */
    children?: (rule: () => T, index: number) => JSX.Element
    /** Extra class for the element of one rule. */
    itemClass?: (rule: T) => string
    rowClass?: string
    /** Makes cards collapsible, keyed by this */
    expandKey?: (rule: T) => string
    /** Controlled expanded card */
    expanded?: string|null
    /** Called with the key of the card being opened, or null when it is closed. */
    onExpandedChange?: (key: string|null) => void
}

export interface RuleListState<T> {
    /** Copies of the stored rules, fresh after each edit (reactive) */
    rules: Accessor<T[]>
    /** Bumped on each edit and on {@link refresh} */
    revision: Accessor<number>
    /** Re-reads the rules after they changed elsewhere */
    refresh: () => void
    update: <U extends T = T> (index: number, fn: (rule: U) => void) => void
    add: (...rules: T[]) => void
    delete: (index: number) => void
    move: (from: number, to: number) => void
}

/**
 * List state for a {@link RuleList} over stored plain objects. Edits apply to the stored rules themselves, so
 * other references to them (a selection) survive, and `write` gets the edited list to store and save.
 */
export function createRuleListState<T> (opts: { read: () => T[], write: (list: T[]) => void }): RuleListState<T> {
    const [revision, setRevision] = createSignal(0)
    const refresh = () => setRevision(n => n + 1)
    const edit = (fn: (list: T[]) => void) => {
        const list = opts.read().slice()
        fn(list)
        opts.write(list)
        refresh()
    }
    return {
        rules: () => (revision(), JSON.parse(JSON.stringify(opts.read()))),
        revision,
        refresh,
        update: <U extends T = T> (index: number, fn: (rule: U) => void) => edit(list => fn(list[index] as U)),
        add: (...rules) => edit(list => list.push(...rules)),
        delete: index => edit(list => list.splice(index, 1)),
        move: (from, to) => edit(list => moveItemInArray(list, from, to)),
    }
}

/**
 * An ordered list of rules: enable toggle, title, move up/down, delete (confirmed) and, for cards, expand/collapse.
 * Rules are usually fresh copies after each edit, so rows are kept by position and get `(rule accessor, index)`.
 */
export function RuleList<T extends { enabled?: boolean }> (props: RuleListProps<T>): JSX.Element {
    const t = useTranslate()
    const platform = useService(PlatformService)
    const translate = useService(TranslateService)

    const [ownExpanded, setOwnExpanded] = createSignal<string|null>(null)
    const expanded = () => props.expanded !== undefined ? props.expanded : ownExpanded()
    const setExpanded = (key: string|null) => {
        setOwnExpanded(key)
        props.onExpandedChange?.(key)
    }
    const keyOf = (rule: T) => props.expandKey?.(rule) ?? null
    const isExpanded = (rule: T) => !props.expandKey || expanded() === keyOf(rule)
    const toggleExpanded = (rule: T) => setExpanded(isExpanded(rule) ? null : keyOf(rule))

    const move = (index: number, delta: number) => {
        if (index + delta >= 0 && index + delta < props.rules.length) {
            props.onMove(index, index + delta)
        }
    }
    const remove = async (index: number) => {
        if ((await platform.showMessageBox({
            type: 'warning',
            message: translate.instant('Delete this rule?'),
            detail: props.describe(props.rules[index]),
            buttons: [translate.instant('Delete'), translate.instant('Keep')],
            defaultId: 0,
            cancelId: 1,
        })).response === 0) {
            props.onDelete(index)
        }
    }

    const toggle = (rule: () => T, index: number) =>
        <Toggle aria-label={t('Enabled')} checked={rule().enabled !== false} onChange={v => props.onEnabledChange(index, v)} />
    const buttons = (index: number) => <>
        <Button variant='ghost' size='icon-sm' title={t('Move up')} aria-label={t('Move up')} disabled={index === 0} onClick={() => move(index, -1)}>
            <i class='nf nf-fw nf-fa-arrow_up' />
        </Button>
        <Button variant='ghost' size='icon-sm' title={t('Move down')} aria-label={t('Move down')} disabled={index === props.rules.length - 1} onClick={() => move(index, 1)}>
            <i class='nf nf-fw nf-fa-arrow_down' />
        </Button>
        <Button variant='ghost' size='icon-sm' title={t('Delete')} aria-label={t('Delete')} onClick={() => remove(index)}>
            <i class='nf nf-fw nf-fa-trash_can' />
        </Button>
    </>

    const row = (rule: () => T, index: number) =>
        <InputGroup class={cn('rule-list-row tw:min-h-8 tw:[&>*]:h-8', props.rowClass)}>
            <InputGroupText class='tw:gap-3'>
                {props.leading?.(rule, index)}
                {toggle(rule, index)}
            </InputGroupText>
            {props.title(rule, index)}
            <InputGroupText class='tw:gap-0 tw:px-0.5'>
                {props.actions?.(rule, index)}
                {buttons(index)}
            </InputGroupText>
        </InputGroup>

    const card = (rule: () => T, index: number) =>
        <div class={cn('rule-list-row tw:flex tw:items-center tw:gap-3 tw:p-2', props.rowClass)}>
            {props.leading?.(rule, index)}
            {toggle(rule, index)}
            <Show when={props.expandKey} fallback={<div class='tw:flex-1 tw:min-w-0'>{props.title(rule, index)}</div>}>
                <button
                    type='button'
                    class='tw:flex-1 tw:min-w-0 tw:text-start tw:bg-transparent tw:border-0 tw:p-0 tw:cursor-pointer tw:text-inherit'
                    aria-expanded={isExpanded(rule()) ? 'true' : 'false'}
                    onClick={() => toggleExpanded(rule())}
                >
                    {props.title(rule, index)}
                </button>
            </Show>
            {props.actions?.(rule, index)}
            <Show when={props.expandKey}>
                <Button variant='ghost' size='icon-sm' title={t('Edit')} aria-label={t('Edit')} onClick={() => toggleExpanded(rule())}>
                    <i class={cn('nf nf-fw', isExpanded(rule()) ? 'nf-fa-chevron_up' : 'nf-fa-chevron_down')} />
                </Button>
            </Show>
            {buttons(index)}
        </div>

    return <For each={props.rules} keyed={false}>{(rule, index) =>
        <div class={cn(
            'rule-list-item tw:mb-2',
            props.variant === 'card' && 'tw:rounded-md tw:border tw:border-solid tw:border-border',
            props.itemClass?.(rule()),
        )}>
            {props.variant === 'card' ? card(rule, index) : row(rule, index)}
            <Show when={props.children && isExpanded(rule())}>
                {props.children!(rule, index)}
            </Show>
        </div>
    }</For>
}
