import type { JSX } from '@solidjs/web'
import { Alert, Button, ModalBody, ModalFooter, useActiveModal, useTranslate } from '../ui'

/** Props of `SafeModeModal` */
export interface SafeModeModalProps {
    /** Why third-party plugins were disabled (`BootstrapData.safeModeReason` / `globalThis.safeModeReason`) */
    error: unknown
}

/** Port of SafeModeModalComponent: tells the user that third-party plugins were disabled */
export function SafeModeModal (props: SafeModeModalProps): JSX.Element {
    const modal = useActiveModal<void>()
    const t = useTranslate()
    return <>
        <ModalBody>
            <Alert variant='destructive'>
                {t('Tabby could not start with your plugins, so all third party plugins have been disabled in this session. The error was:')}
            </Alert>
            <pre>{String(props.error)}</pre>
        </ModalBody>
        <ModalFooter>
            <Button onClick={() => modal.dismiss()}>{t('Close')}</Button>
        </ModalFooter>
    </>
}
