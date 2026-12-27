// What the admin pages share.
import { createContext, createSignal, useContext } from 'solid-js'
import { errorText } from '../api'
import { tr } from '../i18n'
import type { AdminUser } from '../types'
import { Dialog, Field } from '../ui'

/** The signed-in staff member, for views that differ for superusers */
export const AdminMe = createContext<AdminUser>()
export const useMe = () => useContext(AdminMe)

export const NavigateContext = createContext<(path: string) => void>()
export const useNavigate = () => useContext(NavigateContext)

export const yesNo = (on: boolean) => on ? tr('admin.yes') : '–'

/** Runs changes one card makes: `done` after each success, else the message is kept in `error` */
export function createActions (done: () => void) {
    const [error, setError] = createSignal<string | null>(null)
    const run = async (action: () => Promise<unknown>) => {
        try {
            await action()
            setError(null)
            done()
        } catch (e) {
            setError(errorText(e))
        }
    }
    return { error, setError, run }
}

/** Previous / next for paginated lists */
export function Pager (props: { page: number, pages: number, total: number, onPage: (page: number) => void }) {
    return <div class='adm-pager'>
        <span class='text-muted'>{tr('admin.pager', { total: props.total, page: props.page, pages: props.pages })}</span>
        <button class='btn btn-semi btn-sm' disabled={props.page <= 1} onClick={() => props.onPage(props.page - 1)}>{tr('admin.previous')}</button>
        <button class='btn btn-semi btn-sm' disabled={props.page >= props.pages} onClick={() => props.onPage(props.page + 1)}>{tr('admin.next')}</button>
    </div>
}

/** A confirm dialog that wants the given word typed before the action runs (§3.7) */
export function TypedConfirm (props: { open: boolean, onClose: () => void, word: string, message: string, action: string, onConfirm: () => void }) {
    return <Dialog open={props.open} onClose={props.onClose} class='dlg-confirm-typed'><TypedConfirmBody {...props} /></Dialog>
}

function TypedConfirmBody (props: Parameters<typeof TypedConfirm>[0]) {
    const [typed, setTyped] = createSignal('')
    return <>
        <header class='dlg-header'><h5>{props.action}</h5></header>
        <div class='dlg-body'>
            <p>{props.message}</p>
            <Field id='adm-confirm' inputClass='mono' label={tr('admin.type_to_confirm', { word: props.word })} value={typed()} onInput={setTyped}
                input={{ type: 'text', autocomplete: 'off' }} />
        </div>
        <footer class='dlg-footer'>
            <div class='grow' />
            <button class='btn btn-danger' disabled={typed() !== props.word} onClick={() => {
                props.onConfirm()
                props.onClose()
            }}>{props.action}</button>
            <button class='btn btn-secondary' onClick={() => props.onClose()}>{tr('common.cancel')}</button>
        </footer>
    </>
}

/** A labelled text input in an admin form */
export function TextField (props: {
    label: string
    value: string
    onInput: (value: string) => void
    placeholder?: string
    class?: string
    inputClass?: string
    numeric?: boolean
}) {
    return <label class={['adm-field', props.class]}>
        <span>{props.label}</span>
        <input class={['input', props.inputClass]} type='text' placeholder={props.placeholder} inputmode={props.numeric ? 'numeric' : undefined}
            value={props.value} onInput={e => props.onInput(e.currentTarget.value)} />
    </label>
}
