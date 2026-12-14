import type { JSX } from '@solidjs/web'
import { Button, Input, ModalBody, ModalFooter, ModalHeader, ModalTitle, NotificationsService, PlatformService, useActiveModal, useService, useTranslate, type VaultSecret } from 'tabby-core'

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
        <ModalHeader class='tw:pb-0'>
            <ModalTitle class='tw:text-xl tw:font-medium'>{props.title}</ModalTitle>
        </ModalHeader>
        <ModalBody>
            <div class='tw:flex tw:gap-2'>
                <Input value={props.secret.value} disabled />
                <Button variant='secondary' size='icon' class='tw:shrink-0' aria-label={t('Copy')} onClick={copySecret}>
                    <i class='nf nf-fa-copy' />
                </Button>
            </div>
        </ModalBody>
        <ModalFooter>
            <Button onClick={() => modal.dismiss()}>{t('Close')}</Button>
        </ModalFooter>
    </>
}
