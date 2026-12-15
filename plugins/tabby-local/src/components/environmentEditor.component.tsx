import { For, Show, createStore, snapshot, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Button, Input, hostInfo, useTranslate } from 'tabby-core'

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
        <Show when={state.vars.length}>
            {/* The value gets twice the name's width, as Bootstrap's w-25 / w-50 had it */}
            <div class='tw:mb-2 tw:grid tw:grid-cols-[minmax(0,1fr)_auto_minmax(0,2fr)_auto] tw:items-center tw:gap-2'>
                <For each={state.vars} keyed={false}>{(pair, i) => <>
                    <Input
                        class='tw:font-mono'
                        placeholder={t('Variable name')}
                        aria-label={t('Variable name')}
                        value={pair().key}
                        onInput={e => {
                            const value = e.currentTarget.value
                            setState(s => { s.vars[i].key = value })
                        }}
                        onBlur={emitUpdate}
                    />
                    <span class='tw:text-muted-foreground'>=</span>
                    <Input
                        class='tw:font-mono'
                        placeholder={t('Value')}
                        aria-label={t('Value')}
                        value={pair().value}
                        onInput={e => {
                            const value = e.currentTarget.value
                            setState(s => { s.vars[i].value = value })
                        }}
                        onBlur={emitUpdate}
                    />
                    <Button variant='ghost' size='icon' title={t('Remove')} aria-label={t('Remove')} onClick={() => {
                        editAndEmit(vars => { vars.splice(i, 1) })
                    }}>
                        <i class='nf nf-fw nf-fa-trash' />
                    </Button>
                </>}</For>
            </div>
        </Show>

        <div class='tw:flex tw:items-center'>
            <Button variant='secondary' onClick={() => setState(s => { s.vars.push({ key: '', value: '' }) })}>
                <i class='nf nf-fa-plus' />
                <span>{t('Add')}</span>
            </Button>

            <div class='tw:ms-auto tw:text-muted-foreground'>{t('Substitutions allowed.')}</div>
            <Show when={shouldShowExample()}>
                <div class='tw:ms-1 tw:text-muted-foreground'>{t('Example:')}</div>
                <Button variant='link' size='sm' class='environment-example tw:px-1' onClick={addExample}>{t('extend PATH')}</Button>
            </Show>
        </div>
    </div>
}
