import { createSignal, onCleanup, onSettled } from 'solid-js'
import { Button, Label, ModalBody, ModalFooter, useActiveModal, useTranslate } from 'tabby-core'
import type { SFTPFile, SFTPSession } from '../session/sftp'

export interface SFTPDeleteModalProps {
    sftp: SFTPSession
    item: SFTPFile
}

/**
 * Deletes a file or a directory tree, showing the path being removed.
 * Closes itself when done; "Cancel" (or the modal going away) stops the walk.
 * @hidden
 */
export function SFTPDeleteModal (props: SFTPDeleteModalProps) {
    const t = useTranslate()
    const modal = useActiveModal<void>()
    const [progressMessage, setProgressMessage] = createSignal('')
    let cancelled = false

    const cancel = () => {
        cancelled = true
        modal.close()
    }
    onCleanup(() => { cancelled = true })

    const run = async (file: SFTPFile): Promise<void> => {
        setProgressMessage(file.fullPath)
        if (file.isDirectory) {
            for (const child of await props.sftp.readdir(file.fullPath)) {
                await run(child)
                if (cancelled) {
                    break
                }
            }
            await props.sftp.rmdir(file.fullPath)
        } else {
            await props.sftp.unlink(file.fullPath)
        }
    }

    onSettled(() => {
        run(props.item).catch(e => console.error('SFTP delete failed:', e)).finally(() => {
            if (!cancelled) {
                modal.close()
            }
        })
    })

    return <>
        <ModalBody>
            <Label>{t('Deleting')}</Label>
            <div class='tw:truncate'>{progressMessage()}</div>
        </ModalBody>
        <ModalFooter>
            <Button variant='destructive' onClick={cancel}>{t('Cancel')}</Button>
        </ModalFooter>
    </>
}
