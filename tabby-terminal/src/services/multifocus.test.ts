import { describe, expect, it } from 'vitest'
import { Subject } from 'rxjs'
import { bytesToString, Platform } from 'tabby-core'
import { BaseTerminalTabComponent } from '../api/baseTerminalTab.component'
import { MultifocusService } from './multifocus.service'

type MessageBox = { message: string }

function fixture (clipboard = 'PASTE') {
    const multifocus = new MultifocusService({} as any, { instant: (s: string) => s } as any)
    const prompts: MessageBox[] = []
    let answer: () => Promise<{ response: number }> = async () => ({ response: 0 })
    const terminal = {
        scrollOnInput: true,
        warnOnMultilinePaste: true,
        bracketedPaste: true,
        trimWhitespaceOnPaste: false,
        replaceNewlinesWithSpacesOnPaste: false,
    }
    const create = () => {
        const writes: string[] = []
        const tab = Object.assign(Object.create(BaseTerminalTabComponent.prototype), {
            session: { feedFromTerminal: (data: Uint8Array) => writes.push(bytesToString(data)) },
            destroyed: new Subject<void>(),
            state: { track: () => null, bump: () => null },
            frontend: { scrollToBottom: () => null, supportsBracketedPaste: () => false },
            alternateScreenActive: false,
            multifocus,
            config: { store: { terminal } },
            hostApp: { platform: Platform.Linux },
            translate: { instant: (s: string, p?: Record<string, unknown>) => s.replace(/\{(\w+)\}/g, (_, k) => String(p?.[k])) },
            platform: {
                readClipboard: async () => clipboard,
                showMessageBox: (options: MessageBox) => { prompts.push(options); return answer() },
            },
        }) as BaseTerminalTabComponent<any>
        return { tab, writes }
    }
    const source = create(), other = create()
    return {
        multifocus, terminal, prompts, source, other, create,
        answer: (fn: typeof answer) => { answer = fn },
        broadcast: () => multifocus.start(source.tab, [source.tab, other.tab, other.tab]),
    }
}

describe('broadcast input', () => {
    it('sends typed and hotkey input to every target once, but not what a target types', () => {
        const f = fixture()
        f.broadcast()
        f.source.tab.sendUserInput('x')
        f.source.tab.sendUserInput(new Uint8Array([0x1b, 0x4f, 0x48]))
        expect(f.source.writes).toEqual(['x', '\x1bOH'])
        expect(f.other.writes).toEqual(['x', '\x1bOH'])

        f.other.tab.sendUserInput('own')
        expect(f.source.writes).toEqual(['x', '\x1bOH'])
        expect(f.other.writes).toEqual(['x', '\x1bOH', 'own'])
    })

    it('keeps focus reports and programmatic input local', () => {
        const f = fixture()
        f.broadcast()
        f.source.tab.sendUserInput('\x1b[I')
        f.source.tab.sendInput('plugin')
        expect(f.source.writes).toEqual(['\x1b[I', 'plugin'])
        expect(f.other.writes).toEqual([])
    })

    it('stops when the source blurs or closes, not when another pane blurs', () => {
        const f = fixture()
        f.broadcast()
        f.multifocus.cancel(f.other.tab)
        expect(f.multifocus.getInputTargets(f.source.tab)).toHaveLength(2)
        f.multifocus.cancel(f.source.tab)
        expect(f.multifocus.getInputTargets(f.source.tab)).toEqual([f.source.tab])

        f.broadcast()
        const destroyed: Subject<void> = (f.source.tab as any).destroyed
        destroyed.next()
        expect(f.multifocus.getInputTargets(f.source.tab)).toEqual([f.source.tab])
        const third = f.create()
        f.multifocus.start(f.other.tab, [third.tab])
        expect(f.multifocus.getInputTargets(f.other.tab)).toEqual([f.other.tab, third.tab])
    })
})

describe('broadcast paste', () => {
    it('pastes locally without asking outside broadcast mode', async () => {
        const f = fixture()
        await f.source.tab.paste()
        expect(f.prompts).toHaveLength(0)
        expect(f.source.writes).toEqual(['PASTE'])
    })

    it('asks once, naming the tab count, even for a single line', async () => {
        const f = fixture('hunter2')
        f.broadcast()
        await f.source.tab.paste()
        expect(f.prompts.map(p => p.message)).toEqual(['Paste into 2 tabs?'])
        expect(f.source.writes).toEqual(['hunter2'])
        expect(f.other.writes).toEqual(['hunter2'])
    })

    it('asks even with the multi-line warning off and every target in the alternate screen', async () => {
        const f = fixture('one\ntwo')
        f.terminal.warnOnMultilinePaste = false
        f.source.tab.alternateScreenActive = true
        f.other.tab.alternateScreenActive = true
        f.broadcast()
        await f.source.tab.paste()
        expect(f.prompts.map(p => p.message)).toEqual(['Paste multiple lines into 2 tabs?'])
        expect(f.other.writes).toEqual(['one\rtwo'])
    })

    it('writes nothing when cancelled', async () => {
        const f = fixture()
        f.answer(async () => ({ response: 1 }))
        f.broadcast()
        await f.source.tab.paste()
        expect(f.source.writes).toEqual([])
        expect(f.other.writes).toEqual([])
    })

    it('drops the paste if the broadcast or a session changes while asking', async () => {
        const f = fixture()
        f.broadcast()
        f.answer(async () => {
            f.multifocus.cancel()
            return { response: 0 }
        })
        await f.source.tab.paste()
        expect(f.source.writes).toEqual([])

        const g = fixture()
        g.broadcast()
        g.answer(async () => {
            g.other.tab.session = { feedFromTerminal: () => { throw new Error('reconnected session') } } as any
            return { response: 0 }
        })
        await g.source.tab.paste()
        expect(g.source.writes).toEqual([])
    })

    it('brackets and trims per target', async () => {
        const f = fixture('  text  ')
        f.terminal.trimWhitespaceOnPaste = true
        f.source.tab.frontend!.supportsBracketedPaste = () => true
        f.other.tab.alternateScreenActive = true
        f.broadcast()
        await f.source.tab.paste()
        expect(f.source.writes).toEqual(['\x1b[200~text\x1b[201~'])
        expect(f.other.writes).toEqual(['  text  '])
    })
})
