import { createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Button, ModalBody, ModalFooter, ModalHeader, ModalTitle, PasswordInput, autofocus, useActiveModal, useTranslate } from 'tabby-core'

/** Asks for a new master passphrase; closes with the passphrase, or `null` on cancel */
export function SetVaultPassphraseModal (): JSX.Element {
    const t = useTranslate()
    const modal = useActiveModal<string|null>()
    const [passphrase, setPassphrase] = createSignal('')
    let input!: HTMLInputElement
    // read the element: a staged signal write may not have landed yet
    const ok = () => modal.close(input.value)
    const cancel = () => modal.close(null)

    return <>
        <ModalHeader class='tw:pb-0'>
            <ModalTitle class='tw:text-2xl tw:font-medium'>{t('Set master passphrase')}</ModalTitle>
        </ModalHeader>
        <ModalBody>
            <div class='tw:mb-2'>{t('You can change it later, but it\'s unrecoverable if forgotten.')}</div>
            <PasswordInput
                autoComplete='new-password'
                ref={el => {
                    input = el
                    autofocus(el)
                    // PasswordInput has no onKeyUp; Enter acted on keyup before
                    el.addEventListener('keyup', e => { if (e.key === 'Enter') { ok() } })
                }}
                value={passphrase()}
                placeholder={t('Master passphrase')}
                aria-label={t('Master passphrase')}
                onInput={setPassphrase}
                onKeyDown={e => {
                    if (e.key === 'Escape') {
                        e.preventDefault()
                        e.stopPropagation()
                        cancel()
                    }
                }}
            />
        </ModalBody>
        <ModalFooter>
            <Button onClick={ok}>{t('Set passphrase')}</Button>
            <Button variant='outline' onClick={cancel}>{t('Cancel')}</Button>
        </ModalFooter>
    </>
}
