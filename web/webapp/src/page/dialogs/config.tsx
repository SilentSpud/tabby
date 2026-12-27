// Config file dialog: the active config, the version menu, the other configs, a new one.
import { For, Show, createSignal } from 'solid-js'
import { around, tr } from '../i18n'
import { useMain } from '../state'
import { Dialog, Nf } from '../ui'

export function ConfigDialog (props: { open: boolean, onClose: () => void }) {
    return <Dialog open={props.open} onClose={props.onClose} class='dlg-config'><ConfigBody onClose={props.onClose} /></Dialog>
}

function ConfigBody (props: { onClose: () => void }) {
    const main = useMain()
    // F3: confirmation inside the dialog; Cancel changes nothing
    const [confirming, setConfirming] = createSignal(false)
    const others = () => main.configs().filter(c => c.id !== main.active())
    const confirmText = around('config.delete_confirm', 'name')
    const pick = (action: () => Promise<void>) => {
        void action()
        props.onClose()
    }
    return <>
        <header class='dlg-header'><h5>{tr('config.title')}</h5></header>
        <div class='dlg-body'>
            <Show when={main.activeConfig()}>
                <div class='dlg-config-header'>
                    <div class='row py-2'>
                        <div class='grow'>
                            <label class='label'>{tr('config.active')}</label>
                            <div class='dlg-config-title'><Nf i='file' /><span>{main.activeConfig()?.name}</span></div>
                        </div>
                        <button class='btn btn-semi' title={tr('config.duplicate')} onClick={() => void main.duplicate()}><Nf i='copy' /></button>
                        <button class='btn btn-semi' title={tr('common.delete')} onClick={() => setConfirming(true)}><Nf i='trash' /></button>
                    </div>
                    <Show when={confirming()}>
                        <div class='alert alert-danger dlg-confirm' role='alertdialog'>
                            <div class='grow'>{confirmText[0]}<strong>{main.activeConfig()?.name}</strong>{confirmText[1]}</div>
                            <button class='btn btn-danger btn-sm' onClick={() => {
                                const id = main.active()
                                pick(async () => { if (id !== null) { await main.remove(id) } })
                            }}>{tr('common.delete')}</button>
                            <button class='btn btn-secondary btn-sm' onClick={() => setConfirming(false)}>{tr('common.cancel')}</button>
                        </div>
                    </Show>
                    <Show when={main.version()}>
                        <div class='row py-2'>
                            <div class='grow'>{tr('config.app_version')}</div>
                            {/* On the `popover` attribute: no script needed to open, close or dismiss it */}
                            <button class='btn btn-semi menu-toggle' popovertarget='dlg-version-menu' style={{ 'anchor-name': '--dlg-version-menu' }}>
                                <span>{main.version()?.version}</span>
                                <Nf i='chevronDown' class='nf-sm' />
                            </button>
                            <div class='menu' id='dlg-version-menu' popover='auto' role='menu' style={{ 'position-anchor': '--dlg-version-menu' }}>
                                <For each={main.versions}>{v =>
                                    <button
                                        class={['menu-item', { active: main.version()?.version === v.version }]}
                                        role='menuitem'
                                        popovertarget='dlg-version-menu'
                                        popovertargetaction='hide'
                                        onClick={() => pick(() => main.selectVersion(v))}
                                    >{v.version}</button>
                                }</For>
                            </div>
                        </div>
                    </Show>
                </div>
            </Show>
            <Show when={others().length}>
                <div class='pt-3'>
                    <h5>{tr('config.others')}</h5>
                    <div class='list'>
                        <For each={others()}>{c =>
                            <button class='list-row list-action' onClick={() => pick(() => main.select(c.id))}><Nf i='file' /><span>{c.name}</span></button>
                        }</For>
                    </div>
                </div>
            </Show>
            <div class='py-3'>
                <button class='btn btn-semi w-100' onClick={() => pick(main.create)}><Nf i='plus' /><span>{tr('config.new')}</span></button>
            </div>
        </div>
    </>
}
