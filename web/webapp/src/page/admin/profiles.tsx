// Connection profiles shared through roles (`core::shared_profiles`). Changes need a superuser.
import { For, Show, createSignal, untrack } from 'solid-js'
import { admin } from '../api'
import { tr } from '../i18n'
import { joinProfileOptions, profileFields, splitProfileOptions } from '../logic'
import type { ProfileField } from '../logic'
import type { Role, SharedProfile, SharedProfileInput } from '../types'
import { ErrorLine, Nf, Result, createQuery } from '../ui'
import { TextField, createActions, useMe } from './shared'

const KINDS = [['ssh', 'SSH'], ['telnet', 'Telnet'], ['websocket', 'WebSocket']]
const NEW_PROFILE: SharedProfileInput = { id: null, name: '', kind: 'ssh', options: {}, roles: [] }

export function Profiles () {
    const me = useMe()
    const query = createQuery(() => null, async () => {
        const [profiles, roles] = await Promise.all([admin.profiles(), admin.roles()])
        return { profiles, roles }
    })
    return <>
        <header class='adm-header'>
            <h3>{tr('admin.nav.profiles')}</h3>
            <span class='text-muted'>{tr('admin.profiles.help')}</span>
        </header>
        <Show when={!me.is_superuser}><p class='alert alert-warning'><Nf i='warning' /><span>{tr('admin.profiles.read_only')}</span></p></Show>
        <Result query={query}>{({ profiles, roles }) =>
            <div class='adm-grid'>
                <For each={profiles}>{profile => <ProfileCard profile={profile} roles={roles} refresh={query.refetch} />}</For>
                <Show when={me.is_superuser}>
                    <section class='adm-card'>
                        <h5>{tr('admin.profiles.new')}</h5>
                        <ProfileEditor profile={NEW_PROFILE} roles={roles} refresh={query.refetch} />
                    </section>
                </Show>
            </div>
        }</Result>
    </>
}

function ProfileCard (props: { profile: SharedProfile, roles: Role[], refresh: () => void }) {
    const me = useMe()
    const { error, run } = createActions(() => props.refresh())
    const seenBy = () => props.roles.filter(r => props.profile.roles.includes(r.id)).map(r => r.name).join(', ')
    return <section class='adm-card'>
        <h5>{props.profile.name}<small class='text-muted mono'> · {props.profile.kind} · {props.profile.app_id}</small></h5>
        <div class='list'>
            <For each={Object.entries(props.profile.options)}>{([key, value]) =>
                <div class='list-row'>
                    <span class='text-muted'>{key}</span>
                    <span class='mono grow'>{typeof value === 'string' ? value : JSON.stringify(value)}</span>
                </div>
            }</For>
        </div>
        <p class='text-muted mt-2'>{tr('admin.profiles.roles')}: {seenBy() || tr('admin.profiles.no_role')}</p>
        <ErrorLine message={error()} />
        <Show when={me.is_superuser}>
            <details>
                <summary>{tr('admin.profiles.edit')}</summary>
                <ProfileEditor profile={props.profile} roles={props.roles} refresh={props.refresh} />
                <button class='btn btn-danger btn-sm mt-2' onClick={() => void run(() => admin.deleteProfile(props.profile.id))}>
                    <Nf i='trash' /><span>{tr('admin.profiles.delete')}</span>
                </button>
            </details>
        </Show>
    </section>
}

function ProfileEditor (props: { profile: SharedProfileInput, roles: Role[], refresh: () => void }) {
    const profile = untrack(() => props.profile)
    const [name, setName] = createSignal(profile.name)
    const [kind, setKind] = createSignal(profile.kind)
    const [form, setForm] = createSignal(splitProfileOptions(profile.kind, profile.options))
    const [chosen, setChosen] = createSignal(profile.roles)
    const { error, run } = createActions(() => props.refresh())
    const save = () => run(async () => admin.saveProfile({
        id: profile.id,
        name: name(),
        kind: kind(),
        options: joinProfileOptions(kind(), form()),
        roles: chosen(),
    }))
    const labels: Record<ProfileField, string> = {
        host: tr('admin.profiles.host'),
        port: tr('admin.profiles.port'),
        user: tr('admin.profiles.user'),
        url: tr('admin.profiles.url'),
    }
    const placeholder = (field: ProfileField) => ({
        host: 'host.example.com',
        port: kind() === 'ssh' ? '22' : '23',
        user: tr('admin.profiles.user_placeholder'),
        url: 'wss://…',
    })[field]
    return <div class='adm-form'>
        <ErrorLine message={error()} />
        <TextField label={tr('admin.profiles.name')} value={name()} onInput={setName} />
        <label class='adm-field'>
            <span>{tr('admin.profiles.type')}</span>
            <select class='input' onChange={e => setKind(e.currentTarget.value)}>
                <For each={KINDS}>{([value, label]) => <option value={value} selected={kind() === value}>{label}</option>}</For>
            </select>
        </label>
        <For each={profileFields(kind())}>{field =>
            <TextField label={labels[field]} value={form()[field]} placeholder={placeholder(field)} onInput={value => setForm(f => ({ ...f, [field]: value }))} />
        }</For>
        <label class='adm-field'>
            <span>{tr('admin.profiles.more')}</span>
            <textarea class='input mono' rows={3} spellcheck={false} value={form().more} onInput={e => {
                const more = e.currentTarget.value
                setForm(f => ({ ...f, more }))
            }} />
            <small class='text-muted'>{tr('admin.profiles.more_help')}</small>
        </label>
        <div class='adm-field'>
            <span>{tr('admin.profiles.roles')}</span>
            <For each={props.roles}>{role =>
                <label class='switch'>
                    <input type='checkbox' checked={chosen().includes(role.id)} onChange={e => {
                        const on = e.currentTarget.checked
                        setChosen(ids => [...ids.filter(id => id !== role.id), ...on ? [role.id] : []])
                    }} />
                    <span>{role.is_default ? tr('admin.profiles.everyone', { name: role.name }) : role.name}</span>
                </label>
            }</For>
        </div>
        <button class='btn btn-primary btn-sm mt-2' onClick={save}>{tr('admin.profiles.save')}</button>
    </div>
}
