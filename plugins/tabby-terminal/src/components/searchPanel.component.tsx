/* eslint-disable solid/no-innerhtml -- only bundled SVG icons (`?raw` imports) are inserted as HTML */
import { Show, createSignal, onCleanup, onSettled, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Subject, debounceTime } from 'rxjs'
import { _, Button, ConfigService, Input, InputGroup, InputGroupText, NotificationsService, TranslateService, cn, tooltip, useService, useSubscription, useTranslate } from 'tabby-core'
import type { SearchOptions, SearchState } from '../frontends/frontend'
import type { BaseTerminalTabComponent } from '../api/baseTerminalTab.component'
import caseIcon from '../icons/case.svg?raw'
import regexpIcon from '../icons/regexp.svg?raw'
import wholeWordIcon from '../icons/whole-word.svg?raw'
import arrowUpIcon from '../icons/arrow-up.svg?raw'
import arrowDownIcon from '../icons/arrow-down.svg?raw'
import closeIcon from '../icons/close.svg?raw'
import './searchPanel.component.scss'

const HOLD_DELAY = 400
const REPEAT_INTERVAL = 100

export interface SearchPanelProps {
    /** The terminal to search in (its `frontend`); focus requests come from `tab.showSearch()` */
    tab: BaseTerminalTabComponent<any>
    class?: string
    onClose: () => void
}

type ToggleOption = 'caseSensitive' | 'regex' | 'wholeWord'

/**
 * The terminal search bar (was `search-panel`). Searches as you type
 * (debounced), Enter/Up go to the previous match, Down to the next one, and
 * holding Enter cycles through matches.
 */
export function SearchPanel (props: SearchPanelProps): JSX.Element {
    const t = useTranslate()
    const config = useService(ConfigService)
    const notifications = useService(NotificationsService)
    const translate = useService(TranslateService)

    const [query, setQuery] = createSignal('')
    const [state, setState] = createSignal<SearchState>({ resultCount: 0 })
    const [options, setOptions] = createSignal<SearchOptions>({
        incremental: true,
        ...untrack(() => config.store.terminal.searchOptions),
    })

    let input!: HTMLInputElement
    let currentQuery = ''
    let holdTimer: ReturnType<typeof setTimeout> | null = null
    let repeatTimer: ReturnType<typeof setInterval> | null = null
    /** Whether the current Enter press has searched yet (by repeating) */
    let searchedThisPress = false

    const queryChanged = new Subject<string>()
    const debounced = queryChanged.pipe(debounceTime(250)).subscribe(() => findPrevious(true))

    const frontend = () => props.tab.frontend

    const find = (direction: 'next' | 'previous', incremental = false) => {
        const f = frontend()
        if (!currentQuery || !f) {
            return
        }
        const searchOptions = { ...options(), incremental: incremental || undefined } as SearchOptions
        const result = direction === 'next'
            ? f.findNext(currentQuery, searchOptions)
            : f.findPrevious(currentQuery, searchOptions)
        setState(result)
        if (!result.resultCount) {
            notifications.notice(translate.instant('Not found'))
        }
        return result
    }
    const findNext = (incremental = false) => find('next', incremental)
    const findPrevious = (incremental = false) => find('previous', incremental)

    const onQueryChange = (value: string) => {
        currentQuery = value
        setQuery(value)
        setState({ resultCount: 0 })
        queryChanged.next(value)
    }

    const stopRepeat = (fireOnTap = false) => {
        const pressed = !!holdTimer || !!repeatTimer
        if (holdTimer) {
            clearTimeout(holdTimer)
            holdTimer = null
        }
        if (repeatTimer) {
            clearInterval(repeatTimer)
            repeatTimer = null
        }
        // A release between the hold delay and the first repeat still counts as a tap
        if (fireOnTap && pressed && !searchedThisPress) {
            findPrevious()
        }
    }

    const onEnterDown = (event: KeyboardEvent) => {
        if (event.repeat || holdTimer || repeatTimer) {
            return
        }
        searchedThisPress = false
        holdTimer = setTimeout(() => {
            holdTimer = null
            repeatTimer = setInterval(() => {
                searchedThisPress = true
                const result = findPrevious()
                if (!result?.resultCount) {
                    // nothing to cycle through - one notice is enough
                    stopRepeat()
                }
            }, REPEAT_INTERVAL)
        }, HOLD_DELAY)
    }

    const toggle = (key: ToggleOption) => {
        const next = { ...options(), [key]: !options()[key] }
        setOptions(next)
        config.store.terminal.searchOptions.regex = next.regex
        config.store.terminal.searchOptions.caseSensitive = next.caseSensitive
        config.store.terminal.searchOptions.wholeWord = next.wholeWord
        config.save()
    }

    const focusInput = (text: string|null) => {
        if (text) {
            input.value = text
            onQueryChange(text)
        }
        input.focus()
        input.select()
    }

    onSettled(() => {
        focusInput(props.tab.pendingSearchText)
        props.tab.pendingSearchText = null
    })
    useSubscription(() => props.tab.searchFocusRequested$, text => {
        props.tab.pendingSearchText = null
        focusInput(text)
    })

    onCleanup(() => {
        debounced.unsubscribe()
        queryChanged.complete()
        stopRepeat()
    })

    const toggleButton = (key: ToggleOption, icon: string, hint: string) => <Button
        variant={options()[key] ? 'info' : 'ghost'}
        size='icon-sm'
        ref={tooltip(() => t(hint), { placement: 'bottom' })}
        onClick={() => toggle(key)}
        innerHTML={icon}
    />

    // `tw:flex` sits in the class list so a caller's `tw:hidden` can replace it
    return <div class={cn('search-panel tw:flex', props.class)}>
        <InputGroup>
            <Input
                ref={input}
                class={cn('search-input tw:h-full', state().resultCount === 0 && 'tw:text-destructive')}
                type='text'
                value={query()}
                placeholder={t('Search')}
                onInput={e => onQueryChange(e.currentTarget.value)}
                onClick={e => e.stopPropagation()}
                onBlur={() => stopRepeat(false)}
                onKeyDown={e => {
                    if (e.key === 'Enter') {
                        onEnterDown(e)
                    }
                }}
                onKeyUp={e => {
                    if (e.key === 'Enter') {
                        stopRepeat(true)
                    } else if (e.key === 'ArrowUp') {
                        findPrevious()
                    } else if (e.key === 'ArrowDown') {
                        findNext()
                    } else if (e.key === 'Escape') {
                        props.onClose()
                    }
                }}
            />
            <Show when={state().resultCount > 0}>
                <InputGroupText class='result-counter'>{(state().resultIndex ?? 0) + 1} / {state().resultCount}</InputGroupText>
            </Show>
        </InputGroup>

        <Show when={state().resultCount > 0}>
            <Button variant='ghost' size='icon-sm' ref={tooltip(() => t('Search up'), { placement: 'bottom' })} onClick={() => findPrevious()} innerHTML={arrowUpIcon} />
            <Button variant='ghost' size='icon-sm' ref={tooltip(() => t('Search down'), { placement: 'bottom' })} onClick={() => findNext()} innerHTML={arrowDownIcon} />
        </Show>

        <div class='tw:me-2' />

        {toggleButton('caseSensitive', caseIcon, _('Case sensitivity'))}
        {toggleButton('regex', regexpIcon, _('Regular expression'))}
        {toggleButton('wholeWord', wholeWordIcon, _('Whole word'))}

        <div class='tw:me-2' />

        <Button variant='ghost' size='icon-sm' onClick={() => props.onClose()} innerHTML={closeIcon} />
    </div>
}
