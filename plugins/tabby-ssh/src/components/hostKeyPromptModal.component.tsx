import { For, Show } from 'solid-js'
import { Alert, Badge, Button, Label, ModalBody, ModalFooter, ModalHeader, ModalTitle, useActiveModal, useService, useTranslate } from 'tabby-core'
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
    const previousKeys = knownHosts.getContradictedKeys(props.selector, props.digest)
    const isMismatched = previousKeys.length > 0

    const accept = () => modal.close(true)
    const acceptAndSave = async () => {
        await knownHosts.store(props.selector, props.digest)
        accept()
    }
    const cancel = () => modal.close(false)

    return <>
        <ModalHeader>
            <ModalTitle>{t('Host key verification')}</ModalTitle>
        </ModalHeader>

        <ModalBody class='tw:pt-0'>
            <Show when={isMismatched}>
                <Alert variant='destructive' class='host-key-mismatch'>
                    <div>
                        <strong>{t('Warning: remote host\'s key has suddenly changed!')}</strong>
                        <div>{t('You could be under a man-in-the-middle attack right now, or the host key could have just been changed.')}</div>
                    </div>
                </Alert>
                <For each={previousKeys}>{key =>
                    <div class='tw:mb-4'>
                        <div class='tw:mb-1 tw:flex tw:items-center'>
                            <Label>{t('Last known host key fingerprint')}</Label>
                            <Badge variant='destructive' class='known-key-type tw:ms-auto'>{key.type}</Badge>
                        </div>
                        <code class='known-digest tw:break-all tw:text-sm'>{key.digest}</code>
                    </div>
                }</For>
            </Show>

            <div class='tw:mb-4'>
                <div class='tw:mb-1 tw:flex tw:items-center'>
                    <Label>{t('Current host key fingerprint')}</Label>
                    <Badge variant='success' class='current-key-type tw:ms-auto'>{props.selector.type}</Badge>
                </div>
                <code class='current-digest tw:break-all tw:text-sm'>{props.digest}</code>
            </div>
        </ModalBody>

        <ModalFooter>
            <div class='tw:flex tw:w-full tw:flex-col tw:gap-4'>
                <Button class='tw:w-full' variant={isMismatched ? 'destructive' : 'default'} data-variant={isMismatched ? 'destructive' : 'default'} onClick={acceptAndSave}>
                    {t('Accept and remember key')}
                </Button>
                <Button class='tw:w-full' variant={isMismatched ? 'warning' : 'secondary'} data-variant={isMismatched ? 'warning' : 'secondary'} onClick={accept}>
                    {t('Accept just this once')}
                </Button>
                <Button class='tw:w-full' variant={isMismatched ? 'secondary' : 'destructive'} data-variant={isMismatched ? 'secondary' : 'destructive'} onClick={cancel}>
                    {t('Disconnect')}
                </Button>
            </div>
        </ModalFooter>
    </>
}
