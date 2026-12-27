// Open connections, fed by the bridge's `onSockets`.
import { For } from 'solid-js'
import { tr } from '../i18n'
import { bridge, useMain } from '../state'
import { Nf } from '../ui'

export function ConnectionList () {
    const main = useMain()
    return <div class='list'>
        <For each={main.sockets()} keyed={s => s.id}>{socket =>
            <div class='list-row'>
                <Nf i='circle' class='text-success' />
                <div class='grow mono'>
                    <div>{socket().host}:{socket().port}</div>
                    <div class='text-muted'>{tr('connections.via', { url: socket().url ?? tr('connections.custom_gateway') })}</div>
                </div>
                <button class='btn btn-link' title={tr('connections.close')} onClick={() => bridge()?.closeSocket(socket().id)}>
                    <Nf i='close' />
                </button>
            </div>
        }</For>
    </div>
}
