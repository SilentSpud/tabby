import { createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Button, Input, ModalBody, ModalFooter, ModalHeader, ModalTitle, autofocus, useActiveModal, useTranslate } from 'tabby-core'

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
        <ModalHeader class='tw:pb-0'>
            <ModalTitle class='tw:text-2xl tw:font-medium'>{t('Set master passphrase')}</ModalTitle>
        </ModalHeader>
        <ModalBody>
            <div class='tw:mb-2'>{t('You can change it later, but it\'s unrecoverable if forgotten.')}</div>
            <div class='tw:flex tw:gap-2'>
                <Input
                    class='tw:h-10 tw:text-base'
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
                <Button variant='secondary' size='icon' class='tw:size-10 tw:shrink-0' aria-label='Show passphrase' onClick={() => setShowPassphrase(!showPassphrase())}>
                    <i class='nf nf-fa-eye' />
                </Button>
            </div>
        </ModalBody>
        <ModalFooter>
            <Button onClick={ok}>{t('Set passphrase')}</Button>
            <Button variant='outline' onClick={cancel}>{t('Cancel')}</Button>
        </ModalFooter>
    </>
}
