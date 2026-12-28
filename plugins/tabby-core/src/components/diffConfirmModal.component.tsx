import type { JSX } from '@solidjs/web'
import { Button, ModalBody, ModalFooter, ModalHeader, ModalService, ModalTitle, useActiveModal, useTranslate } from '../ui'
import { CodeDiffEditor } from '../ui/codeEditor'

/** Props of `DiffConfirmModal` */
export interface DiffConfirmModalProps {
    title: string
    /** What is saved now (left) */
    original: string
    /** What would be saved (right) */
    modified: string
    language?: string
    filename?: string
    /** Default: "Save" */
    confirmLabel?: string
}

/** Shows a diff and asks before saving it. Open it with {@link confirmDiff}. */
export function DiffConfirmModal (props: DiffConfirmModalProps): JSX.Element {
    const t = useTranslate()
    const modal = useActiveModal<boolean>()
    return <>
        <ModalHeader>
            <ModalTitle>{props.title}</ModalTitle>
        </ModalHeader>
        <ModalBody>
            <CodeDiffEditor
                class='diff-confirm-editor tw:h-[60vh]'
                data-testid='diff-confirm-editor'
                original={props.original}
                modified={props.modified}
                language={props.language}
                filename={props.filename}
            />
        </ModalBody>
        <ModalFooter>
            <Button data-testid='diff-confirm' data-autofocus='' onClick={() => modal.close(true)}>{props.confirmLabel ?? t('Save')}</Button>
            <Button variant='outline' data-testid='diff-cancel' onClick={() => modal.close(false)}>{t('Cancel')}</Button>
        </ModalFooter>
    </>
}

/** Resolves true when the user confirms the change; false on Cancel, Escape or a click outside */
export async function confirmDiff (modals: Pick<ModalService, 'open'>, props: DiffConfirmModalProps): Promise<boolean> {
    const result = await modals.open<DiffConfirmModalProps, boolean>(DiffConfirmModal, props, { size: 'xl', backdrop: 'static' }).result.catch(() => false)
    return result === true
}
