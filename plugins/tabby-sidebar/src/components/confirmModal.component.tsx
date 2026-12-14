import { onSettled } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Button, ModalBody, useActiveModal, useService } from 'tabby-core'
import { SidebarPlusI18nService } from '../i18n'

export interface ConfirmModalProps {
    message: string
    /** Defaults to the translated "Confirm". */
    confirmLabel?: string
    danger?: boolean
    /** Which button Enter activates. The fallback is the harmless answer. */
    defaultButton?: 'confirm'|'cancel'
}

/**
 * Small yes/no modal, HTML rather than a native OS dialog —
 * `platform.showMessageBox()` is a system confirm box, which is exactly what
 * every confirmation in this plugin is meant to avoid (piège #42).
 * Closes with `true` (confirm) or `false` (cancel); Escape dismisses.
 */
export function ConfirmModal (props: ConfirmModalProps): JSX.Element {
    const modal = useActiveModal<boolean>()
    const i18n = useService(SidebarPlusI18nService)
    let confirmButton!: HTMLButtonElement
    let cancelButton!: HTMLButtonElement

    // Focus where `defaultButton` says, so Enter activates it. Deferred: the
    // modal may still be animating in.
    onSettled(() => {
        const target = (props.defaultButton ?? 'cancel') === 'cancel' ? cancelButton : confirmButton
        setTimeout(() => target?.focus())
    })

    return <ModalBody class='sidebar-plus-confirm-modal tw:py-4'>
        <p class='tw:mt-0 tw:mb-4'>{props.message}</p>
        <div class='tw:flex'>
            <Button variant='secondary' class='tw:ms-auto' ref={cancelButton} onClick={() => modal.close(false)}>{i18n.t('Cancel')}</Button>
            <Button
                variant={(props.danger ?? true) ? 'destructive' : 'default'}
                class='tw:ms-2'
                ref={confirmButton}
                onClick={() => modal.close(true)}
            >{props.confirmLabel ?? i18n.t('Confirm')}</Button>
        </div>
    </ModalBody>
}
