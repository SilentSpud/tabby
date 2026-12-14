import { ModalBody, useActiveModal } from 'tabby-core'
import type { KeyboardInteractivePrompt } from '../session/ssh'
import type { SSHProfile } from '../api'
import { KeyboardInteractiveAuthPanel } from './keyboardInteractiveAuthPanel.component'

export interface KeyboardInteractiveAuthModalProps {
    profile: SSHProfile
    prompt: KeyboardInteractivePrompt
}

/**
 * The keyboard-interactive panel for a connection with no tab to show it in.
 * Closes once answered; dismissing it rejects the prompt.
 * @hidden
 */
export function KeyboardInteractiveAuthModal (props: KeyboardInteractiveAuthModalProps) {
    const modal = useActiveModal<void>()
    return <ModalBody>
        <KeyboardInteractiveAuthPanel profile={props.profile} prompt={props.prompt} onDone={() => modal.close()} />
    </ModalBody>
}
