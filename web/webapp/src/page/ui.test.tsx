import { createSignal, flush } from 'solid-js'
import { render } from '@solidjs/web'
import { afterEach, expect, it } from 'vitest'
import { Dialog, Result, createQuery } from './ui'

let dispose = () => { }
afterEach(() => {
    dispose()
    document.body.innerHTML = ''
})
const tick = async () => {
    await new Promise(resolve => setTimeout(resolve))
    flush()
}

// Browsers fire `close` in a later task; jsdom has neither method
HTMLDialogElement.prototype.showModal = function () { this.open = true }
HTMLDialogElement.prototype.close = function () {
    this.open = false
    setTimeout(() => this.dispatchEvent(new Event('close')))
}

it('keeps a dialog that is reopened before its close event', async () => {
    const [open, setOpen] = createSignal(true)
    dispose = render(() => <Dialog open={open()} onClose={() => setOpen(false)}>body</Dialog>, document.body)
    await tick()
    setOpen(false)
    flush()
    setOpen(true)
    flush()
    await tick()
    expect(document.querySelector('dialog')!.open).toBe(true)
    expect(document.querySelector('.dlg-box')?.textContent).toBe('body')

    // Esc closes the element itself, and the owner hears of it
    document.querySelector('dialog')!.close()
    await tick()
    expect(open()).toBe(false)
})

it('shows the latest query, not the slowest', async () => {
    const answers: Record<string, (text: string) => void> = {}
    const [q, setQ] = createSignal('a')
    dispose = render(() => {
        const query = createQuery(q, key => new Promise<string>(resolve => { answers[key] = resolve }))
        return <Result query={query}>{text => <p>{text}</p>}</Result>
    }, document.body)
    await tick()
    setQ('b')
    await tick()
    answers.b('second')
    await tick()
    answers.a('first')
    await tick()
    expect(document.body.textContent).toBe('second')
})
