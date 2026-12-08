import { createSignal, Show } from 'solid-js'
import { NotificationsService, TranslateService, useService, useTranslate, _ } from 'tabby-core'
import { ForwardedPort } from '../session/forwards'
import type { SSHSession } from '../session/ssh'
import { ForwardedPortConfig } from '../api'
import { SSHPortForwardingConfig } from './sshPortForwardingConfig.component'

export interface SSHPortForwardingModalProps {
    session: SSHSession
}

/**
 * The "Ports" modal of an SSH tab: adds and removes forwards on the live
 * connection.
 * @hidden
 */
export function SSHPortForwardingModal (props: SSHPortForwardingModalProps) {
    const t = useTranslate()
    const notifications = useService(NotificationsService)
    const translate = useService(TranslateService)
    // `session.forwardedPorts` is a plain array that the session mutates
    const [ports, setPorts] = createSignal<ForwardedPort[]>([...props.session.forwardedPorts])
    const refresh = () => setPorts([...props.session.forwardedPorts])

    const onForwardAdded = async (fw: ForwardedPortConfig) => {
        const newForward = new ForwardedPort()
        Object.assign(newForward, fw)
        try {
            await props.session.addPortForward(newForward)
            notifications.info(translate.instant(_('Forwarded {fw}'), { fw: newForward.toString() }))
        } catch (e) {
            notifications.error(translate.instant(_('Failed to forward port {fw}'), { fw: newForward.toString() }), e.toString())
        }
        refresh()
    }

    const onForwardRemoved = async (fwConfig: ForwardedPortConfig) => {
        const fw = fwConfig as ForwardedPort
        try {
            await props.session.removePortForward(fw)
            notifications.notice(translate.instant(_('Stopped forwarding {fw}'), { fw: fw.toString() }))
        } catch (e) {
            notifications.error(translate.instant(_('Failed to stop forwarding {fw}'), { fw: fw.toString() }), e.toString())
        }
        refresh()
    }

    return <>
        <Show when={ports().length}>
            <div class='modal-header'>
                <h5 class='m-0'>{t('Forwarded ports')}</h5>
            </div>
        </Show>
        <div class='modal-body pt-0'>
            <SSHPortForwardingConfig
                model={ports()}
                onForwardAdded={onForwardAdded}
                onForwardRemoved={onForwardRemoved}
            />
        </div>
    </>
}

/** @deprecated Angular-era name */
export const SSHPortForwardingModalComponent = SSHPortForwardingModal
