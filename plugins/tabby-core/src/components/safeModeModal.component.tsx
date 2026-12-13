import type { JSX } from '@solidjs/web'
import { useActiveModal, useTranslate } from '../ui'

export interface SafeModeModalProps {
    /** Why third-party plugins were disabled (`BootstrapData.safeModeReason` / `globalThis.safeModeReason`) */
    error: unknown
}

/** Port of SafeModeModalComponent: tells the user that third-party plugins were disabled */
export function SafeModeModal (props: SafeModeModalProps): JSX.Element {
    const modal = useActiveModal<void>()
    const t = useTranslate()
    return <>
        <div class='modal-body'>
            <div class='alert alert-danger'>
                {t('Tabby could not start with your plugins, so all third party plugins have been disabled in this session. The error was:')}
            </div>
            <pre>{String(props.error)}</pre>
        </div>
        <div class='modal-footer'>
            <button class='btn btn-primary' onClick={() => modal.dismiss()}>{t('Close')}</button>
        </div>
    </>
}
