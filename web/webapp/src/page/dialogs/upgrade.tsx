// Shown when the bridge hits the connection limit: the limit, the roles that would raise it, and the open
// connections (F13, plan §3.9).
import { For, Show } from 'solid-js'
import { around, tr } from '../i18n'
import { limitText } from '../logic'
import { useMain } from '../state'
import { Dialog, Nf } from '../ui'
import { ConnectionList } from './connections'

/** sessionStorage: connect past the limit for the rest of this tab's life */
export const SKIP_ACTIVE = 'upgrade-skip-active'
/** localStorage: "skip once" was used; it's offered only once per browser */
const SKIPPED = 'upgrade-modal-skipped'

/** Closing it any way but Skip means "don't connect" */
export function UpgradeDialog (props: { open: boolean, onAnswer: (connect: boolean) => void }) {
    const main = useMain()
    const limit = around('upgrade.limit', 'limit')
    const skip = () => {
        localStorage.setItem(SKIPPED, 'true')
        sessionStorage.setItem(SKIP_ACTIVE, 'true')
        props.onAnswer(true)
    }
    return <Dialog open={props.open} onClose={() => props.onAnswer(false)} class='dlg-upgrade'>
        <header class='dlg-header'><h3>{tr('upgrade.title')}</h3></header>
        <div class='dlg-body'>
            <p>{limit[0]}<strong>{limitText(main.limit)}</strong>{limit[1]}</p>
            <Show when={main.offers.length}>
                <h5>{tr('upgrade.get_more')}</h5>
                <div class='list mb-3'>
                    <For each={main.offers}>{offer =>
                        <div class='list-row'>
                            <Nf i='heart' class='text-danger' />
                            <div class='grow'>
                                <div><strong>{offer.name}</strong><span class='text-muted'> · {limitText(offer.max_connections)}</span></div>
                                <div>{offer.upgrade_text}</div>
                            </div>
                            <Show when={offer.upgrade_url}>
                                <a class='btn btn-primary btn-sm' href={offer.upgrade_url!} target='_blank' rel='noopener'>{tr('upgrade.open')}</a>
                            </Show>
                        </div>
                    }</For>
                </div>
                <Show when={main.githubLogin && main.user() && !main.user()!.github_username}>
                    <a class='btn btn-info mb-3' href='/api/1/auth/social/login/github'>
                        <Nf i='github' /><span>{tr('upgrade.connect_github')}</span>
                    </a>
                </Show>
            </Show>
            <Show when={localStorage.getItem(SKIPPED) === null}>
                <button class='btn btn-warning w-100 mb-3' onClick={skip}><Nf i='gift' /><span>{tr('upgrade.skip')}</span></button>
            </Show>
            <p>{tr('upgrade.close_hint')}</p>
            <ConnectionList />
        </div>
        <footer class='dlg-footer'>
            <div class='grow' />
            <button class='btn btn-secondary' onClick={() => props.onAnswer(false)}>{tr('common.close')}</button>
        </footer>
    </Dialog>
}
