// Connection gateways: list, add, enable, probe, remove.
import { For, Show, createSignal } from 'solid-js'
import { admin, errorText } from '../api'
import { tr } from '../i18n'
import { parsePort } from '../logic'
import type { ProbeResult } from '../types'
import { ErrorLine, Nf, Result, createQuery } from '../ui'
import { TextField, createActions } from './shared'

export function Gateways () {
    const list = createQuery(() => null, admin.gateways)
    const { error, setError, run } = createActions(list.refetch)
    const [probes, setProbes] = createSignal<Record<number, ProbeResult>>({})
    const [host, setHost] = createSignal('')
    const [port, setPort] = createSignal('1234')
    const [adminPort, setAdminPort] = createSignal('1235')
    const add = () => run(async () => {
        const invalid = tr('admin.gateways.ports_invalid')
        await admin.saveGateway({
            id: null, host: host(), port: parsePort(port(), invalid), admin_port: parsePort(adminPort(), invalid), enabled: true, secure: true,
        })
        setHost('')
    })
    const probe = async (id: number) => {
        try {
            const result = await admin.probeGateway(id)
            setProbes(p => ({ ...p, [id]: result }))
        } catch (e) {
            setError(errorText(e))
        }
    }
    return <>
        <header class='adm-header'><h3>{tr('admin.nav.gateways')}</h3></header>
        <ErrorLine message={error()} />
        <Result query={list}>{gateways =>
            <table class='adm-table'>
                <thead>
                    <tr>
                        <th>{tr('admin.col.id')}</th><th>{tr('admin.col.host')}</th><th>{tr('admin.col.port')}</th>
                        <th>{tr('admin.col.admin_port')}</th><th>{tr('admin.col.tls')}</th><th>{tr('admin.col.enabled')}</th>
                        <th>{tr('admin.col.probe')}</th><th />
                    </tr>
                </thead>
                <tbody>
                    <For each={gateways}>{g =>
                        <tr>
                            <td class='mono'>{g.id}</td>
                            <td class='mono'>{g.host}</td>
                            <td class='mono'>{g.port}</td>
                            <td class='mono'>{g.admin_port}</td>
                            <td>{g.secure ? tr('admin.yes') : tr('admin.no')}</td>
                            <td>
                                <label class='switch'>
                                    <input type='checkbox' checked={g.enabled} onChange={() => void run(() => admin.saveGateway({ ...g, enabled: !g.enabled }))} />
                                    <span class='sr-only'>{tr('admin.gateways.enabled')}</span>
                                </label>
                            </td>
                            <td class='mono'>
                                <button class='btn btn-semi btn-sm' onClick={() => void probe(g.id)}><Nf i='plug' /><span>{tr('admin.gateways.probe')}</span></button>
                                <Show when={probes()[g.id]}>{r =>
                                    <span class={r().ok ? 'text-success' : 'text-danger'}> {r().message} ({r().millis} ms)</span>
                                }</Show>
                            </td>
                            <td>
                                <button class='btn btn-link btn-sm' title={tr('common.remove')} onClick={() => void run(() => admin.deleteGateway(g.id))}>
                                    <Nf i='trash' />
                                </button>
                            </td>
                        </tr>
                    }</For>
                </tbody>
            </table>
        }</Result>
        <section class='adm-card adm-form mt-4'>
            <h5>{tr('admin.gateways.add_title')}</h5>
            <div class='row'>
                <TextField class='grow' inputClass='mono' label={tr('admin.gateways.host')} placeholder='gw.example.com' value={host()} onInput={setHost} />
                <TextField inputClass='mono' numeric label={tr('admin.gateways.port')} value={port()} onInput={setPort} />
                <TextField inputClass='mono' numeric label={tr('admin.gateways.admin_port')} value={adminPort()} onInput={setAdminPort} />
            </div>
            <button class='btn btn-primary btn-sm' onClick={add}><Nf i='plus' /><span>{tr('admin.gateways.add')}</span></button>
        </section>
    </>
}
