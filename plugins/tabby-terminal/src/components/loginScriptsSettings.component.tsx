import { For } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Button, Dropdown, Input, InputGroup, InputGroupText, PlatformService, buttonVariants, moveItemInArray, TranslateService, useService, useTranslate } from 'tabby-core'
import type { LoginScript, LoginScriptsOptions } from '../middleware/loginScriptProcessing'

/** Props of {@link LoginScriptsSettings}. */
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
                <InputGroup class='tw:grow'>
                    <Input
                        type='text'
                        placeholder='Expect'
                        value={script().expect}
                        onInput={e => {
                            const value = e.currentTarget.value
                            updateScript(index, s => { s.expect = value })
                        }}
                    />
                    <Input
                        type='text'
                        placeholder='Send'
                        value={script().send}
                        onInput={e => {
                            const value = e.currentTarget.value
                            updateScript(index, s => { s.send = value })
                        }}
                    />
                    <InputGroupText class='tw:p-0 tw:border-0'>
                        <div class='hover-reveal'>
                            <Dropdown placement='bottom-end'>
                                <Dropdown.Toggle class={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}>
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
                        <Button
                            variant='ghost'
                            size='icon-sm'
                            class='hover-reveal'
                            title={t('Move up')}
                            aria-label={t('Move up')}
                            disabled={index === 0}
                            onClick={() => moveScript(index, -1)}
                        >
                            <i class='nf nf-fw nf-fa-arrow_up' />
                        </Button>
                        <Button
                            variant='ghost'
                            size='icon-sm'
                            class='hover-reveal'
                            title={t('Move down')}
                            aria-label={t('Move down')}
                            disabled={index === scripts().length - 1}
                            onClick={() => moveScript(index, 1)}
                        >
                            <i class='nf nf-fw nf-fa-arrow_down' />
                        </Button>
                        <Button variant='ghost' size='icon-sm' class='hover-reveal' onClick={() => deleteScript(index)}>
                            <i class='nf nf-fw nf-fa-trash_can' />
                        </Button>
                    </InputGroupText>
                </InputGroup>
            }</For>
        </div>

        <Button variant='secondary' class='tw:mt-2' onClick={addScript}>
            <i class='nf nf-fa-plus' />
            <span>{t('New item')}</span>
        </Button>
    </div>
}
