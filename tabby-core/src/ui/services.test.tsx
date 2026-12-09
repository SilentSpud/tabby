import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSignal, flush } from 'solid-js'
import { BehaviorSubject, Subject } from 'rxjs'
import { Injector } from '../di'
import { TranslateService, formatDate, useTranslate } from './i18n'
import { parsePo } from './po'
import { NotificationsService, Toaster } from './notifications'
import { useObservable, useSubscription } from './rx'
import { formatFileSize } from './format'
import { alwaysVisibleTypeahead, autofocus, dropZone, fastHtmlBind, infiniteScroll } from './refs'
import { Mounted, mount, settle } from './test-utils'

let mounted: Mounted | null = null
afterEach(() => {
    mounted?.dispose()
    mounted = null
    document.body.innerHTML = ''
})

const PO = `msgid ""
msgstr ""
"Content-Type: text/plain; charset=UTF-8\\n"

#: tabby-local/src/components/terminalTab.component.ts:113
msgid "\\"{command}\\" is still running. Close?"
msgstr "\\"{command}\\" läuft noch. Schließen?"

msgid "{count, plural, one {# tab} other {# tabs}}"
msgstr "{count, plural, one {# Tab} other {# Tabs}}"

msgid "Multi"
"line"
msgstr "Mehr"
"zeilig"

msgid "Untranslated"
msgstr ""

msgctxt "[Dynamic] port forwarding"
msgid "Dynamic"
msgstr "Dynamisch"

msgid "Save"
msgstr "Speichern"
`

describe('parsePo', () => {
    it('reads entries, continuation lines, escapes and contexts', () => {
        const table = parsePo(PO)
        expect(table['"{command}" is still running. Close?']).toBe('"{command}" läuft noch. Schließen?')
        expect(table.Multiline).toBe('Mehrzeilig')
        expect(table.Untranslated).toBe('Untranslated')
        expect(table['[Dynamic] port forwarding\u0004Dynamic']).toBe('Dynamisch')
        expect(table.Dynamic).toBeUndefined()
        expect(table.Save).toBe('Speichern')
        expect(table['']).toBeUndefined()
    })

    it('parses the real de-DE.po', async () => {
        const text = (await import('../../../locale/de-DE.po?raw')).default
        const table = parsePo(text)
        expect(Object.keys(table).length).toBeGreaterThan(500)
        expect(table['Abort all']).toBe('Alles abbrechen')
    })
})

describe('TranslateService', () => {
    function service () {
        const translate = Injector.create([]).get(TranslateService)
        translate.setLoader(async lang => lang === 'de-DE' ? parsePo(PO) : lang === 'en-US' ? { 'Source text': 'English text' } : {})
        return translate
    }

    it('falls back to the en-US table for keys the language lacks', async () => {
        const translate = service()
        await translate.use('de-DE')
        expect(translate.instant('Source text')).toBe('English text')
        expect(translate.instant('Save')).toBe('Speichern')
    })

    it('formats ICU messages for missing keys (CustomMissingTranslationHandler)', () => {
        const translate = service()
        expect(translate.instant('Save')).toBe('Save')
        expect(translate.instant('Hello {name}', { name: 'Ada' })).toBe('Hello Ada')
        expect(translate.instant('{count, plural, one {# tab} other {# tabs}}', { count: 3 })).toBe('3 tabs')
        expect(translate.instant('Connect to "%s"...')).toBe('Connect to "%s"...')
        expect(translate.instant(['Save', 'Cancel'])).toEqual({ Save: 'Save', Cancel: 'Cancel' })
    })

    it('switches languages through the loader and notifies', async () => {
        const translate = service()
        const changes: string[] = []
        translate.onLangChange.subscribe(e => changes.push(e.lang))
        await translate.use('de-DE')
        expect(translate.currentLang).toBe('de-DE')
        expect(changes).toEqual(['de-DE'])
        expect(translate.instant('Save')).toBe('Speichern')
        expect(translate.instant('"{command}" is still running. Close?', { command: 'vim' })).toBe('"vim" läuft noch. Schließen?')
        expect(translate.instant('{count, plural, one {# tab} other {# tabs}}', { count: 1 })).toBe('1 Tab')
        expect(translate.instant('Not in table')).toBe('Not in table')
    })

    it('t() re-renders components on language change', async () => {
        mounted = mount(() => {
            const t = useTranslate()
            return <button>{t('Save')}</button>
        })
        const translate = mounted.injector.get(TranslateService)
        translate.setLoader(async () => parsePo(PO))
        expect(document.querySelector('button')!.textContent).toBe('Save')
        await translate.use('de-DE')
        flush()
        expect(document.querySelector('button')!.textContent).toBe('Speichern')
    })

    it('stream() emits on every language change', async () => {
        const translate = service()
        const values: string[] = []
        translate.stream('Save').subscribe(v => values.push(v))
        await translate.use('de-DE')
        expect(values).toEqual(['Save', 'Speichern'])
    })

    it('formatDate replaces the tabbyDate pipe', () => {
        expect(formatDate('2024-03-05T10:20:30Z', 'en-US', { dateStyle: 'medium', timeZone: 'UTC' })).toBe('Mar 5, 2024')
        expect(formatDate('garbage', 'en-US')).toBe('')
    })
})

describe('NotificationsService', () => {
    it('shows toasts through solid-sonner and suppresses duplicates', async () => {
        mounted = mount(() => <Toaster />)
        const notifications = mounted.injector.get(NotificationsService)
        notifications.info('Copied', 'to clipboard')
        notifications.info('Copied', 'to clipboard')
        notifications.error('Failed')
        await settle(20)
        const toasts = [...document.querySelectorAll('[data-sonner-toast]')]
        expect(toasts).toHaveLength(2)
        expect(document.body.textContent).toContain('Copied')
        expect(document.body.textContent).toContain('to clipboard')
        expect(document.querySelector('.toast-error')).toBeInTheDocument()
        notifications.clear()
    })
})

describe('RxJS bridge', () => {
    it('useObservable follows a BehaviorSubject and unsubscribes on dispose', async () => {
        const subject = new BehaviorSubject('one')
        mounted = mount(() => {
            const value = useObservable(subject)
            return <span>{value()}</span>
        })
        expect(document.querySelector('span')!.textContent).toBe('one')
        subject.next('two')
        await settle()
        expect(document.querySelector('span')!.textContent).toBe('two')
        expect(subject.observed).toBe(true)
        mounted.dispose()
        mounted = null
        expect(subject.observed).toBe(false)
    })

    it('useObservable with an initial value does not suspend; accessor sources switch', async () => {
        const a = new Subject<number>()
        const b = new BehaviorSubject(100)
        const [useB, setUseB] = createSignal(false)
        mounted = mount(() => {
            const value = useObservable(() => useB() ? b : a, -1)
            return <span>{value()}</span>
        })
        expect(document.querySelector('span')!.textContent).toBe('-1')
        a.next(5)
        await settle()
        expect(document.querySelector('span')!.textContent).toBe('5')
        setUseB(true)
        await settle()
        expect(document.querySelector('span')!.textContent).toBe('100')
        expect(a.observed).toBe(false)
    })

    it('useSubscription runs side effects for the owner lifetime', () => {
        const subject = new Subject<string>()
        const seen: string[] = []
        mounted = mount(() => {
            useSubscription(subject, v => seen.push(v))
            return null
        })
        subject.next('x')
        mounted.dispose()
        mounted = null
        subject.next('y')
        expect(seen).toEqual(['x'])
    })
})

describe('formatFileSize', () => {
    it('matches the filesize pipe', () => {
        expect(formatFileSize(1536)).toBe('1.54 kB')
        expect(formatFileSize(1536, { base: 2, standard: 'jedec' })).toBe('1.5 KB')
        expect(formatFileSize(0)).toBe('0 B')
        expect(formatFileSize(undefined)).toBe('')
    })
})

describe('directive refs', () => {
    it('autofocus focuses after attachment, optionally selecting', async () => {
        mounted = mount(() => <>
            <input class='a' value='hello' ref={autofocus({ select: true })} />
        </>)
        await settle()
        const input = document.querySelector<HTMLInputElement>('input.a')!
        expect(document.activeElement).toBe(input)
        expect(input.selectionStart).toBe(0)
        expect(input.selectionEnd).toBe(5)
        mounted.dispose()
        mounted = mount(() => <button ref={autofocus}>x</button>)
        await settle()
        expect(document.activeElement).toBe(document.querySelector('button'))
    })

    it('autofocus can put the caret at the end of a textarea', async () => {
        mounted = mount(() => <textarea ref={autofocus({ caretAtEnd: true })}>a note</textarea>)
        await settle()
        const area = document.querySelector('textarea')!
        expect(document.activeElement).toBe(area)
        expect(area.selectionStart).toBe(6)
        expect(area.selectionEnd).toBe(6)
    })

    it('fastHtmlBind renders HTML and routes link clicks', () => {
        const open = vi.fn()
        const [html, setHtml] = createSignal('<b>bold</b>')
        mounted = mount(() => <div class='content' ref={fastHtmlBind(html, open)} />)
        const div = document.querySelector('.content')!
        expect(div.innerHTML).toBe('<b>bold</b>')
        setHtml('<a href="https://example.org/">site</a>')
        flush()
        const event = new MouseEvent('click', { bubbles: true, cancelable: true })
        div.querySelector('a')!.dispatchEvent(event)
        expect(open).toHaveBeenCalledWith('https://example.org/')
        expect(event.defaultPrevented).toBe(true)
    })

    it('alwaysVisibleTypeahead replays an input event on focus', async () => {
        const onInput = vi.fn()
        mounted = mount(() => <input ref={alwaysVisibleTypeahead} onInput={onInput} />)
        document.querySelector('input')!.dispatchEvent(new FocusEvent('focus'))
        await settle()
        expect(onInput).toHaveBeenCalled()
    })

    it('dropZone shows the hint and hands over the upload', async () => {
        const upload = { getName: () => 'x' } as any
        const onTransfer = vi.fn()
        mounted = mount(() => <div class='zone' ref={dropZone({ startUpload: async () => upload, onTransfer })} />)
        const zone = document.querySelector('.zone')!
        zone.dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true }))
        expect(zone.querySelector('.drop-zone-hint')).toBeInTheDocument()
        zone.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }))
        await settle()
        expect(onTransfer).toHaveBeenCalledWith(upload)
    })

    it('infiniteScroll fires near the end of the container', () => {
        const more = vi.fn()
        mounted = mount(() => <div class='list' ref={infiniteScroll(more, { distance: 2, throttle: 0 })} />)
        const list = document.querySelector<HTMLElement>('.list')!
        Object.defineProperties(list, {
            clientHeight: { value: 100 },
            scrollHeight: { value: 1000 },
            scrollTop: { value: 0, writable: true },
        })
        list.dispatchEvent(new Event('scroll'))
        expect(more).not.toHaveBeenCalled()
        list.scrollTop = 885
        list.dispatchEvent(new Event('scroll'))
        expect(more).toHaveBeenCalledTimes(1)
    })
})
