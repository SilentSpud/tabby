import { createSignal, For, Show } from 'solid-js'
import { useTranslate } from 'tabby-core'
import { ForwardedPortConfig, PortForwardType } from '../api'

export interface SSHPortForwardingConfigProps {
    /** Current forwards (read only: the parent adds and removes them) */
    model: ForwardedPortConfig[]
    onForwardAdded?: (fw: ForwardedPortConfig) => void
    onForwardRemoved?: (fw: ForwardedPortConfig) => void
}

const DYNAMIC_KEY = 'id.port-forwarding.dynamic'
const DYNAMIC_CONTEXT_KEY = '[Dynamic] port forwarding\u0004id.port-forwarding.dynamic'

function newForwardDefaults (): ForwardedPortConfig {
    return {
        type: PortForwardType.Local,
        host: '127.0.0.1',
        port: 8000,
        targetAddress: '127.0.0.1',
        targetPort: 80,
        description: '',
    }
}

/**
 * List of port forwards plus a form to add one. Used by the profile editor
 * and by the live "Ports" modal of an SSH tab.
 * @hidden
 */
export function SSHPortForwardingConfig (props: SSHPortForwardingConfigProps) {
    const t = useTranslate()
    const [newForward, setNewForward] = createSignal<ForwardedPortConfig>(newForwardDefaults())
    const edit = (patch: Partial<ForwardedPortConfig>) => setNewForward(fw => ({ ...fw, ...patch }))

    // The .po files carry this string with a msgctxt (`translateContext` in Pug)
    const dynamicLabel = () => {
        const withContext = t(DYNAMIC_CONTEXT_KEY)
        return withContext === DYNAMIC_CONTEXT_KEY ? t(DYNAMIC_KEY) : withContext
    }

    const addForward = () => {
        props.onForwardAdded?.(newForward())
        setNewForward(newForwardDefaults())
    }

    const remove = (fw: ForwardedPortConfig) => {
        props.onForwardRemoved?.(fw)
        setNewForward({ ...fw })
    }

    const isDynamic = () => newForward().type === PortForwardType.Dynamic
    const numberInput = (key: 'port'|'targetPort') => <input
        class='form-control'
        type='number'
        value={newForward()[key]}
        onInput={e => edit({ [key]: e.currentTarget.valueAsNumber })}
    />
    const hostPort = () => <>
        <input class='form-control' type='text' value={newForward().host} onInput={e => edit({ host: e.currentTarget.value })} />
        <div class='input-group-text'>:</div>
        {numberInput('port')}
        <div class='input-group-text'>&rarr;</div>
    </>

    const TYPES = [
        { type: PortForwardType.Local, id: 'newForwardTypeLocal', label: () => t('Local') },
        { type: PortForwardType.Remote, id: 'newForwardTypeRemote', label: () => t('Remote') },
        { type: PortForwardType.Dynamic, id: 'newForwardTypeDynamic', label: dynamicLabel },
    ]

    return <div class='ssh-port-forwarding-config'>
        <div class='list-group mb-3'>
            <For each={props.model}>{fw =>
                <div class='list-group-item d-flex align-items-center'>
                    <div>
                        <div class='d-flex align-items-center'>
                            <strong>{TYPES.find(x => x.type === fw.type)?.label()}</strong>
                            <div class='ms-3'>{fw.host}:{fw.port}</div>
                            <div class='ms-2'>&rarr;</div>
                            <Show when={fw.type !== PortForwardType.Dynamic} fallback={<div class='ms-2'>{t('SOCKS proxy')}</div>}>
                                <div class='ms-2'>{fw.targetAddress}:{fw.targetPort}</div>
                            </Show>
                        </div>
                        <div>{fw.description}</div>
                    </div>
                    <button class='btn btn-link hover-reveal ms-auto' title={t('Remove')} onClick={() => remove(fw)}>
                        <i class='fas fa-trash-alt' />
                    </button>
                </div>
            }</For>
        </div>

        <h5>{t('Add a port forward')}</h5>

        <Show when={isDynamic()} fallback={
            <div class='input-group mb-2'>
                {hostPort()}
                <input class='form-control' type='text' value={newForward().targetAddress} onInput={e => edit({ targetAddress: e.currentTarget.value })} />
                <div class='input-group-text'>:</div>
                {numberInput('targetPort')}
            </div>
        }>
            <div class='input-group mb-2'>
                {hostPort()}
                <div class='input-group-text' style={{ flex: '3 1 0' }}>{t('SOCKS proxy')}</div>
            </div>
        </Show>

        <div class='input-group mb-2'>
            <input
                class='form-control'
                type='text'
                placeholder={t('Description')}
                value={newForward().description}
                onInput={e => edit({ description: e.currentTarget.value })}
            />
        </div>

        <div class='d-flex'>
            <div class='btn-group me-auto'>
                <For each={TYPES}>{x => <>
                    <input
                        class='btn-check'
                        type='radio'
                        id={x.id}
                        name='newForwardType'
                        checked={newForward().type === x.type}
                        onChange={() => edit({ type: x.type })}
                    />
                    <label class='btn btn-secondary m-0' for={x.id}>{x.label()}</label>
                </>}</For>
            </div>

            <button class='btn btn-primary' onClick={addForward}>
                <i class='fas fa-check me-2' />
                <span>{t('Forward port')}</span>
            </button>
        </div>
    </div>
}

/** @deprecated Angular-era name */
export const SSHPortForwardingConfigComponent = SSHPortForwardingConfig
