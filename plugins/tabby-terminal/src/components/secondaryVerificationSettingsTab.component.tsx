import { For, Show, createSignal, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import {
    Button, Checkbox, ConfigService, Dropdown, Input, Label, ModalService, NativeSelect, NotificationsService, NumberInput, PartialProfile, PlatformService,
    Profile, ProfilesService, PromptModal, PromptModalProps, PromptResult, Toggle, TranslateService, VaultService, VAULT_SECRET_TYPE_FILE,
    VAULT_SECRET_TYPE_GENERIC, VAULT_SECRET_TYPE_TOTP, _, buttonVariants, cn, describeVaultSecret, useService, useSubscription, useTranslate,
    type VaultSecret,
} from 'tabby-core'
import {
    BUILTIN_OTP_RULE, BUILTIN_OTP_RULE_ID, SecondaryVerificationRule, VERIFICATION_CONNECTION_TYPES, VerificationAnswerSource, VerificationChannel, compilePrompt,
    newRule, ruleIsScoped, rulesMatchingPrompt,
} from '../features/secondaryVerification/rules'
import { formatOtpSecret, parseOtpSecret } from '../features/secondaryVerification/otp'
import { SecondaryVerificationService } from '../features/secondaryVerification/service'

const CHANNEL_LABELS: Record<VerificationChannel, string> = {
    'keyboard-interactive': _('SSH login prompts (keyboard-interactive)'),
    terminal: _('Prompts in the terminal'),
}

const TYPE_LABELS: Record<string, string> = {
    ssh: 'SSH',
    local: _('Local shell'),
    telnet: 'Telnet',
    serial: _('Serial'),
}

function sameAnswer (a: VerificationAnswerSource, b: VerificationAnswerSource): boolean {
    if (a.kind !== b.kind) {
        return false
    }
    return a.kind === 'connection-otp' || b.kind === 'vault' && a.type === b.type && JSON.stringify(a.key) === JSON.stringify(b.key)
}

/** The vault entries a rule can answer with: everything but files */
function answerableSecrets (secrets: VaultSecret[]): VerificationAnswerSource[] {
    return secrets.filter(s => s.type !== VAULT_SECRET_TYPE_FILE).map(s => ({ kind: 'vault', type: s.type, key: { ...s.key as Record<string, unknown> } }))
}

/** Settings > Secondary verification: rules that answer second-factor prompts from the vault */
export function SecondaryVerificationSettingsTab (): JSX.Element {
    const t = useTranslate()
    const config = useService(ConfigService)
    const vault = useService(VaultService)
    const modals = useService(ModalService)
    const platform = useService(PlatformService)
    const translate = useService(TranslateService)
    const notifications = useService(NotificationsService)
    const profilesService = useService(ProfilesService)
    const service = useService(SecondaryVerificationService)

    const [revision, setRevision] = createSignal(0)
    useSubscription(config.changed$, () => setRevision(n => n + 1))
    // Copies: the stored rules are plain objects, replaced as a whole on each edit
    const rules = (): SecondaryVerificationRule[] => (revision(), JSON.parse(JSON.stringify(service.rules)))
    const setRules = (list: SecondaryVerificationRule[]) => {
        service.setRules(list).then(() => setRevision(n => n + 1), error => notifications.error(translate.instant('Could not save the rules'), String(error?.message ?? error)))
    }
    const updateRule = (index: number, fn: (rule: SecondaryVerificationRule) => void) => {
        const list = rules()
        fn(list[index])
        setRules(list)
    }

    const [expanded, setExpanded] = createSignal<string|null>(null)
    const addRule = () => {
        const rule = newRule(crypto.randomUUID())
        setRules([...rules(), rule])
        setExpanded(rule.id)
    }
    const restoreBuiltin = () => {
        setRules([...rules(), JSON.parse(JSON.stringify(BUILTIN_OTP_RULE))])
    }
    const deleteRule = async (index: number) => {
        const rule = rules()[index]
        if ((await platform.showMessageBox({
            type: 'warning',
            message: translate.instant('Delete this rule?'),
            detail: service.displayName(rule),
            buttons: [translate.instant('Delete'), translate.instant('Keep')],
            defaultId: 0,
            cancelId: 1,
        })).response === 0) {
            setRules(rules().filter((_r, i) => i !== index))
        }
    }
    const moveRule = (index: number, delta: number) => {
        const list = rules()
        if (index + delta < 0 || index + delta >= list.length) {
            return
        }
        const [rule] = list.splice(index, 1)
        list.splice(index + delta, 0, rule)
        setRules(list)
    }

    const [profiles, setProfiles] = createSignal<PartialProfile<Profile>[]>([])
    untrack(() => profilesService.getProfiles().then(list => setProfiles(list.filter(p => !p.isTemplate))))
    const profileLabel = (p: PartialProfile<Profile>) => p.group ? `${profilesService.resolveProfileGroupName(p.group)} / ${p.name}` : p.name

    // Listing the vault needs it unlocked: only done when it is open already, or on request
    const [secrets, setSecrets] = createSignal<VerificationAnswerSource[]|null>(null)
    const loadSecrets = async () => {
        try {
            const contents = await vault.load()
            setSecrets(contents ? answerableSecrets(contents.secrets) : [])
        } catch {
            setSecrets(null)
        }
    }
    if (vault.isEnabled() && vault.isOpen()) {
        loadSecrets()
    }
    useSubscription(vault.contentChanged$, () => { if (secrets()) { loadSecrets() } })

    const answerOptions = (rule: SecondaryVerificationRule): VerificationAnswerSource[] => {
        const list: VerificationAnswerSource[] = [{ kind: 'connection-otp' }, ...secrets() ?? []]
        if (rule.answer.kind === 'vault' && !rule.answer.type) {
            list.unshift(rule.answer)
        } else if (!list.some(a => sameAnswer(a, rule.answer))) {
            list.push(rule.answer)
        }
        return list
    }
    const answerLabel = (answer: VerificationAnswerSource) => answer.kind === 'connection-otp'
        ? t('The authenticator secret saved for the SSH connection')
        : answer.type ? describeVaultSecret(translate, answer) : t('Choose a vault entry')

    const ask = (props: PromptModalProps) => modals.open<PromptModalProps, PromptResult|null>(PromptModal, props).result.catch(() => null)
    const createSecret = async (index: number, totp: boolean) => {
        const description = (await ask({ prompt: translate.instant('Name of the new vault entry') }))?.value.trim()
        if (!description) {
            return
        }
        const result = await ask({
            prompt: totp ? translate.instant('Authenticator secret (base32) or otpauth:// URI') : translate.instant('Secret to type at the prompt'),
            password: true,
        })
        if (!result?.value) {
            return
        }
        let value = result.value
        if (totp) {
            try {
                value = formatOtpSecret(parseOtpSecret(value))
            } catch (error: any) {
                notifications.error(translate.instant('Not a valid authenticator secret'), String(error?.message ?? error))
                return
            }
        }
        const type = totp ? VAULT_SECRET_TYPE_TOTP : VAULT_SECRET_TYPE_GENERIC
        const key = { id: crypto.randomUUID(), description }
        try {
            await vault.addSecret({ type, key, value })
        } catch (error: any) {
            notifications.error(translate.instant('Could not save the secret'), String(error?.message ?? error))
            return
        }
        updateRule(index, r => { r.answer = { kind: 'vault', type, key } })
        await loadSecrets()
    }

    const [testPrompt, setTestPrompt] = createSignal('')
    const testMatches = () => testPrompt() ? rulesMatchingPrompt(rules(), testPrompt()) : []

    const promptProblem = (rule: SecondaryVerificationRule) => {
        if (!rule.prompt) {
            return null
        }
        const result = compilePrompt(rule)
        return typeof result === 'string' ? result : null
    }
    const toggleIn = <T,> (list: T[]|undefined, value: T, on: boolean): T[] => on ? [...(list ?? []).filter(x => x !== value), value] : (list ?? []).filter(x => x !== value)

    const editor = (rule: () => SecondaryVerificationRule, index: number) => <div class='tw:grid tw:gap-3 tw:p-3 tw:ps-12'>
        <div class='tw:grid tw:grid-cols-[10rem_1fr] tw:items-center tw:gap-x-3 tw:gap-y-2'>
            <Label>{t('Name')}</Label>
            <Input
                value={rule().name}
                placeholder={service.displayName({ ...rule(), name: '' })}
                onInput={e => { const value = e.currentTarget.value; updateRule(index, r => { r.name = value }) }}
            />

            <Label>{t('Prompt')}</Label>
            <div>
                <div class='tw:flex tw:items-center tw:gap-3'>
                    <Input
                        class={cn('tw:font-mono tw:flex-1', !!promptProblem(rule()) && 'tw:border-destructive')}
                        value={rule().prompt}
                        placeholder={rule().regex ? t('Regular expression') : t('Text the prompt contains')}
                        aria-label={t('Prompt')}
                        onInput={e => { const value = e.currentTarget.value; updateRule(index, r => { r.prompt = value }) }}
                    />
                    <Checkbox text={t('Regex')} checked={rule().regex} onChange={v => updateRule(index, r => { r.regex = v })} />
                    <Checkbox text={t('Case sensitive')} checked={!!rule().caseSensitive} onChange={v => updateRule(index, r => { r.caseSensitive = v })} />
                </div>
                <Show when={promptProblem(rule())}>
                    {message => <div class='tw:text-destructive tw:text-sm tw:mt-1'>{translate.instant(message())}</div>}
                </Show>
            </div>

            <Label>{t('Answer with')}</Label>
            <div class='tw:flex tw:flex-wrap tw:items-center tw:gap-2'>
                <NativeSelect
                    class='tw:flex-1 tw:min-w-60'
                    aria-label={t('Answer with')}
                    onChange={e => {
                        const answer = answerOptions(rule())[e.currentTarget.selectedIndex]
                        updateRule(index, r => { r.answer = answer })
                    }}
                >
                    <For each={answerOptions(rule())}>{answer =>
                        <option selected={sameAnswer(answer, rule().answer)}>{answerLabel(answer)}</option>
                    }</For>
                </NativeSelect>
                <Show when={vault.isEnabled()} fallback={<span class='tw:text-muted-foreground tw:text-sm'>{t('Enable the vault to answer with its secrets')}</span>}>
                    <Show when={secrets() === null}>
                        <Button variant='secondary' onClick={() => loadSecrets()}>
                            <i class='nf nf-fa-lock_open' />
                            <span>{t('Show vault entries')}</span>
                        </Button>
                    </Show>
                    <Dropdown placement='bottom-end'>
                        <Dropdown.Toggle class={buttonVariants({ variant: 'secondary' })}>
                            <i class='nf nf-fa-plus' />
                            <span>{t('New vault entry')}</span>
                        </Dropdown.Toggle>
                        <Dropdown.Menu>
                            <Dropdown.Item onSelect={() => createSecret(index, true)}>
                                <i class='nf nf-fw nf-fa-clock' />
                                <span>{t('Authenticator (TOTP) secret')}</span>
                            </Dropdown.Item>
                            <Dropdown.Item onSelect={() => createSecret(index, false)}>
                                <i class='nf nf-fw nf-fa-key' />
                                <span>{t('Password or other secret')}</span>
                            </Dropdown.Item>
                        </Dropdown.Menu>
                    </Dropdown>
                </Show>
            </div>

            <Label>{t('Time window (seconds)')}</Label>
            <div class='tw:flex tw:items-center tw:gap-3'>
                <NumberInput
                    class='tw:w-32'
                    min={1}
                    max={86400}
                    value={rule().windowSeconds}
                    aria-label={t('Time window (seconds)')}
                    onChange={v => { if (v != null && v > 0) { updateRule(index, r => { r.windowSeconds = v }) } }}
                />
                <span class='tw:text-muted-foreground tw:text-sm'>{t('After the session starts or the login begins; later prompts are left to you')}</span>
            </div>

            <Show when={!ruleIsScoped(rule())}>
                <div class='alert alert-warning tw:col-span-full'>
                    {t('This rule answers nothing until it names a host or picks profiles: any server or program can print the prompt and would be given the secret')}
                </div>
            </Show>

            <Label>{t('Where')}</Label>
            <div class='tw:flex tw:flex-wrap tw:gap-4'>
                <For each={['keyboard-interactive', 'terminal'] as VerificationChannel[]}>{channel =>
                    <Checkbox
                        text={t(CHANNEL_LABELS[channel])}
                        checked={!!rule().channels?.includes(channel)}
                        onChange={v => updateRule(index, r => { r.channels = toggleIn(r.channels, channel, v) })}
                    />
                }</For>
            </div>

            <Label>{t('Connection types')}</Label>
            <div class='tw:flex tw:flex-wrap tw:gap-4'>
                <For each={VERIFICATION_CONNECTION_TYPES}>{type =>
                    <Checkbox
                        text={TYPE_LABELS[type] ? t(TYPE_LABELS[type]) : type}
                        checked={!!rule().types?.includes(type)}
                        onChange={v => updateRule(index, r => { r.types = toggleIn(r.types, type, v) })}
                    />
                }</For>
                <span class='tw:text-muted-foreground tw:text-sm'>{t('None checked: any')}</span>
            </div>

            <Label>{t('Profiles')}</Label>
            <div>
                <Dropdown placement='bottom-start'>
                    <Dropdown.Toggle class={buttonVariants({ variant: 'secondary' })}>
                        <i class='nf nf-fa-filter' />
                        <span>{rule().profiles?.length ? t('{count, plural, one {# profile} other {# profiles}}', { count: rule().profiles.length }) : t('All profiles')}</span>
                    </Dropdown.Toggle>
                    <Dropdown.Menu>
                        <Dropdown.Item active={!rule().profiles?.length} onSelect={() => updateRule(index, r => { r.profiles = [] })}>
                            <i class={['nf', 'nf-fw', { 'nf-fa-check': !rule().profiles?.length }]} />
                            <span>{t('All profiles')}</span>
                        </Dropdown.Item>
                        <For each={profiles()}>{profile =>
                            <Dropdown.Item
                                active={!!rule().profiles?.includes(profile.id!)}
                                keepOpen
                                onSelect={() => updateRule(index, r => { r.profiles = toggleIn(r.profiles, profile.id!, !r.profiles?.includes(profile.id!)) })}
                            >
                                <i class={['nf', 'nf-fw', { 'nf-fa-check': !!rule().profiles?.includes(profile.id!) }]} />
                                <span>{profileLabel(profile)}</span>
                            </Dropdown.Item>
                        }</For>
                    </Dropdown.Menu>
                </Dropdown>
            </div>

            <Label>{t('Host')}</Label>
            <div class='tw:flex tw:items-center tw:gap-3'>
                <Input
                    class='tw:flex-1'
                    value={rule().host}
                    placeholder={t('Any (wildcards: * and ?)')}
                    aria-label={t('Host')}
                    onInput={e => { const value = e.currentTarget.value; updateRule(index, r => { r.host = value }) }}
                />
                <NumberInput
                    class='tw:w-28'
                    min={1}
                    max={65535}
                    value={rule().port}
                    placeholder={t('Any port')}
                    aria-label={t('Port')}
                    onChange={v => updateRule(index, r => { r.port = v })}
                />
            </div>

            <Label>{t('User')}</Label>
            <Input
                value={rule().user}
                placeholder={t('Any (wildcards: * and ?)')}
                aria-label={t('User')}
                onInput={e => { const value = e.currentTarget.value; updateRule(index, r => { r.user = value }) }}
            />
        </div>
    </div>

    return <div class='secondary-verification-settings-tab content-box'>
        <h3 class='tw:mb-2'>{t('Automatic secondary verification')}</h3>
        <div class='tw:text-muted-foreground tw:mb-4'>
            {t('Answers a second-factor prompt, such as a one-time code or a bastion\'s passcode, with a secret from the vault. A rule fires once per session or login, only within its time window and only for the connections it names. In the terminal, only a prompt on the cursor\'s line counts, and never in full-screen apps.')}
        </div>

        <div class='tw:mb-4'>
            <Label class='tw:mb-1.5 tw:block'>{t('Test a prompt')}</Label>
            <Input value={testPrompt()} placeholder={t('Paste a prompt to see which rule answers it')} onInput={e => setTestPrompt(e.currentTarget.value)} />
            <Show when={testPrompt()}>
                <div class='tw:mt-1 tw:text-sm' role='status'>
                    <Show when={testMatches()[0]} fallback={<span class='tw:text-muted-foreground'>{t('No enabled rule matches this prompt')}</span>}>
                        {first => <>
                            <span>{t('Answered by: {rule}', { rule: service.displayName(first()) })}</span>
                            <Show when={testMatches().length > 1}>
                                <span class='tw:text-muted-foreground'> {t('(also matches: {rules})', { rules: testMatches().slice(1).map(r => service.displayName(r)).join(', ') })}</span>
                            </Show>
                            <span class='tw:text-muted-foreground'> {t('if the connection and time window match too')}</span>
                        </>}
                    </Show>
                </div>
            </Show>
        </div>

        <h3 class='tw:mt-6 tw:mb-2'>{t('Rules')}</h3>
        <div class='tw:text-muted-foreground tw:mb-2'>{t('The first matching rule answers.')}</div>
        <Show when={!vault.isEnabled()}>
            <div class='tw:text-warning tw:mb-2' role='alert'>{t('The vault is off, so no rule can answer. Enable it in the Vault settings.')}</div>
        </Show>

        <For each={rules()} keyed={false}>{(rule, index) =>
            <div class='tw:mb-2 tw:rounded-md tw:border tw:border-solid tw:border-border'>
                <div class='tw:flex tw:items-center tw:gap-3 tw:p-2'>
                    <Toggle aria-label={t('Enabled')} checked={rule().enabled} onChange={v => updateRule(index, r => { r.enabled = v })} />
                    <button
                        type='button'
                        class='tw:flex-1 tw:min-w-0 tw:text-start tw:bg-transparent tw:border-0 tw:p-0 tw:cursor-pointer tw:text-inherit'
                        aria-expanded={expanded() === rule().id ? 'true' : 'false'}
                        onClick={() => setExpanded(expanded() === rule().id ? null : rule().id)}
                    >
                        <div class='tw:truncate'>{service.displayName(rule())}</div>
                        <div class='tw:truncate tw:text-sm tw:text-muted-foreground'>
                            {service.describeAnswer(rule())} · {t('{count, plural, one {# second} other {# seconds}}', { count: rule().windowSeconds })}
                        </div>
                    </button>
                    <Show when={rule().id === BUILTIN_OTP_RULE_ID}>
                        <span class='tw:text-sm tw:text-muted-foreground'>{t('Built in')}</span>
                    </Show>
                    <Button variant='ghost' size='icon-sm' title={t('Edit')} aria-label={t('Edit')} onClick={() => setExpanded(expanded() === rule().id ? null : rule().id)}>
                        <i class={cn('nf nf-fw', expanded() === rule().id ? 'nf-fa-chevron_up' : 'nf-fa-chevron_down')} />
                    </Button>
                    <Button variant='ghost' size='icon-sm' title={t('Move up')} aria-label={t('Move up')} disabled={index === 0} onClick={() => moveRule(index, -1)}>
                        <i class='nf nf-fw nf-fa-arrow_up' />
                    </Button>
                    <Button variant='ghost' size='icon-sm' title={t('Move down')} aria-label={t('Move down')} disabled={index === rules().length - 1} onClick={() => moveRule(index, 1)}>
                        <i class='nf nf-fw nf-fa-arrow_down' />
                    </Button>
                    <Button variant='ghost' size='icon-sm' title={t('Delete')} aria-label={t('Delete')} onClick={() => deleteRule(index)}>
                        <i class='nf nf-fw nf-fa-trash_can' />
                    </Button>
                </div>
                <Show when={expanded() === rule().id}>
                    {editor(rule, index)}
                </Show>
            </div>
        }</For>

        <div class='tw:flex tw:gap-2 tw:mt-2'>
            <Button variant='secondary' onClick={addRule}>
                <i class='nf nf-fa-plus' />
                <span>{t('New rule')}</span>
            </Button>
            <Show when={!rules().some(r => r.id === BUILTIN_OTP_RULE_ID)}>
                <Button variant='secondary' onClick={restoreBuiltin}>
                    <i class='nf nf-fa-clock_rotate_left' />
                    <span>{t('Restore the built-in SSH authenticator rule')}</span>
                </Button>
            </Show>
        </div>
    </div>
}
