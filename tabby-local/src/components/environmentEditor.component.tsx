import { For, Show, createStore, snapshot, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { hostInfo, useTranslate } from 'tabby-core'

export interface EnvironmentEditorProps {
    /** Variables to edit (read once; the editor keeps its own list while open) */
    value: Record<string, string>
    /** The variables after an edit (was `(modelChange)`), emitted on blur and on add/remove */
    onChange: (value: Record<string, string>) => void
}

interface Pair { key: string, value: string }

function toModel (vars: Pair[]): Record<string, string> {
    const model: Record<string, string> = {}
    for (const pair of vars) {
        model[pair.key] = pair.value
    }
    return model
}

/** Key/value editor for environment variables (was `environment-editor`) */
export function EnvironmentEditor (props: EnvironmentEditorProps): JSX.Element {
    const t = useTranslate()
    const [state, setState] = createStore<{ vars: Pair[] }>({
        vars: untrack(() => Object.entries(props.value ?? {})
            .filter(([k]) => k !== '__nonStructural')
            .map(([key, value]) => ({ key, value: value as string }))),
    })

    const emitUpdate = () => props.onChange(toModel(snapshot(state).vars))
    /**
     * Applies a structural edit and emits the result right away. Store writes
     * are staged until the next flush, so the emitted model is computed from
     * the edited copy rather than read back from the store.
     */
    const editAndEmit = (fn: (vars: Pair[]) => void) => {
        const next = snapshot(state).vars.map(pair => ({ ...pair }))
        fn(next)
        setState(s => { fn(s.vars) })
        props.onChange(toModel(next))
    }

    const shouldShowExample = () => !state.vars.find(v => v.key.toLowerCase() === 'path')

    const addExample = () => {
        const value = hostInfo.platform === 'win32' ? 'C:\\Program Files\\Custom:%PATH%' : '/opt/custom:$PATH'
        editAndEmit(vars => { vars.push({ key: 'PATH', value }) })
    }

    return <div class='environment-editor' style={{ display: 'block' }}>
        <For each={state.vars} keyed={false}>{(pair, i) =>
            <div class='mb-2 d-flex align-items-center'>
                <div class='input-group'>
                    <input
                        class='form-control w-25 text-monospace'
                        placeholder='Variable name'
                        value={pair().key}
                        onInput={e => {
                            const value = e.currentTarget.value
                            setState(s => { s.vars[i].key = value })
                        }}
                        onBlur={emitUpdate}
                    />
                    <span class='input-group-text'>=</span>
                    <input
                        class='form-control w-50 text-monospace'
                        placeholder='Value'
                        value={pair().value}
                        onInput={e => {
                            const value = e.currentTarget.value
                            setState(s => { s.vars[i].value = value })
                        }}
                        onBlur={emitUpdate}
                    />
                    <button class='btn btn-secondary' onClick={() => {
                        editAndEmit(vars => { vars.splice(i, 1) })
                    }}>
                        <i class='nf nf-fw nf-fa-trash' />
                    </button>
                </div>
            </div>
        }</For>

        <div class='d-flex'>
            <button class='btn btn-secondary' onClick={() => setState(s => { s.vars.push({ key: '', value: '' }) })}>
                <i class='nf nf-fa-plus me-2' />
                <span>{t('Add')}</span>
            </button>

            <div class='ms-auto' />
            <div class='text-muted'>{t('Substitutions allowed.')}</div>
            <Show when={shouldShowExample()}>
                <div class='d-flex ms-1'>
                    <div class='text-muted'>{t('Example:')}</div>
                    <a class='ms-1' href='#' onClick={e => { e.preventDefault(); addExample() }}>extend PATH</a>
                </div>
            </Show>
        </div>
    </div>
}
