// Roles: limits, rules (with a preview of who matches), manual grants (plan §3.9). Changes need a superuser.
import { For, Show, createSignal, untrack } from 'solid-js'
import { admin, errorText } from '../api'
import { tr } from '../i18n'
import { limitText, shortTime } from '../logic'
import type { Role, RoleInput } from '../types'
import { ErrorLine, Nf, Result, createQuery } from '../ui'
import { TextField, createActions, useMe } from './shared'

const NEW_ROLE: RoleInput = { id: null, name: '', description: '', max_connections: null, upgrade_text: '', upgrade_url: null, is_default: false }

export function Roles () {
    const me = useMe()
    const roles = createQuery(() => null, admin.roles)
    return <>
        <header class='adm-header'>
            <h3>{tr('admin.nav.roles')}</h3>
            <span class='text-muted'>{tr('admin.roles.help')}</span>
        </header>
        <Show when={!me.is_superuser}><p class='alert alert-warning'><Nf i='warning' /><span>{tr('admin.roles.read_only')}</span></p></Show>
        <Result query={roles}>{list =>
            <div class='adm-grid'>
                <For each={list}>{role => <RoleCard role={role} refresh={roles.refetch} />}</For>
                <RoleForm role={NEW_ROLE} refresh={roles.refetch} title={tr('admin.roles.new')} />
            </div>
        }</Result>
    </>
}

function RoleCard (props: { role: Role, refresh: () => void }) {
    const { error, setError, run } = createActions(() => props.refresh())
    const [kind, setKind] = createSignal('oidc_group')
    const [params, setParams] = createSignal('{"provider": "oidc", "group": ""}')
    const [matches, setMatches] = createSignal<string[] | null>(null)
    const [grantee, setGrantee] = createSignal('')
    const preview = async () => {
        try {
            setMatches(await admin.previewRule(kind(), params()))
        } catch (e) {
            setError(errorText(e))
        }
    }
    return <section class='adm-card'>
        <h5>
            {props.role.name}
            <Show when={props.role.is_default}><span class='badge'>{tr('admin.roles.default')}</span></Show>
            <small class='text-muted mono'> · {limitText(props.role.max_connections)}</small>
        </h5>
        <ErrorLine message={error()} />
        <details>
            <summary>{tr('admin.roles.edit')}</summary>
            <RoleForm role={props.role} refresh={props.refresh} />
            <Show when={!props.role.is_default}>
                <button class='btn btn-danger btn-sm mt-2' onClick={() => void run(() => admin.deleteRole(props.role.id))}>
                    <Nf i='trash' /><span>{tr('admin.roles.delete')}</span>
                </button>
            </Show>
        </details>
        <h6 class='mt-3'>{tr('admin.roles.rules')}</h6>
        <div class='list'>
            <For each={props.role.rules}>{rule =>
                <div class='list-row'>
                    <span class='mono grow'>{rule.kind} {JSON.stringify(rule.params)}</span>
                    <button class='btn btn-link btn-sm' title={tr('admin.roles.remove_rule')} onClick={() => void run(() => admin.removeRule(rule.id))}>
                        <Nf i='close' />
                    </button>
                </div>
            }</For>
        </div>
        <div class='row mt-2'>
            <select class='input' onChange={e => setKind(e.currentTarget.value)}>
                <For each={['oidc_group', 'github_sponsor', 'staff', 'logged_in']}>{x => <option value={x} selected={kind() === x}>{x}</option>}</For>
            </select>
            <input class='input mono grow' type='text' aria-label={tr('admin.roles.rule_params')} value={params()} onInput={e => setParams(e.currentTarget.value)} />
        </div>
        <div class='row mt-2'>
            <button class='btn btn-semi btn-sm' onClick={preview}>{tr('admin.roles.preview')}</button>
            <button class='btn btn-primary btn-sm' onClick={() => void run(() => admin.addRule(props.role.id, kind(), params()))}>{tr('admin.roles.add_rule')}</button>
        </div>
        <Show when={matches()}>
            <p class='text-muted mono'>{tr('admin.roles.matches', { names: matches()!.join(', ') || tr('admin.roles.nobody') })}</p>
        </Show>
        <h6 class='mt-3'>{tr('admin.roles.grants')}</h6>
        <div class='list'>
            <For each={props.role.grants}>{g =>
                <div class='list-row'>
                    <span class='grow'>{g.username}</span>
                    <span class='text-muted mono'>{g.granted_by ?? ''} {shortTime(g.granted_at)}</span>
                    <button class='btn btn-link btn-sm' title={tr('admin.roles.revoke')} onClick={() => void run(() => admin.revoke(props.role.id, g.user_id))}>
                        <Nf i='close' />
                    </button>
                </div>
            }</For>
        </div>
        <div class='row mt-2'>
            <input class='input grow' type='text' placeholder={tr('admin.col.username')} aria-label={tr('admin.roles.grantee')}
                value={grantee()} onInput={e => setGrantee(e.currentTarget.value)} />
            <button class='btn btn-semi btn-sm' onClick={() => void run(() => admin.grant(props.role.id, grantee()))}>{tr('admin.roles.grant')}</button>
        </div>
    </section>
}

function RoleForm (props: { role: RoleInput, refresh: () => void, title?: string }) {
    const role = untrack(() => props.role)
    const [name, setName] = createSignal(role.name)
    const [description, setDescription] = createSignal(role.description)
    const [limit, setLimit] = createSignal(role.max_connections?.toString() ?? '')
    const [text, setText] = createSignal(role.upgrade_text)
    const [url, setUrl] = createSignal(role.upgrade_url ?? '')
    const [isDefault, setIsDefault] = createSignal(role.is_default)
    const { error, run } = createActions(() => props.refresh())
    const save = () => run(async () => {
        if (!/^\d*$/.test(limit().trim())) {
            throw new Error(tr('admin.roles.limit_invalid'))
        }
        await admin.saveRole({
            id: role.id,
            name: name(),
            description: description(),
            max_connections: limit().trim() ? Number(limit()) : null,
            upgrade_text: text(),
            upgrade_url: url(),
            is_default: isDefault(),
        })
    })
    return <div class={['adm-form', { 'adm-card': !!props.title }]}>
        <Show when={props.title}><h5>{props.title}</h5></Show>
        <ErrorLine message={error()} />
        <TextField label={tr('admin.roles.name')} value={name()} onInput={setName} />
        <TextField label={tr('admin.roles.description')} value={description()} onInput={setDescription} />
        <TextField label={tr('admin.roles.max_connections')} value={limit()} onInput={setLimit} placeholder={tr('admin.roles.unlimited')} />
        <TextField label={tr('admin.roles.upgrade_text')} value={text()} onInput={setText} placeholder={tr('admin.roles.upgrade_text_placeholder')} />
        <TextField label={tr('admin.roles.upgrade_link')} value={url()} onInput={setUrl} placeholder='https://…' />
        <label class='switch'>
            <input type='checkbox' checked={isDefault()} onChange={e => setIsDefault(e.currentTarget.checked)} />
            <span>{tr('admin.roles.is_default')}</span>
        </label>
        <button class='btn btn-primary btn-sm mt-2' onClick={save}>{tr('admin.roles.save')}</button>
    </div>
}
