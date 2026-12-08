import { Show } from 'solid-js'
import { useActiveModal, useService, useTranslate } from 'tabby-core'
import { KnownHostSelector, SSHKnownHostsService } from '../services/sshKnownHosts.service'

export interface HostKeyPromptModalProps {
    selector: KnownHostSelector
    digest: string
}

/**
 * Asks whether to trust a host key. Closes with `true` (accept) or `false`
 * (disconnect); dismissing it rejects, which callers treat as `false`.
 * @hidden
 */
export function HostKeyPromptModal (props: HostKeyPromptModalProps) {
    const t = useTranslate()
    const modal = useActiveModal<boolean>()
    const knownHosts = useService(SSHKnownHostsService)
    // Read once, as ngOnInit did: saving the key must not flip the warning while the modal closes
    const knownHost = knownHosts.getFor(props.selector)
    const isMismatched = !!knownHost && knownHost.digest !== props.digest

    const accept = () => modal.close(true)
    const acceptAndSave = async () => {
        await knownHosts.store(props.selector, props.digest)
        accept()
    }
    const cancel = () => modal.close(false)

    return <>
        <div class='modal-header'>
            <h3 class='m-0'>{t('Host key verification')}</h3>
        </div>

        <div class='modal-body pt-0'>
            <Show when={isMismatched}>
                <div class='alert alert-danger'>
                    <strong>{t('Warning: remote host\'s key has suddenly changed!')}</strong>
                    <div>{t('You could be under a man-in-the-middle attack right now, or the host key could have just been changed.')}</div>
                </div>
                <div class='mb-3'>
                    <div class='d-flex align-items-center'>
                        <label>{t('Last known host key fingerprint')}</label>
                        <div class='badge text-bg-danger ms-auto'>{props.selector.type}</div>
                    </div>
                    <code class='known-digest'>{knownHost?.digest}</code>
                </div>
            </Show>

            <div class='mb-3'>
                <div class='d-flex align-items-center'>
                    <label>{t('Current host key fingerprint')}</label>
                    <div class='badge text-bg-success ms-auto'>{props.selector.type}</div>
                </div>
                <code class='current-digest'>{props.digest}</code>
            </div>
        </div>

        <div class='modal-footer'>
            <div class='w-100'>
                <button class={['d-block w-100 mb-3 btn btn-primary', { 'btn-danger': isMismatched }]} onClick={acceptAndSave}>
                    {t('Accept and remember key')}
                </button>
                <button class={['d-block w-100 mb-3 btn btn-secondary', { 'btn-warning': isMismatched }]} onClick={accept}>
                    {t('Accept just this once')}
                </button>
                <button class={['d-block w-100 btn btn-secondary', { 'btn-danger': !isMismatched }]} onClick={cancel}>
                    {t('Disconnect')}
                </button>
            </div>
        </div>
    </>
}

/** @deprecated Angular-era name */
export const HostKeyPromptModalComponent = HostKeyPromptModal
