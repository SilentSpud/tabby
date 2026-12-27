// The audit log: every admin change from the web zone and the CLI.
import { For, createSignal } from 'solid-js'
import { admin } from '../api'
import { tr } from '../i18n'
import { shortTime } from '../logic'
import { Result, createQuery } from '../ui'
import { Pager } from './shared'

export function Audit () {
    const [actor, setActor] = createSignal('')
    const [action, setAction] = createSignal('')
    const [page, setPage] = createSignal(1)
    const list = createQuery(() => ({ actor: actor(), action: action(), page: page() }), s => admin.audit(s.actor, s.action, s.page))
    return <>
        <header class='adm-header'>
            <h3>{tr('admin.nav.audit')}</h3>
            <div class='row'>
                <input class='input' type='search' placeholder={tr('admin.col.actor')} aria-label={tr('admin.audit.actor')} value={actor()} onInput={e => {
                    setActor(e.currentTarget.value)
                    setPage(1)
                }} />
                <input class='input' type='search' placeholder={tr('admin.col.action')} aria-label={tr('admin.audit.action')} value={action()} onInput={e => {
                    setAction(e.currentTarget.value)
                    setPage(1)
                }} />
            </div>
        </header>
        <Result query={list}>{found => <>
            <table class='adm-table'>
                <thead>
                    <tr>
                        <th>{tr('admin.col.at')}</th><th>{tr('admin.col.actor')}</th><th>{tr('admin.col.via')}</th>
                        <th>{tr('admin.col.action')}</th><th>{tr('admin.col.target')}</th><th>{tr('admin.col.detail')}</th>
                    </tr>
                </thead>
                <tbody>
                    <For each={found.items}>{e =>
                        <tr>
                            <td class='mono'>{shortTime(e.at)}</td>
                            <td>{e.actor ?? '–'}</td>
                            <td class='mono'>{e.actor_kind}</td>
                            <td class='mono'>{e.action}</td>
                            <td class='mono'>{e.target_type} {e.target_id}</td>
                            <td class='mono text-muted'>{JSON.stringify(e.detail)}</td>
                        </tr>
                    }</For>
                </tbody>
            </table>
            <Pager page={page()} pages={found.pages} total={found.total} onPage={setPage} />
        </>}</Result>
    </>
}
