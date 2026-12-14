import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSignal, flush } from 'solid-js'
import { FileDownload, FileUpload, PlatformService, type FileTransfer } from '../api/platform'
import { ModalHost, ModalService } from '../ui'
import { Mounted, keydown, mount, settle } from '../ui/test-utils'
import { PromptModal } from './promptModal.component.tsx'
import { TransfersMenu } from './transfersMenu.component.tsx'

let mounted: Mounted | null = null
afterEach(() => {
    mounted?.dispose()
    mounted = null
    document.body.innerHTML = ''
})

describe('PromptModal (worked example 1)', () => {
    async function open (props = {}) {
        mounted = mount(() => <ModalHost />)
        const ref = mounted.injector.get(ModalService).open(PromptModal, { prompt: 'Name', value: 'old', ...props })
        await settle(10)
        return { ref, input: document.querySelector<HTMLInputElement>('.tabby-modal-content input:not([type=checkbox])')! }
    }

    it('focuses the input and resolves with the value on Enter', async () => {
        const { ref, input } = await open()
        expect(document.activeElement).toBe(input)
        expect(input.placeholder).toBe('Name')
        expect(input.type).toBe('text')
        input.value = 'new'
        input.dispatchEvent(new InputEvent('input', { bubbles: true }))
        // Solid 2 stages writes: a handler running in the same tick would still read 'old'
        flush()
        input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }))
        await expect(ref.result).resolves.toEqual({ value: 'new', remember: false })
    })

    it('shows the remember checkbox and password input', async () => {
        const { ref, input } = await open({ password: true, showRememberCheckbox: true })
        expect(input.type).toBe('password')
        document.querySelector<HTMLInputElement>('.tabby-modal-content input[type=checkbox]')!.click()
        flush()
        ;[...document.querySelectorAll<HTMLButtonElement>('.tabby-modal-content button')].find(b => b.textContent === 'OK')!.click()
        await expect(ref.result).resolves.toEqual({ value: 'old', remember: true })
    })

    it('resolves with null on Escape, like (keyup.esc)=cancel()', async () => {
        const { ref, input } = await open()
        keydown(input, 'Escape')
        await expect(ref.result).resolves.toBeNull()
    })
})

class TestDownload extends FileDownload {
    filePath = '/tmp/file.txt'
    constructor (private name: string, private size: number) { super() }
    getName () { return this.name }
    getSize () { return this.size }
    close () { }
    async write () { }
    progress (bytes: number) { this.increaseProgress(bytes) }
}

class TestUpload extends FileUpload {
    getName () { return 'up.bin' }
    getSize () { return 100 }
    getMode () { return 0o644 }
    async read () { return new Uint8Array() }
    close () { }
}

describe('TransfersMenu (worked example 3)', () => {
    function setup (transfers: FileTransfer[], response = 0) {
        const platform = {
            showItemInFolder: vi.fn(),
            showMessageBox: vi.fn(async () => ({ response })),
        }
        const [list, setList] = createSignal(transfers)
        mounted = mount(
            () => <TransfersMenu transfers={list()} onTransfersChange={setList} vibrant />,
            [{ provide: PlatformService, useValue: platform }],
        )
        return { platform, list }
    }

    it('lists transfers with icons, sizes and live progress', async () => {
        const download = new TestDownload('file.txt', 2048)
        setup([download, new TestUpload()])
        const rows = document.querySelectorAll('.transfers-menu.vibrant .transfer')
        expect(rows).toHaveLength(2)
        expect(rows[0].querySelector('.icon svg')).toBeInTheDocument()
        expect(rows[0].textContent).toContain('file.txt')
        expect(rows[0].querySelector('.size')!.textContent).toBe('2.05 kB')
        expect(rows[0].querySelector<HTMLElement>('[role=progressbar] > div')!.style.width).toBe('0%')

        download.progress(1024)
        await settle(300)
        expect(rows[0].querySelector<HTMLElement>('[role=progressbar] > div')!.style.width).toBe('50%')
        expect(rows[0].querySelector('[role=progressbar]')).toHaveAttribute('aria-valuenow', '50')
        expect(rows[0].querySelector('[role=progressbar] > div')).toHaveClass('tw:bg-info')
        expect(rows[0].querySelector('.speed')).toBeInTheDocument()
    })

    it('opens the file, removes one transfer and emits the new list', () => {
        const a = new TestDownload('a', 10)
        const b = new TestDownload('b', 10)
        const cancel = vi.spyOn(a, 'cancel')
        const { platform, list } = setup([a, b])
        document.querySelector<HTMLElement>('.transfer')!.click()
        expect(platform.showItemInFolder).toHaveBeenCalledWith('/tmp/file.txt')

        document.querySelector<HTMLButtonElement>('.transfer button')!.click()
        flush()
        expect(cancel).toHaveBeenCalled()
        expect(list()).toEqual([b])
        expect(platform.showItemInFolder).toHaveBeenCalledOnce()
        expect(document.querySelectorAll('.transfer')).toHaveLength(1)
    })

    it('asks before aborting active transfers', async () => {
        const { platform, list } = setup([new TestDownload('a', 10)], 1)
        document.querySelector<HTMLButtonElement>('.transfers-menu-header button')!.click()
        await settle()
        expect(platform.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ message: 'There are active file transfers', buttons: ['Abort all', 'Do not abort'] }))
        expect(list()).toHaveLength(1)
    })
})
