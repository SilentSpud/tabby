import { createSignal, For, Show } from 'solid-js'
import { Button, Input, InputGroup, InputGroupText, List, ListItem, NumberInput, ToggleGroup, cn, useTranslate } from 'tabby-core'
import { ForwardedPortConfig, PortForwardType } from '../api'

export interface SSHPortForwardingConfigProps {
    /** Current forwards (read only: the parent adds and removes them) */
    model: ForwardedPortConfig[]
    onForwardAdded?: (fw: ForwardedPortConfig) => void
    onForwardRemoved?: (fw: ForwardedPortConfig) => void
}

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

    // An `id.*` key: "Dynamic" alone is ambiguous; English text in locale/en-US.json
    const dynamicLabel = () => t('id.port-forwarding.dynamic')

    const addForward = () => {
        props.onForwardAdded?.(newForward())
        setNewForward(newForwardDefaults())
    }

    const remove = (fw: ForwardedPortConfig) => {
        props.onForwardRemoved?.(fw)
        setNewForward({ ...fw })
    }

    const isDynamic = () => newForward().type === PortForwardType.Dynamic
    // An empty field keeps the last port: a forward always has one
    const numberInput = (key: 'port'|'targetPort', last = false) => <NumberInput
        class={cn('tw:flex-1', last ? 'tw:[&_input]:rounded-s-none' : 'tw:[&_input]:rounded-none')}
        min={0}
        max={65535}
        value={newForward()[key]}
        onChange={v => v !== null && edit({ [key]: v })}
        aria-label={key === 'port' ? t('Port') : t('Target port')}
    />
    const hostPort = () => <>
        <Input value={newForward().host} onInput={e => edit({ host: e.currentTarget.value })} />
        <InputGroupText>:</InputGroupText>
        {numberInput('port')}
        <InputGroupText>&rarr;</InputGroupText>
    </>

    const TYPES = [
        { type: PortForwardType.Local, label: () => t('Local') },
        { type: PortForwardType.Remote, label: () => t('Remote') },
        { type: PortForwardType.Dynamic, label: dynamicLabel },
    ]

    return <div class='ssh-port-forwarding-config'>
        <Show when={props.model.length}>
            <List class='tw:mb-4'>
                <For each={props.model}>{fw =>
                    <ListItem class='port-forward'>
                        <div>
                            <div class='tw:flex tw:items-center'>
                                <strong>{TYPES.find(x => x.type === fw.type)?.label()}</strong>
                                <div class='tw:ms-4'>{fw.host}:{fw.port}</div>
                                <div class='tw:ms-2'>&rarr;</div>
                                <Show when={fw.type !== PortForwardType.Dynamic} fallback={<div class='tw:ms-2'>{t('SOCKS proxy')}</div>}>
                                    <div class='tw:ms-2'>{fw.targetAddress}:{fw.targetPort}</div>
                                </Show>
                            </div>
                            <div>{fw.description}</div>
                        </div>
                        <Button variant='ghost' size='icon-sm' class='hover-reveal tw:ms-auto' title={t('Remove')} aria-label={t('Remove')} onClick={() => remove(fw)}>
                            <i class='nf nf-fa-trash_can' />
                        </Button>
                    </ListItem>
                }</For>
            </List>
        </Show>

        <h5 class='tw:mb-2 tw:text-base tw:font-semibold'>{t('Add a port forward')}</h5>

        <Show when={isDynamic()} fallback={
            <InputGroup class='port-forward-fields tw:mb-2'>
                {hostPort()}
                <Input value={newForward().targetAddress} onInput={e => edit({ targetAddress: e.currentTarget.value })} />
                <InputGroupText>:</InputGroupText>
                {numberInput('targetPort', true)}
            </InputGroup>
        }>
            <InputGroup class='port-forward-fields tw:mb-2'>
                {hostPort()}
                <InputGroupText style={{ flex: '3 1 0' }}>{t('SOCKS proxy')}</InputGroupText>
            </InputGroup>
        </Show>

        <Input
            class='port-forward-description tw:mb-2'
            placeholder={t('Description')}
            value={newForward().description}
            onInput={e => edit({ description: e.currentTarget.value })}
        />

        <div class='tw:flex tw:items-center'>
            <ToggleGroup
                class='port-forward-type tw:me-auto'
                value={newForward().type}
                options={TYPES.map(x => ({ value: x.type, label: x.label() }))}
                onChange={type => edit({ type })}
            />

            <Button class='port-forward-add' onClick={addForward}>
                <i class='nf nf-fa-check' />
                <span>{t('Forward port')}</span>
            </Button>
        </div>
    </div>
}
