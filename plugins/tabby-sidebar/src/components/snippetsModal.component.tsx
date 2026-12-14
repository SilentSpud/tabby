import './snippetsModal.component.scss'
import { createSignal, For, Show } from 'solid-js'
import { Button, Input, ModalBody, ModalCloseButton, ModalFooter, ModalHeader, ModalTitle, NativeSelect, PartialProfile, PartialProfileGroup, Profile, ProfileGroup, cn, useActiveModal, useService, useTranslate } from 'tabby-core'
import { SidebarSnippet } from '../configProvider'
import { SidebarPlusSnippetsService, SnippetVariableRow } from '../snippets.service'

/** What the caller is asked to do once the modal closes — it owns the sessions and the settings tab, this does not. */
export type SnippetsModalResult =
    | { action: 'run', snippet: SidebarSnippet }
    | { action: 'library' }

export interface SnippetsModalProps {
    /** The profile the modal was opened on, or null when it was a folder. */
    profile?: PartialProfile<Profile>|null
    group?: PartialProfileGroup<ProfileGroup>|null
}

type Choice = 'inherit'|'yes'|'no'

/** Compact fields, level with the `sm` buttons beside them */
const SMALL_FIELD = 'tw:h-7 tw:px-2'

/**
 * Everything a profile or folder says about snippets, in one centred modal.
 *
 * It deliberately runs nothing itself: the chosen snippet is handed back
 * through the modal result (`SnippetsModalResult`) and the caller acts on it.
 * "Manage the library" closes with `{ action: 'library' }`; the close button
 * and Escape dismiss.
 */
export function SnippetsModal (props: SnippetsModalProps) {
    const modal = useActiveModal<SnippetsModalResult>()
    const snippets = useService(SidebarPlusSnippetsService)
    const t = useTranslate()

    // Fixed for the modal's lifetime (was ngOnInit)
    const profile = props.profile ?? null
    const group = props.group ?? null
    const chain = profile ? snippets.chainForProfile(profile) : snippets.groupChain(group?.id)
    const ownerId = chain[0] ?? ''
    const ownerName = profile?.name ?? group?.name ?? ''
    /** Only a profile has a session to write into; on a folder this is a definition screen. */
    const canRun = !!profile

    const [tuning, setTuning] = createSignal<string|null>(null)

    const ownSnippets = (): SidebarSnippet[] => ownerId ? snippets.attachedSnippets(ownerId) : []

    /**
     * Snippets from the folders above, with the folder each is attached to and
     * whether it is switched off here. Anything already attached to this very
     * item is filtered out, so nothing is listed twice.
     */
    const inheritedSnippets = (): { source: string, snippet: SidebarSnippet, muted: boolean }[] => {
        const own = new Set(ownSnippets().map(s => s.id))
        const seen = new Set<string>()
        return chain.slice(1).flatMap(id => snippets.attachedSnippets(id)
            .filter(snippet => {
                if (own.has(snippet.id) || seen.has(snippet.id)) {
                    return false
                }
                seen.add(snippet.id)
                return true
            })
            .map(snippet => ({
                source: snippets.groupName(id),
                snippet,
                muted: snippets.isMuted(ownerId, snippet),
            })))
    }

    /** Library snippets not already offered here. */
    const attachable = (): SidebarSnippet[] => {
        const shown = new Set([
            ...ownSnippets().map(s => s.id),
            ...inheritedSnippets().map(e => e.snippet.id),
        ])
        return snippets.library.filter(s => !shown.has(s.id))
    }

    const variablesOf = (snippet: SidebarSnippet): SnippetVariableRow[] => snippets.variableRows(snippet, chain, profile)
    const missingCount = (snippet: SidebarSnippet): number => snippets.missingFor(snippet, chain, profile).length

    const run = (snippet: SidebarSnippet, muted = false) => {
        if (!canRun || muted) {
            return
        }
        modal.close({ action: 'run', snippet })
    }
    const openLibrary = () => modal.close({ action: 'library' })
    const close = () => modal.dismiss()

    const override = (snippetId: string, key: 'autoLaunch'|'execute'): Choice => {
        const value = snippets.overrideOf(ownerId, snippetId)[key]
        return value === undefined ? 'inherit' : value ? 'yes' : 'no'
    }
    const setOverride = (snippetId: string, key: 'autoLaunch'|'execute', choice: string) =>
        snippets.writeOverride(ownerId, snippetId, key, choice === 'inherit' ? undefined : choice === 'yes')
    const resolvedFor = (snippetId: string, key: 'autoLaunch'|'execute'): boolean => snippets.resolveSetting(key, chain, snippetId)
    const overrideDelay = (snippetId: string): string => {
        const value = snippets.overrideOf(ownerId, snippetId).launchDelayMs
        return value === undefined ? '' : String(value)
    }
    const clampDelay = (raw: string): number|undefined => {
        const trimmed = raw.trim()
        return trimmed ? Math.min(60000, Math.max(0, Math.round(Number(trimmed) || 0))) : undefined
    }
    const setOverrideDelay = (snippetId: string, raw: string) =>
        snippets.writeOverride(ownerId, snippetId, 'launchDelayMs', clampDelay(raw))

    const setting = (key: 'autoLaunch'|'execute'): Choice => {
        const value = snippets.settingsOf(ownerId)[key]
        return value === undefined ? 'inherit' : value ? 'yes' : 'no'
    }
    /** What "Inherit" resolves to right now, spelled out in the option so the choice is never blind. */
    const inherited = (key: 'autoLaunch'|'execute'): boolean => snippets.resolveSetting(key, chain.slice(1))
    const setSetting = (key: 'autoLaunch'|'execute', choice: string) =>
        snippets.writeSetting(ownerId, key, choice === 'inherit' ? undefined : choice === 'yes')
    const autoLaunchOn = () => {
        const own = setting('autoLaunch')
        return own === 'yes' || (own === 'inherit' && inherited('autoLaunch'))
    }
    const delay = (): string => {
        const value = snippets.settingsOf(ownerId).launchDelayMs
        return value === undefined ? '' : String(value)
    }
    const inheritedDelay = (): number => snippets.resolveDelay(chain.slice(1))

    const ChoiceSelect = (p: { value: Choice, onChange: (v: string) => void, inheritLabel: string }) =>
        <NativeSelect class={cn(SMALL_FIELD, 'snippet-setting-field')} onChange={e => p.onChange(e.currentTarget.value)}>
            <option value='inherit' selected={p.value === 'inherit'}>{p.inheritLabel}</option>
            <option value='no' selected={p.value === 'no'}>{t('Write without confirming')}</option>
            <option value='yes' selected={p.value === 'yes'}>{t('Write and run')}</option>
        </NativeSelect>
    const LaunchSelect = (p: { value: Choice, onChange: (v: string) => void, inheritLabel: string }) =>
        <NativeSelect class={cn(SMALL_FIELD, 'snippet-setting-field')} onChange={e => p.onChange(e.currentTarget.value)}>
            <option value='inherit' selected={p.value === 'inherit'}>{p.inheritLabel}</option>
            <option value='no' selected={p.value === 'no'}>{t('Do nothing')}</option>
            <option value='yes' selected={p.value === 'yes'}>{t('Launch the session')}</option>
        </NativeSelect>

    return <>
        <ModalHeader>
            <ModalTitle class='no-wrap'>{t('Snippets: {name}', { name: ownerName })}</ModalTitle>
            <ModalCloseButton onClick={close} />
        </ModalHeader>
        <ModalBody class='snippets-modal'>
            <div class='snippets-modal-section'>
                <Show when={!ownSnippets().length && !inheritedSnippets().length}>
                    <div class='snippets-modal-empty'>{t('No snippets.')}</div>
                </Show>
                <For each={ownSnippets()} keyed={s => s.id}>{s => <>
                    <div class='snippet-line'>
                        <div class={['snippet-line-main', { runnable: canRun }]} onClick={() => run(s())}>
                            <div class='snippet-line-name'>{s().name}</div>
                            <code class='snippet-line-command'>{s().command}</code>
                        </div>
                        <Button
                            variant='secondary'
                            size='sm'
                            class={cn('snippet-tune-btn', tuning() === s().id && 'active')}
                            title={t('Variables and behaviour of this snippet here')}
                            onClick={() => setTuning(tuning() === s().id ? null : s().id)}
                        >
                            <div class='nf nf-fw nf-fa-sliders' />
                            <Show when={missingCount(s())}>
                                <span class='snippet-tune-badge'>{missingCount(s())}</span>
                            </Show>
                        </Button>
                        <Button variant='secondary' size='sm' title={t('Remove from here: stays in the library')}
                            onClick={() => snippets.detach(ownerId, s())}>{t('Detach')}</Button>
                    </div>
                    <Show when={tuning() === s().id}>
                        <div class='snippet-tuning'>
                            <Show when={variablesOf(s()).length}>
                                <div class='snippets-modal-label'>{t('Variables')}</div>
                                <For each={variablesOf(s())} keyed={v => v.name}>{v =>
                                    <div class={['snippet-var', { unanswered: v().unanswered }]}>
                                        <label class='snippet-var-label'>
                                            {v().name}
                                            <span class='snippet-var-required'>{v().required ? '*' : ''}</span>
                                        </label>
                                        <div class='snippet-var-field'>
                                            <Input
                                                class={cn(SMALL_FIELD, !v().own && 'inherited-value')}
                                                value={v().own}
                                                placeholder={v().resolved || t('to fill in')}
                                                onChange={e => {
                                                    const value = e.currentTarget.value
                                                    void snippets.writeVariable(ownerId, s().id, v().name, value.trim() ? value : null)
                                                }}
                                            />
                                            <Show when={v().unanswered}>
                                                <div class='snippet-var-hint'>{t('Required, not filled in.')}</div>
                                            </Show>
                                            <Show when={!v().unanswered && !v().own}>
                                                <div class='snippet-var-hint'>{v().resolved} — {v().source}</div>
                                            </Show>
                                            <Show when={v().unquotedIn}>
                                                <div class='snippet-var-hint warn'>
                                                    {t('"{value}" contains a space and is not quoted. Write "{token}" in the command, or quote the value here.', { value: v().resolved, token: '{{' + v().name + '}}' })}
                                                </div>
                                            </Show>
                                        </div>
                                    </div>
                                }</For>
                                <div class='snippets-modal-label'>{t('Behaviour')}</div>
                            </Show>
                            <div class='snippet-setting'>
                                <label>{t('On click')}</label>
                                <ChoiceSelect
                                    value={override(s().id, 'execute')}
                                    onChange={v => setOverride(s().id, 'execute', v)}
                                    inheritLabel={resolvedFor(s().id, 'execute') ? t('Follow (run)') : t('Follow (write)')}
                                />
                            </div>
                            <div class='snippet-setting'>
                                <label>{t('Without a session')}</label>
                                <LaunchSelect
                                    value={override(s().id, 'autoLaunch')}
                                    onChange={v => setOverride(s().id, 'autoLaunch', v)}
                                    inheritLabel={resolvedFor(s().id, 'autoLaunch') ? t('Follow (launch)') : t('Follow (do nothing)')}
                                />
                            </div>
                            <Show when={resolvedFor(s().id, 'autoLaunch')}>
                                <div class='snippet-setting'>
                                    <label>{t('Wait')}</label>
                                    <Input class={cn(SMALL_FIELD, 'snippet-setting-field')} type='number' min='0' max='60000' step='500'
                                        value={overrideDelay(s().id)}
                                        placeholder={t('follow')}
                                        onChange={e => setOverrideDelay(s().id, e.currentTarget.value)} />
                                </div>
                            </Show>
                        </div>
                    </Show>
                </>}</For>

                <Show when={inheritedSnippets().length}>
                    <div class='snippets-modal-label'>{t('Inherited')}</div>
                </Show>
                <For each={inheritedSnippets()} keyed={e => e.snippet.id}>{e =>
                    <div class={['snippet-line inherited', { muted: e().muted }]}>
                        <div class={['snippet-line-main', { runnable: canRun && !e().muted }]} onClick={() => run(e().snippet, e().muted)}>
                            <div class='snippet-line-name'>{e().snippet.name}</div>
                            <code class='snippet-line-command'>{e().snippet.command}</code>
                        </div>
                        <div class='snippet-line-source'>{e().source}</div>
                        <Button variant='secondary' size='sm'
                            title={e().muted ? t('Reactivate here') : t('No longer offer here: stays attached to the folder')}
                            onClick={() => snippets.toggleMuted(ownerId, e().snippet)}
                        >{e().muted ? t('Reactivate') : t('Disable here')}</Button>
                    </div>
                }</For>
            </div>

            <Show when={attachable().length}>
                <div class='snippets-modal-section boxed'>
                    <div class='snippets-modal-label'>{t('Available snippets')}</div>
                    <For each={attachable()} keyed={s => s.id}>{s =>
                        <div class='snippet-line available'>
                            <div class='snippet-line-main'>
                                <div class='snippet-line-name'>
                                    {s().name}
                                    <i class='nf nf-fw nf-fa-circle_info snippet-line-info' title={s().command} />
                                </div>
                            </div>
                            <Button variant='secondary' size='sm' title={t('Attach here')}
                                onClick={() => snippets.attach(ownerId, s())}>{t('Attach')}</Button>
                        </div>
                    }</For>
                </div>
            </Show>

            <div class='snippets-modal-section'>
                <div class='snippets-modal-label'>{t('Behaviour')}</div>
                <div class='snippet-setting'>
                    <label>{t('On click')}</label>
                    <ChoiceSelect
                        value={setting('execute')}
                        onChange={v => setSetting('execute', v)}
                        inheritLabel={inherited('execute') ? t('Inherit (run)') : t('Inherit (write)')}
                    />
                </div>
                <div class='snippet-setting'>
                    <label>{t('Without a session')}</label>
                    <LaunchSelect
                        value={setting('autoLaunch')}
                        onChange={v => setSetting('autoLaunch', v)}
                        inheritLabel={inherited('autoLaunch') ? t('Inherit (launch)') : t('Inherit (do nothing)')}
                    />
                </div>
                <Show when={autoLaunchOn()}>
                    <div class='snippet-setting'>
                        <label>{t('Wait')}</label>
                        <Input class={cn(SMALL_FIELD, 'snippet-setting-field', !delay() && 'inherited-value')}
                            type='number' min='0' max='60000' step='500'
                            value={delay()}
                            placeholder={`${inheritedDelay()} ms`}
                            onChange={e => snippets.writeSetting(ownerId, 'launchDelayMs', clampDelay(e.currentTarget.value))} />
                    </div>
                </Show>
                <Show when={!profile}>
                    <div class='snippets-modal-note'>{t('Inherited from the content of the folder.')}</div>
                </Show>
            </div>
        </ModalBody>
        <ModalFooter>
            <Button variant='secondary' class='tw:me-auto' onClick={openLibrary}>{t('Manage the library')}</Button>
            <Button onClick={close}>{t('Close')}</Button>
        </ModalFooter>
    </>
}
