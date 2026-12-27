// Users: search, list, and one user's detail with flags, links, configs, roles and token actions.
import { For, Show, createSignal } from 'solid-js'
import { admin, errorText } from '../api'
import { tr } from '../i18n'
import { limitText, shortTime } from '../logic'
import type { AdminUserDetail, AdminUserPatch } from '../types'
import { ErrorLine, Field, Nf, Result, createQuery } from '../ui'
import { Pager, TypedConfirm, createActions, useMe, useNavigate, yesNo } from './shared'

export function Users () {
    const me = useMe()
    const [q, setQ] = createSignal('')
    const [page, setPage] = createSignal(1)
    const list = createQuery(() => ({ q: q(), page: page() }), s => admin.users(s.q, s.page))
    const local = createQuery(() => null, admin.localLogin)
    return <>
        <header class='adm-header'>
            <h3>{tr('admin.nav.users')}</h3>
            <Field class='adm-search' id='adm-q' label={tr('admin.users.search')} value={q()} input={{ type: 'search' }} onInput={value => {
                setQ(value)
                setPage(1)
            }} />
        </header>
        <Show when={me.is_superuser && local.data()}><NewUser /></Show>
        <Result query={list}>{found => <>
            <table class='adm-table'>
                <thead>
                    <tr>
                        <th>{tr('admin.col.id')}</th><th>{tr('admin.col.username')}</th><th>{tr('admin.col.email')}</th>
                        <th>{tr('admin.col.active')}</th><th>{tr('admin.col.staff')}</th><th>{tr('admin.col.configs')}</th>
                        <th>{tr('admin.col.joined')}</th><th>{tr('admin.col.last_login')}</th>
                    </tr>
                </thead>
                <tbody>
                    <For each={found.items}>{u =>
                        <tr>
                            <td class='mono'>{u.id}</td>
                            <td><a href={`/admin/users/${u.id}`}>{u.username}</a></td>
                            <td>{u.email}</td>
                            <td>{yesNo(u.is_active)}</td>
                            <td>{u.is_superuser ? tr('admin.users.super') : yesNo(u.is_staff)}</td>
                            <td class='mono'>{u.config_count}</td>
                            <td class='mono'>{shortTime(u.date_joined)}</td>
                            <td class='mono'>{u.last_login ? shortTime(u.last_login) : ''}</td>
                        </tr>
                    }</For>
                </tbody>
            </table>
            <Pager page={page()} pages={found.pages} total={found.total} onPage={setPage} />
        </>}</Result>
    </>
}

/** Local login accounts only come from here and `tabby user create`: there is no sign-up. */
function NewUser () {
    const navigate = useNavigate()
    const [username, setUsername] = createSignal('')
    const [email, setEmail] = createSignal('')
    const [error, setError] = createSignal<string | null>(null)
    const create = async (e: Event) => {
        e.preventDefault()
        try {
            const user = await admin.createUser(username(), email())
            navigate(`/admin/users/${user.id}`)
        } catch (err) {
            setError(errorText(err))
        }
    }
    return <form class='adm-card adm-inline-form' onSubmit={create}>
        <h5>{tr('admin.users.new_user')}</h5>
        <ErrorLine message={error()} />
        <Field id='adm-new-username' label={tr('admin.col.username')} value={username()} onInput={setUsername} input={{ required: true, autocomplete: 'off' }} />
        <Field id='adm-new-email' label={tr('admin.col.email')} value={email()} onInput={setEmail} input={{ type: 'email', autocomplete: 'off' }} />
        <button class='btn btn-primary btn-sm' type='submit'>{tr('admin.users.create')}</button>
    </form>
}

export function User (props: { id: number }) {
    const detail = createQuery(() => props.id, admin.user)
    // Here, as each answer builds the detail anew
    const [passwordSaved, setPasswordSaved] = createSignal(false)
    return <Result query={detail}>{d =>
        <Detail detail={d} refresh={detail.refetch} passwordSaved={passwordSaved()} onPasswordSaved={() => setPasswordSaved(true)} />
    }</Result>
}

type Flag = 'is_active' | 'is_staff' | 'is_superuser' | 'force_pro'

function Detail (props: { detail: AdminUserDetail, refresh: () => void, passwordSaved: boolean, onPasswordSaved: () => void }) {
    const me = useMe()
    const navigate = useNavigate()
    const id = () => props.detail.user.id
    const username = () => props.detail.user.username
    const { error, setError, run } = createActions(() => props.refresh())
    const [newToken, setNewToken] = createSignal<string | null>(null)
    const [deleteOpen, setDeleteOpen] = createSignal(false)
    const [resetOpen, setResetOpen] = createSignal(false)
    const patch = (change: AdminUserPatch) => run(() => admin.updateUser(id(), change))
    const flags: [Flag, string, boolean][] = [
        ['is_active', tr('admin.users.flag_active'), false],
        ['is_staff', tr('admin.users.flag_staff'), true],
        ['is_superuser', tr('admin.users.flag_superuser'), true],
        ['force_pro', tr('admin.users.flag_force_pro'), false],
    ]
    const regenerate = async () => {
        try {
            setNewToken(await admin.regenerateToken(id()))
        } catch (e) {
            setError(errorText(e))
        }
    }
    const remove = async () => {
        try {
            await admin.deleteUser(id(), username())
            navigate('/admin/users')
        } catch (e) {
            setError(errorText(e))
        }
    }
    return <>
        <header class='adm-header'>
            <a class='btn btn-link' href='/admin/users' title={tr('admin.users.all')}><Nf i='back' /></a>
            <h3>{username()}</h3>
            <span class='text-muted mono'>#{id()} · {props.detail.user.email}</span>
        </header>
        <ErrorLine message={error()} />
        <div class='adm-grid'>
            <section class='adm-card'>
                <h5>{tr('admin.users.flags')}</h5>
                <For each={flags}>{([flag, label, needsSuperuser]) => {
                    const disabled = needsSuperuser && !me.is_superuser
                    return <label class='switch' title={disabled ? tr('admin.users.needs_superuser') : undefined}>
                        <input type='checkbox' checked={props.detail.user[flag]} disabled={disabled} onChange={async e => {
                            const input = e.currentTarget
                            await patch({ [flag]: input.checked })
                            // Refused: the box goes back to what the server has
                            if (error()) {
                                input.checked = props.detail.user[flag]
                            }
                        }} />
                        <span>{label}</span>
                    </label>
                }}</For>
            </section>
            <section class='adm-card'>
                <h5>{tr('admin.users.connection_limit')}</h5>
                <p class='mono'>{limitText(props.detail.connection_limit)}</p>
                <table class='adm-table'>
                    <tbody>
                        <For each={props.detail.roles}>{r =>
                            <tr><td>{r.name}</td><td class='mono'>{limitText(r.max_connections)}</td><td class='text-muted'>{r.source}</td></tr>
                        }</For>
                    </tbody>
                </table>
            </section>
            <section class='adm-card'>
                <h5>{tr('admin.users.sync_token')}</h5>
                <p class='text-muted'>{tr('admin.users.regenerate_help')}</p>
                <button class='btn btn-warning btn-sm' onClick={regenerate}><Nf i='rotate' /><span>{tr('admin.users.regenerate')}</span></button>
                <Show when={newToken()}><p class='mono adm-token'>{newToken()}</p></Show>
                <h5 class='mt-4'>{tr('admin.users.custom_gateway')}</h5>
                <p class='mono'>
                    {props.detail.custom_connection_gateway ?? '–'}
                    {props.detail.has_gateway_token ? tr('admin.users.with_token') : ''}
                </p>
                <Show when={props.detail.custom_connection_gateway !== null}>
                    <button class='btn btn-semi btn-sm' onClick={() => void patch({ custom_connection_gateway: null })}>{tr('admin.users.clear_gateway')}</button>
                </Show>
            </section>
            <section class='adm-card'>
                <h5>{tr('settings.logins')}</h5>
                <table class='adm-table'>
                    <thead><tr><th>{tr('admin.col.provider')}</th><th>{tr('admin.col.uid')}</th><th>{tr('admin.col.groups_read')}</th><th /></tr></thead>
                    <tbody>
                        <For each={props.detail.social}>{s =>
                            <tr>
                                <td>{s.provider}</td>
                                <td class='mono'>{s.uid}</td>
                                <td class='mono'>{s.groups_refreshed_at ? shortTime(s.groups_refreshed_at) : '–'}</td>
                                <td>
                                    <button class='btn btn-link btn-sm' title={tr('common.disconnect')} onClick={() => void run(() => admin.deleteSocial(id(), s.id))}>
                                        <Nf i='close' />
                                    </button>
                                </td>
                            </tr>
                        }</For>
                    </tbody>
                </table>
            </section>
            <section class='adm-card adm-wide'>
                <h5>{tr('admin.users.configs')}</h5>
                <table class='adm-table'>
                    <thead>
                        <tr>
                            <th>{tr('admin.col.id')}</th><th>{tr('admin.col.name')}</th><th>{tr('admin.col.size')}</th>
                            <th>{tr('admin.col.version')}</th><th>{tr('admin.col.modified')}</th><th />
                        </tr>
                    </thead>
                    <tbody>
                        <For each={props.detail.configs}>{c =>
                            <tr>
                                <td class='mono'>{c.id}</td>
                                <td>{c.name}</td>
                                <td class='mono'>{c.size} B</td>
                                <td class='mono'>{c.last_used_with_version ?? ''}</td>
                                <td class='mono'>{shortTime(c.modified_at)}</td>
                                <td>
                                    <button class='btn btn-link btn-sm' title={tr('admin.users.delete_config')} onClick={() => void run(() => admin.deleteConfig(c.id))}>
                                        <Nf i='trash' />
                                    </button>
                                </td>
                            </tr>
                        }</For>
                    </tbody>
                </table>
            </section>
            <section class='adm-card'>
                <h5>{tr('mfa.title')}</h5>
                <p>{props.detail.mfa_totp
                    ? tr(props.detail.mfa_email ? 'mfa.admin_both' : 'mfa.admin_totp')
                    : tr(props.detail.mfa_email ? 'mfa.admin_email' : 'mfa.off')}</p>
                <Show when={props.detail.mfa_totp || props.detail.mfa_email}>
                    <p class='text-muted'>{tr('mfa.admin_reset_help')}</p>
                    <button class='btn btn-warning btn-sm' onClick={() => setResetOpen(true)}><Nf i='rotate' /><span>{tr('mfa.admin_reset')}</span></button>
                </Show>
            </section>
            <Show when={props.detail.local_login}>
                <PasswordCard id={id()} hasPassword={props.detail.has_password} saved={props.passwordSaved} onSaved={() => {
                    props.onPasswordSaved()
                    props.refresh()
                }} />
            </Show>
            <section class='adm-card adm-danger'>
                <h5>{tr('admin.users.delete')}</h5>
                <p class='text-muted'>{tr('admin.users.delete_help')}</p>
                <button class='btn btn-danger btn-sm' onClick={() => setDeleteOpen(true)}><Nf i='trash' /><span>{tr('admin.users.delete')}</span></button>
            </section>
        </div>
        <TypedConfirm open={resetOpen()} onClose={() => setResetOpen(false)} word={username()} action={tr('mfa.admin_reset')}
            message={tr('mfa.admin_reset_confirm', { name: username() })} onConfirm={() => void run(() => admin.resetMfa(id()))} />
        <TypedConfirm open={deleteOpen()} onClose={() => setDeleteOpen(false)} word={username()} action={tr('admin.users.delete')}
            message={tr('admin.users.delete_confirm', { name: username() })} onConfirm={() => void remove()} />
    </>
}

function PasswordCard (props: { id: number, hasPassword: boolean, saved: boolean, onSaved: () => void }) {
    const me = useMe()
    const [password, setPassword] = createSignal('')
    const { error, run } = createActions(() => props.onSaved())
    return <section class='adm-card'>
        <h5>{tr('admin.users.password')}</h5>
        <p>{props.hasPassword ? tr('admin.users.password_set') : tr('admin.users.password_none')}</p>
        <p class='text-muted'>{tr('admin.users.password_help')}</p>
        <ErrorLine message={error()} />
        <Show when={props.saved}><p class='text-success'>{tr('admin.users.password_saved')}</p></Show>
        <form title={me.is_superuser ? undefined : tr('admin.users.needs_superuser')} onSubmit={e => {
            e.preventDefault()
            void run(() => admin.setPassword(props.id, password()))
        }}>
            <Field id='adm-password' label={tr('admin.users.new_password')} value={password()} onInput={setPassword}
                input={{ type: 'password', required: true, minlength: 12, autocomplete: 'new-password', disabled: !me.is_superuser }} />
            <button class='btn btn-warning btn-sm' type='submit' disabled={!me.is_superuser}>{tr('admin.users.set_password')}</button>
            <Show when={props.hasPassword}>
                <button class='btn btn-semi btn-sm' type='button' disabled={!me.is_superuser} onClick={() => void run(() => admin.clearPassword(props.id))}>
                    {tr('admin.users.clear_password')}
                </button>
            </Show>
        </form>
    </section>
}
