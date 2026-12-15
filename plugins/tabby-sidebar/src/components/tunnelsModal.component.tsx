import './tunnelsModal.component.css'
import { createSignal, For, Show, createStore, snapshot } from 'solid-js'
import { Button, ConfigService, Input, ModalBody, ModalCloseButton, ModalFooter, ModalHeader, ModalTitle, NativeSelect, NotificationsService, NumberInput, Separator, PartialProfile, Profile, ProfilesService, useActiveModal, useService, useTranslate } from 'tabby-core'
import { ForwardedPortConfig, PortForwardType } from '../host'
import { formatTunnel } from '../tunnels'
import { SidebarPlusI18nService } from '../i18n'

/**
 * The tunnel form's working copy. Ports are nullable here where
 * `ForwardedPortConfig` types them as `number`: a numeric input bound to 0
 * renders a literal "0" the user has to clear before typing, so the draft
 * starts empty and only becomes a ForwardedPortConfig once validated.
 */
interface TunnelDraft {
    type: PortForwardType
    host: string
    port: number|null
    targetAddress: string
    targetPort: number|null
    description: string
}

function emptyTunnel (): TunnelDraft {
    return {
        type: PortForwardType.Local,
        host: '127.0.0.1',
        port: null,
        targetAddress: 'localhost',
        targetPort: null,
        description: '',
    }
}

export interface TunnelsModalProps {
    profile: PartialProfile<Profile>
    /**
     * Whether a given forward is one Tabby currently has mounted — decides if
     * its deletion is withheld. A callback rather than a snapshot: a session
     * can open or close while this modal is open.
     */
    isLive?: (forward: ForwardedPortConfig) => boolean
    /** Whether `profile` has a live session right now — decides whether the "takes effect at next launch" notice is worth showing. */
    hasLiveSession?: () => boolean
}

/**
 * The plugin's own tunnel editor. Everything written goes to the profile's
 * configuration (`options.forwardedPorts`, saved through ProfilesService),
 * which Tabby reads only when a session starts; nothing here touches a running
 * session. The modal only dismisses (Close, Escape): it has no result.
 */
export function TunnelsModal (props: TunnelsModalProps) {
    const modal = useActiveModal<void>()
    const profilesService = useService(ProfilesService)
    const config = useService(ConfigService)
    const notifications = useService(NotificationsService)
    const i18n = useService(SidebarPlusI18nService)
    const t = useTranslate()

    const [draft, setDraft] = createStore<TunnelDraft>(emptyTunnel())
    const [error, setError] = createSignal<string|null>(null)
    /** Index of the tunnel the form is editing, or null when it is adding a new one. */
    const [editing, setEditing] = createSignal<number|null>(null)
    // The profile is a plain object edited in place: bumped after each write
    const [revision, setRevision] = createSignal(0, { ownedWrite: true })

    const isLive = (fw: ForwardedPortConfig) => props.isLive?.(fw) ?? false
    const profileTunnels = (): ForwardedPortConfig[] => {
        revision()
        return (props.profile.options as { forwardedPorts?: ForwardedPortConfig[] }|undefined)?.forwardedPorts ?? []
    }
    const tunnelTypes = [PortForwardType.Local, PortForwardType.Remote, PortForwardType.Dynamic]
    const isDynamicDraft = () => draft.type === PortForwardType.Dynamic

    const tunnelHint = () => {
        if (draft.type === PortForwardType.Remote) {
            return i18n.t('Listens on the remote server. The destination is resolved from your PC.')
        }
        if (draft.type === PortForwardType.Dynamic) {
            return i18n.t('Opens a SOCKS proxy on your PC, with no fixed destination.')
        }
        return i18n.t('Listens on your PC. The destination is resolved from the server, so "localhost" there means the server.')
    }

    const resetDraft = () => setDraft(d => { Object.assign(d, emptyTunnel()) })

    /** Loads an existing tunnel back into the form (double-click on its row). */
    const startEditTunnel = (index: number) => {
        const forward = profileTunnels()[index]
        if (!forward) {
            return
        }
        setDraft(d => {
            d.type = forward.type
            d.host = forward.host
            d.port = forward.port || null
            d.targetAddress = forward.targetAddress || 'localhost'
            d.targetPort = forward.targetPort || null
            d.description = forward.description ?? ''
        })
        setEditing(index)
        setError(null)
    }

    const cancelEditTunnel = () => {
        resetDraft()
        setEditing(null)
        setError(null)
    }

    const save = async () => {
        await profilesService.writeProfile(props.profile)
        await config.save()
        setRevision(r => r + 1)
    }

    const addProfileTunnel = async () => {
        const d = snapshot(draft)
        const dynamic = d.type === PortForwardType.Dynamic
        if (!d.port) {
            setError(i18n.t('Enter a listening port.'))
            return
        }
        if (!dynamic && (!d.targetAddress || !d.targetPort)) {
            setError(i18n.t('Enter the destination host and port.'))
            return
        }
        setError(null)
        const forward: ForwardedPortConfig = {
            type: d.type,
            host: d.host,
            port: d.port,
            targetAddress: dynamic ? '' : d.targetAddress,
            targetPort: dynamic ? 0 : d.targetPort!,
            description: d.description,
        }
        const options = (props.profile.options ??= {}) as { forwardedPorts?: ForwardedPortConfig[] }
        const forwards = [...options.forwardedPorts ?? []]
        const index = editing()
        if (index !== null && forwards[index]) {
            forwards[index] = forward
        } else {
            forwards.push(forward)
        }
        options.forwardedPorts = forwards
        const wasEditing = index !== null
        await save()
        resetDraft()
        setEditing(null)
        if (props.hasLiveSession?.()) {
            notifications.info(
                wasEditing ? i18n.t('Tunnel updated') : i18n.t('Tunnel saved'),
                wasEditing
                    ? i18n.t('The current session keeps the old one until it is relaunched.')
                    : i18n.t('It will be mounted at the next launch of this session.'),
            )
        }
    }

    const removeProfileTunnel = async (index: number) => {
        const target = profileTunnels()[index]
        if (target && isLive(target)) {
            setError(i18n.t('This tunnel is mounted on the current session. Close the session to be able to delete it.'))
            return
        }
        const options = (props.profile.options ??= {}) as { forwardedPorts?: ForwardedPortConfig[] }
        const forwards = [...options.forwardedPorts ?? []]
        forwards.splice(index, 1)
        options.forwardedPorts = forwards
        const e = editing()
        if (e !== null) {
            if (e === index) {
                cancelEditTunnel()
            } else if (e > index) {
                setEditing(e - 1)
            }
        }
        await save()
    }

    const close = () => modal.dismiss()
    const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Enter') {
            void addProfileTunnel()
        }
    }

    return <>
        <ModalHeader>
            <ModalTitle class='no-wrap'>{t('Tunnels: {name}', { name: props.profile.name })}</ModalTitle>
            <ModalCloseButton onClick={close} />
        </ModalHeader>
        <ModalBody class='tunnels-modal'>
            <Show when={!profileTunnels().length}>
                <div class='tw:text-muted-foreground tw:text-sm tw:mt-1'>{t('No tunnels configured on this profile.')}</div>
            </Show>
            <For each={profileTunnels()}>{(fw, i) =>
                <div
                    class={['tunnel-row', { editing: editing() === i() }]}
                    title={t('Double-click to edit this tunnel')}
                    onDblClick={() => startEditTunnel(i())}
                >
                    <span class='tw:me-auto no-wrap'>{formatTunnel(fw)}</span>
                    <Show when={!isLive(fw)} fallback={
                        // aria-disabled rather than disabled, so the title explaining why still shows
                        <Button variant='ghost' size='icon-sm' class='action disabled' aria-disabled='true' title={t('This tunnel is currently mounted on the open session. Deleting it here would remove its configuration without cutting the tunnel, which would keep running until the session closes. Close the session to be able to delete it.')}>
                            <div class='nf nf-fw nf-fa-lock' />
                        </Button>
                    }>
                        <Button variant='ghost' size='icon-sm' class='action' title={t('Delete this tunnel')} aria-label={t('Delete this tunnel')} onClick={() => removeProfileTunnel(i())}>
                            <div class='nf nf-fw nf-fa-trash' />
                        </Button>
                    </Show>
                </div>
            }</For>
            <Separator class='tunnel-separator' />
            <div class='tw:flex tw:gap-1 tw:mb-1'>
                <NativeSelect class='tw:h-7 tw:px-2 tunnel-type'
                    onChange={e => setDraft(d => { d.type = tunnelTypes[e.currentTarget.selectedIndex] })}>
                    <For each={tunnelTypes}>{type => <option value={type} selected={draft.type === type}>{type}</option>}</For>
                </NativeSelect>
                {/* NumberInput takes no key handler of its own */}
                <div class='tunnel-port' onKeyDown={onKey}>
                    <NumberInput
                        value={draft.port}
                        placeholder={t('Listening port')}
                        aria-label={t('Listening port')}
                        onChange={v => setDraft(d => { d.port = v })} />
                </div>
            </div>
            <Show when={!isDynamicDraft()}>
                <div class='tw:flex tw:gap-1 tw:mb-1'>
                    <Input class='tw:h-7 tw:px-2'
                        value={draft.targetAddress}
                        placeholder={t('Target host')}
                        onInput={e => setDraft(d => { d.targetAddress = e.currentTarget.value })} />
                    <div class='tunnel-port' onKeyDown={onKey}>
                        <NumberInput
                            value={draft.targetPort}
                            placeholder={t('Target port')}
                            aria-label={t('Target port')}
                            onChange={v => setDraft(d => { d.targetPort = v })} />
                    </div>
                </div>
            </Show>
            <Input class='tw:h-7 tw:px-2 tw:mb-1'
                value={draft.description}
                placeholder={t('Description (optional)')}
                onInput={e => setDraft(d => { d.description = e.currentTarget.value })} />
            <div class='tunnel-hint tw:mb-1'>{tunnelHint()}</div>
            <Show when={error()}>
                <div class='tw:text-destructive tw:text-sm tw:mb-1'>{error()}</div>
            </Show>
            <div class='tw:flex tw:gap-2'>
                <Button size='sm' onClick={() => addProfileTunnel()}>
                    {editing() === null ? t('Add the tunnel') : t('Save')}
                </Button>
                <Show when={editing() !== null}>
                    <Button variant='secondary' size='sm' onClick={cancelEditTunnel}>{t('Cancel')}</Button>
                </Show>
            </div>
            <div class='tw:text-muted-foreground tw:text-sm tw:mt-2'>{t('Takes effect at the next session launch.')}</div>
        </ModalBody>
        <ModalFooter>
            <Button onClick={close}>{t('Close')}</Button>
        </ModalFooter>
    </>
}
