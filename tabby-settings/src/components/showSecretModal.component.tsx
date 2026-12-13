import type { JSX } from '@solidjs/web'
import { NotificationsService, PlatformService, useActiveModal, useService, useTranslate, type VaultSecret } from 'tabby-core'

export interface ShowSecretModalProps {
    title: string
    secret: VaultSecret
}

/** Shows a vault secret with a copy button */
export function ShowSecretModal (props: ShowSecretModalProps): JSX.Element {
    const t = useTranslate()
    const modal = useActiveModal()
    const notifications = useService(NotificationsService)
    const platform = useService(PlatformService)

    const copySecret = () => {
        platform.setClipboard({ text: props.secret.value })
        notifications.info(t('Copied to clipboard'))
    }

    return <>
        <h4 class='modal-header m-0 pb-0'>{props.title}</h4>
        <div class='modal-body'>
            <div class='input-group w-100'>
                <input class='form-control' type='text' value={props.secret.value} disabled />
                <button class='btn btn-secondary' aria-label={t('Copy')} onClick={copySecret}>
                    <i class='nf nf-fa-copy' />
                </button>
            </div>
        </div>
        <div class='modal-footer'>
            <button class='btn btn-primary' onClick={() => modal.dismiss()}>{t('Close')}</button>
        </div>
    </>
}
