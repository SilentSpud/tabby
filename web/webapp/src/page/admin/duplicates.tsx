// Duplicate accounts and the merge action (plan §3.4 step 5).
import { For, Show, createSignal } from 'solid-js'
import { admin } from '../api'
import { tr } from '../i18n'
import { shortTime } from '../logic'
import type { AdminUser, MergeResult } from '../types'
import { ErrorLine, Nf, Result, createQuery } from '../ui'
import { TypedConfirm, createActions } from './shared'

export function Duplicates () {
    const pairs = createQuery(() => null, admin.duplicates)
    const { error, run } = createActions(pairs.refetch)
    const [merged, setMerged] = createSignal<MergeResult & { name: string } | null>(null)
    const [pending, setPending] = createSignal<{ loser: AdminUser, survivor: AdminUser } | null>(null)
    const [confirming, setConfirming] = createSignal(false)
    const pick = (loser: AdminUser, survivor: AdminUser) => {
        setPending({ loser, survivor })
        setConfirming(true)
    }
    const merge = () => run(async () => {
        const { loser, survivor } = pending()!
        setMerged({ ...await admin.merge(loser.id, survivor.id), name: loser.username })
    })
    const confirmText = () => {
        const p = pending()
        return p ? tr('admin.duplicates.confirm', { loser: p.loser.username, survivor: p.survivor.username }) : ''
    }
    return <>
        <header class='adm-header'>
            <h3>{tr('admin.nav.duplicates')}</h3>
            <span class='text-muted'>{tr('admin.duplicates.help')}</span>
        </header>
        <ErrorLine message={error()} />
        <Show when={merged()}>{r =>
            <div class='alert alert-success'>
                <Nf i='check' />
                <div>
                    <div>{tr('admin.duplicates.merged', { name: r().name, id: r().survivor_id, configs: r().moved_configs, logins: r().moved_social })}</div>
                    <div>{tr('admin.duplicates.tell', { name: r().name })}</div>
                </div>
            </div>
        }</Show>
        <Result query={pairs}>{list =>
            <Show when={list.length} fallback={<p class='text-muted'>{tr('admin.duplicates.none')}</p>}>
                <table class='adm-table'>
                    <thead>
                        <tr>
                            <th>{tr('admin.duplicates.account_a')}</th><th>{tr('admin.duplicates.account_b')}</th>
                            <th>{tr('admin.duplicates.why')}</th><th>{tr('admin.duplicates.merge_col')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        <For each={list}>{({ a, b, reason }) =>
                            <tr>
                                <td><UserCell user={a} /></td>
                                <td><UserCell user={b} /></td>
                                <td class='text-muted'>{reason}</td>
                                <td class='adm-actions'>
                                    <button class='btn btn-semi btn-sm' onClick={() => pick(b, a)}>{tr('admin.duplicates.keep', { name: a.username })}</button>
                                    <button class='btn btn-semi btn-sm' onClick={() => pick(a, b)}>{tr('admin.duplicates.keep', { name: b.username })}</button>
                                </td>
                            </tr>
                        }</For>
                    </tbody>
                </table>
            </Show>
        }</Result>
        <TypedConfirm open={confirming()} onClose={() => setConfirming(false)} word={pending()?.loser.username ?? ''} message={confirmText()}
            action={tr('admin.duplicates.merge')} onConfirm={() => void merge()} />
    </>
}

function UserCell (props: { user: AdminUser }) {
    return <>
        <a href={`/admin/users/${props.user.id}`}>{props.user.username}</a>
        <div class='text-muted mono'>{tr('admin.duplicates.user', {
            id: props.user.id, email: props.user.email, configs: props.user.config_count, joined: shortTime(props.user.date_joined),
        })}</div>
    </>
}
