import { createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { autofocus, useActiveModal, useTranslate } from 'tabby-core'

/** Asks for a new master passphrase; closes with the passphrase, or `null` on cancel */
export function SetVaultPassphraseModal (): JSX.Element {
    const t = useTranslate()
    const modal = useActiveModal<string|null>()
    const [passphrase, setPassphrase] = createSignal('')
    const [showPassphrase, setShowPassphrase] = createSignal(false)
    let input!: HTMLInputElement
    // read the element: a staged signal write may not have landed yet
    const ok = () => modal.close(input.value)
    const cancel = () => modal.close(null)

    return <>
        <h3 class='modal-header m-0 pb-0'>{t('Set master passphrase')}</h3>
        <div class='modal-body'>
            <div class='mb-2'>{t('You can change it later, but it\'s unrecoverable if forgotten.')}</div>
            <div class='input-group'>
                <input
                    class='form-control form-control-lg'
                    type={showPassphrase() ? 'text' : 'password'}
                    ref={[el => { input = el }, autofocus]}
                    value={passphrase()}
                    placeholder='Master passphrase'
                    onInput={e => setPassphrase(e.currentTarget.value)}
                    onKeyUp={e => { if (e.key === 'Enter') { ok() } }}
                    onKeyDown={e => {
                        if (e.key === 'Escape') {
                            e.preventDefault()
                            e.stopPropagation()
                            cancel()
                        }
                    }}
                />
                <button class='btn btn-secondary' aria-label='Show passphrase' onClick={() => setShowPassphrase(!showPassphrase())}>
                    <i class='nf nf-fa-eye' />
                </button>
            </div>
        </div>
        <div class='modal-footer'>
            <button class='btn btn-primary' onClick={ok}>{t('Set passphrase')}</button>
            <button class='btn btn-danger' onClick={cancel}>{t('Cancel')}</button>
        </div>
    </>
}
