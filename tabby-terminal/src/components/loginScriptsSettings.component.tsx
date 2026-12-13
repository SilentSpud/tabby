import { For } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Dropdown, PlatformService, moveItemInArray, TranslateService, useService, useTranslate } from 'tabby-core'
import type { LoginScript, LoginScriptsOptions } from '../middleware/loginScriptProcessing'

export interface LoginScriptsSettingsProps {
    /** Read side, usually `profile.options` of the profile editor's store */
    options: LoginScriptsOptions
    /**
     * Write side, e.g. `update={fn => props.update(p => fn(p.options))}` in
     * a profile settings component. The Angular component kept a copy and
     * wrote it back in `save()`; here every edit goes through `update`.
     */
    update: (fn: (draft: LoginScriptsOptions) => void) => void
}

/** Expect/send pairs run when a session starts (was `login-scripts-settings`) */
export function LoginScriptsSettings (props: LoginScriptsSettingsProps): JSX.Element {
    const t = useTranslate()
    const platform = useService(PlatformService)
    const translate = useService(TranslateService)

    const scripts = (): LoginScript[] => props.options.scripts ?? []
    const updateScript = (index: number, fn: (script: LoginScript) => void) => props.update(o => {
        o.scripts ??= []
        fn(o.scripts[index])
    })

    const deleteScript = async (index: number) => {
        const script = scripts()[index]
        if ((await platform.showMessageBox(
            {
                type: 'warning',
                message: translate.instant('Delete this script?'),
                detail: script.expect,
                buttons: [
                    translate.instant('Delete'),
                    translate.instant('Keep'),
                ],
                defaultId: 0,
                cancelId: 1,
            },
        )).response === 0) {
            props.update(o => { o.scripts?.splice(index, 1) })
        }
    }

    const moveScript = (index: number, delta: number) => props.update(o => {
        if (o.scripts && index + delta >= 0 && index + delta < o.scripts.length) {
            moveItemInArray(o.scripts, index, index + delta)
        }
    })

    const addScript = () => props.update(o => {
        o.scripts ??= []
        o.scripts.push({ expect: '', send: '' })
    })

    return <div class='login-scripts-settings'>
        <div>
            <For each={scripts()} keyed={false}>{(script, index) =>
                <div class='input-group flex-grow-1'>
                    <input
                        class='form-control'
                        type='text'
                        placeholder='Expect'
                        value={script().expect}
                        onInput={e => {
                            const value = e.currentTarget.value
                            updateScript(index, s => { s.expect = value })
                        }}
                    />
                    <input
                        class='form-control'
                        type='text'
                        placeholder='Send'
                        value={script().send}
                        onInput={e => {
                            const value = e.currentTarget.value
                            updateScript(index, s => { s.send = value })
                        }}
                    />
                    <div class='input-group-text p-0 border-0'>
                        <div class='hover-reveal'>
                            <Dropdown placement='bottom-end'>
                                <Dropdown.Toggle class='btn btn-link btn-sm'>
                                    <i class='nf nf-fw nf-fa-gear' />
                                </Dropdown.Toggle>
                                <Dropdown.Menu>
                                    <Dropdown.Item active={!script().isRegex} onSelect={() => updateScript(index, s => { s.isRegex = false })}>
                                        <i class={['nf', 'nf-fw', { 'nf-fa-check': !script().isRegex }]} />
                                        <span>{t('Exact match')}</span>
                                    </Dropdown.Item>
                                    <Dropdown.Item active={!!script().isRegex} onSelect={() => updateScript(index, s => { s.isRegex = true })}>
                                        <i class={['nf', 'nf-fw', { 'nf-fa-check': !!script().isRegex }]} />
                                        <span>{t('Regex')}</span>
                                    </Dropdown.Item>
                                    <Dropdown.Item active={!!script().optional} onSelect={() => updateScript(index, s => { s.optional = !s.optional })}>
                                        <i class={['nf', 'nf-fw', { 'nf-fa-check': !!script().optional }]} />
                                        <span>{t('Optional')}</span>
                                    </Dropdown.Item>
                                </Dropdown.Menu>
                            </Dropdown>
                        </div>
                        <button
                            class='btn btn-link btn-sm hover-reveal'
                            title={t('Move up')}
                            aria-label={t('Move up')}
                            disabled={index === 0}
                            onClick={() => moveScript(index, -1)}
                        >
                            <i class='nf nf-fw nf-fa-arrow_up' />
                        </button>
                        <button
                            class='btn btn-link btn-sm hover-reveal'
                            title={t('Move down')}
                            aria-label={t('Move down')}
                            disabled={index === scripts().length - 1}
                            onClick={() => moveScript(index, 1)}
                        >
                            <i class='nf nf-fw nf-fa-arrow_down' />
                        </button>
                        <button class='btn btn-link btn-sm hover-reveal' onClick={() => deleteScript(index)}>
                            <i class='nf nf-fw nf-fa-trash_can' />
                        </button>
                    </div>
                </div>
            }</For>
        </div>

        <button class='btn btn-secondary mt-2' onClick={addScript}>
            <i class='nf nf-fa-plus' />
            <span>{t('New item')}</span>
        </button>
    </div>
}
