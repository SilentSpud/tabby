import { createSignal, For, onCleanup, Show, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { firstBy } from 'thenby'
import {
    Backend, Button, Checkbox, ComboInput, ConfigService, Dropdown, FileProvidersService, FullyDefined, HostAppService, Input, Label, List, ListItem, Nav, NativeSelect, NumberInput, NotificationsService,
    PartialProfile, PathInput, Platform, PlatformService, ProfileSettingsProps, ProfilesService, PromptModal, ModalService, SelectorService, Toggle, ToggleGroup, TranslateService,
    VaultService, buttonVariants, cn, useService, useSubscription, useTranslate, _,
} from 'tabby-core'
import {
    ColorSchemeSelector, InputProcessingSettings, LoginScriptsSettings, SecondaryVerificationService, parseOtpSecret, targetForProfile,
} from 'tabby-terminal'
import { PasswordStorageService } from '../services/passwordStorage.service'
import { ForwardedPortConfig, SSHAlgorithmType, SSHProfile } from '../api'
import { supportedAlgorithms } from '../algorithms'
import { preferredAlgorithmList, toggleAlgorithm } from '../algorithmPreferences'
import { SSHPortForwardingConfig } from './sshPortForwardingConfig.component'
import { resolveAgentSpec } from '../session/agentSpec'
import * as russh from '../russh'

/** $TERM values worth offering; the field still takes any other */
const TERMINAL_TYPES = [
    { value: 'xterm-256color', description: _('Default') },
    { value: 'xterm' },
    { value: 'xterm-color' },
    { value: 'tmux-256color' },
    { value: 'screen-256color' },
    { value: 'screen' },
    { value: 'linux' },
    { value: 'vt220' },
    { value: 'vt100' },
    { value: 'ansi' },
    { value: 'dumb' },
]

export type SSHConnectionMode = 'direct'|'proxyCommand'|'jumpHost'|'socksProxy'|'httpProxy'

const CONNECTION_MODE_TITLES: Record<SSHConnectionMode, string> = {
    direct: _('Direct'),
    proxyCommand: _('Proxy command'),
    jumpHost: _('Jump host'),
    socksProxy: _('SOCKS proxy'),
    httpProxy: _('HTTP proxy'),
}

/** Which connection mode a stored profile uses */
function connectionModeOf (options: SSHProfile['options']): SSHConnectionMode {
    if (options.proxyCommand) {
        return 'proxyCommand'
    } else if (options.jumpHost) {
        return 'jumpHost'
    } else if (options.socksProxyHost) {
        return 'socksProxy'
    } else if (options.httpProxyHost) {
        return 'httpProxy'
    }
    return 'direct'
}

/** Clears the settings of the connection modes that aren't selected (was `save()`) */
function applyConnectionMode (options: SSHProfile['options'], mode: SSHConnectionMode): void {
    if (mode !== 'jumpHost') {
        options.jumpHost = null
    }
    if (mode !== 'proxyCommand') {
        options.proxyCommand = null
    }
    if (mode !== 'socksProxy') {
        options.socksProxyHost = null
        options.socksProxyPort = null
        options.socksProxyUser = null
    }
    if (mode !== 'httpProxy') {
        options.httpProxyHost = null
        options.httpProxyPort = null
    }
}

type SSHOptions = FullyDefined<SSHProfile>['options']

/** Fingerprint and comment of a stored agent key line (`<algorithm> <base64> [comment]`) */
function describeAgentKey (line: string): { fingerprint: string, comment: string }|null {
    try {
        return { fingerprint: russh.parsePublicKey(line).fingerprint(), comment: line.trim().split(/\s+/).slice(2).join(' ') }
    } catch {
        return null
    }
}

/**
 * The SSH part of the profile editor
 * @hidden
 */
export function SSHProfileSettings (props: ProfileSettingsProps<SSHProfile>) {
    const t = useTranslate()
    const hostApp = useService(HostAppService)
    const profilesService = useService(ProfilesService)
    const passwordStorage = useService(PasswordStorageService)
    const modals = useService(ModalService)
    const fileProviders = useService(FileProvidersService)
    const platform = useService(PlatformService)
    const translate = useService(TranslateService)

    const options = () => props.profile.options
    const update = (fn: (o: SSHOptions) => void) => props.update(p => fn(p.options))
    const isWeb = hostApp.platform === Platform.Web

    const [connectionMode, setConnectionMode] = createSignal<SSHConnectionMode>(untrack(() => connectionModeOf(props.profile.options)))
    const [hasSavedPassword, setHasSavedPassword] = createSignal(false)
    const [hasOtpSecret, setHasOtpSecret] = createSignal(false)
    const vault = useService(VaultService)
    const notifications = useService(NotificationsService)
    const verification = useService(SecondaryVerificationService)
    const config = useService(ConfigService)
    const [configRevision, setConfigRevision] = createSignal(0)
    useSubscription(config.changed$, () => setConfigRevision(n => n + 1))
    const verificationRules = () => (configRevision(), verification.rulesForTarget(targetForProfile(props.profile)))
    const usesSavedOtpSecret = () => verificationRules().some(r => r.answer.kind === 'connection-otp')
    const [jumpHosts, setJumpHosts] = createSignal<PartialProfile<SSHProfile>[]>([])

    const getJumpHostLabel = (p: PartialProfile<SSHProfile>) =>
        p.group ? `${profilesService.resolveProfileGroupName(p.group)} / ${p.name}` : p.name

    const profileId = untrack(() => props.profile.id)
    profilesService.getProfiles({ includeBuiltin: false }).then(profiles => {
        // A quick connect profile has no host to tunnel through
        const hosts = profiles.filter(x => x.type === 'ssh' && !x.isQuickConnect && (!profileId || x.id !== profileId)) as PartialProfile<SSHProfile>[]
        hosts.sort(firstBy(x => getJumpHostLabel(x)))
        setJumpHosts(hosts)
    })

    untrack(() => {
        if (props.profile.options.user) {
            passwordStorage.loadPassword(props.profile).then(saved => {
                setHasSavedPassword(saved != null)
            }, e => console.error('Could not check for saved password', e))
            passwordStorage.loadOtpSecret(props.profile).then(saved => {
                setHasOtpSecret(saved != null)
            }, e => console.error('Could not check for an authenticator secret', e))
        }
    })

    onCleanup(props.onSave(() => {
        const mode = connectionMode()
        update(o => applyConnectionMode(o, mode))
    }))

    const confirmBlankPassword = async (): Promise<boolean> => (await platform.showMessageBox({
        type: 'warning',
        message: translate.instant(_('Save an empty password?')),
        detail: translate.instant(_('This only works if the server permits empty passwords. Tabby will offer it on every connection.')),
        buttons: [
            translate.instant(_('Save')),
            translate.instant(_('Cancel')),
        ],
        defaultId: 0,
        cancelId: 1,
    })).response === 0

    const setPassword = async () => {
        const result = await modals.open(PromptModal, {
            prompt: `Password for ${options().user}@${options().host}`,
            password: true,
        }).result.catch(() => null) as { value?: unknown }|null
        // Allow saving a blank password (servers with PermitEmptyPasswords),
        // but guard against a malformed modal result carrying no string value.
        if (typeof result?.value !== 'string') {
            return
        }
        // An empty field is far more often an accidental OK than a deliberate
        // blank password, and a stored blank is then offered - and rejected -
        // on every connection, so make the intent explicit.
        if (result.value === '' && !await confirmBlankPassword()) {
            return
        }
        await passwordStorage.savePassword(props.profile, result.value)
        setHasSavedPassword(true)
    }

    const clearSavedPassword = () => {
        setHasSavedPassword(false)
        passwordStorage.deletePassword(props.profile)
    }

    const setOtpSecret = async () => {
        const result = await modals.open(PromptModal, {
            prompt: translate.instant(_('Authenticator secret (base32) or otpauth:// URI for {user}@{host}'), options()),
            password: true,
        }).result.catch(() => null) as { value?: unknown }|null
        if (typeof result?.value !== 'string' || !result.value.trim()) {
            return
        }
        try {
            await passwordStorage.saveOtpSecret(props.profile, parseOtpSecret(result.value))
            setHasOtpSecret(true)
        } catch (e) {
            notifications.error(translate.instant(_('Could not save the authenticator secret')), String(e?.message ?? e))
        }
    }

    const clearOtpSecret = () => {
        setHasOtpSecret(false)
        passwordStorage.deleteOtpSecret(props.profile)
    }

    const addPrivateKey = async () => {
        const ref = await fileProviders.selectAndStoreFile(`private key for ${props.profile.name}`).catch(() => null)
        if (ref) {
            update(o => { o.privateKeys = [...o.privateKeys, ref] })
        }
    }

    const selector = useService(SelectorService)
    const backend = useService(Backend)
    const [loadingAgentKeys, setLoadingAgentKeys] = createSignal(false)
    const [agentKeyError, setAgentKeyError] = createSignal<string|null>(null)
    const selectedAgentKey = () => options().agentPublicKey ? describeAgentKey(options().agentPublicKey!) : null

    const chooseAgentKey = async () => {
        setLoadingAgentKeys(true)
        setAgentKeyError(null)
        try {
            let reason = translate.instant(_('No SSH agent was found'))
            const spec = await resolveAgentSpec({
                platform: hostApp.platform,
                config,
                backend,
                getEnvironment: () => backend.system.envVars(),
                report: message => { reason = message },
            })
            if (!spec) {
                setAgentKeyError(reason)
                return
            }
            const identities = await russh.listAgentIdentities(spec)
            if (!identities.length) {
                setAgentKeyError(translate.instant(_('The SSH agent has no keys')))
                return
            }
            const identity = await selector.show(translate.instant(_('Select an SSH agent key')), identities.map(i => ({
                name: i.comment || i.publicKey.algorithm(),
                description: `${i.publicKey.algorithm()} · ${i.publicKey.fingerprint()}`,
                icon: 'nf nf-fa-key',
                result: i,
            }))).catch(() => null)
            if (identity) {
                // The public key alone identifies it; the comment is kept for display
                const line = `${identity.publicKey.algorithm()} ${identity.publicKey.base64()} ${identity.comment}`.trim()
                update(o => { o.agentPublicKey = line })
            }
        } catch (e) {
            setAgentKeyError(`${translate.instant(_('Could not list the SSH agent keys'))}: ${e?.message ?? e}`)
        } finally {
            setLoadingAgentKeys(false)
        }
    }

    const clearAgentKey = () => {
        setAgentKeyError(null)
        update(o => {
            o.agentPublicKey = null
            o.agentIdentitiesOnly = false
        })
    }

    const removePrivateKey = (path: string) => update(o => { o.privateKeys = o.privateKeys.filter(x => x !== path) })

    const onForwardAdded = (fw: ForwardedPortConfig) => update(o => { o.forwardedPorts = [...o.forwardedPorts, { ...fw }] })
    const onForwardRemoved = (fw: ForwardedPortConfig) => update(o => {
        o.forwardedPorts = o.forwardedPorts.filter(x => !(x.type === fw.type && x.host === fw.host && x.port === fw.port &&
            x.targetAddress === fw.targetAddress && x.targetPort === fw.targetPort && x.description === fw.description))
    })

    const textInput = (key: keyof SSHOptions, placeholder?: string, inputClass?: string) => <Input
        class={inputClass}
        placeholder={placeholder}
        value={(options()[key] as string|null) ?? ''}
        onInput={e => {
            const value = e.currentTarget.value
            update(o => { (o as any)[key] = value })
        }}
    />
    const numberInput = (key: keyof SSHOptions, placeholder?: string, inputClass?: string) => <NumberInput
        class={inputClass}
        min={0}
        placeholder={placeholder}
        value={(options()[key] as number|null) ?? null}
        onChange={value => update(o => { (o as any)[key] = value })}
    />
    const toggleLine = (key: keyof SSHOptions, title: JSX.Element, description?: JSX.Element) => <div class='form-line'>
        <div class='header'>
            <div class='title'>{title}</div>
            <Show when={description}><div class='description'>{description}</div></Show>
        </div>
        <Toggle checked={!!options()[key]} onChange={v => update(o => { (o as any)[key] = v })} />
    </div>
    const formLine = (title: JSX.Element, control: JSX.Element) => <div class='form-line'>
        <div class='header'><div class='title'>{title}</div></div>
        {control}
    </div>

    const AUTH_METHODS: { value: SSHOptions['auth'], icon: string, label: string, web: boolean }[] = [
        { value: null, icon: 'nf nf-fa-lightbulb_o', label: _('Auto'), web: true },
        { value: 'password', icon: 'nf nf-fa-font', label: _('Password'), web: true },
        { value: 'publicKey', icon: 'nf nf-fa-key', label: _('Key'), web: true },
        { value: 'agent', icon: 'nf nf-fa-user_secret', label: _('Agent'), web: false },
        { value: 'keyboardInteractive', icon: 'nf nf-fa-keyboard_o', label: _('Interactive'), web: true },
    ]

    const ALGORITHM_SECTIONS: { type: SSHAlgorithmType, title: string }[] = [
        { type: SSHAlgorithmType.CIPHER, title: _('Ciphers') },
        { type: SSHAlgorithmType.KEX, title: _('Key exchange') },
        { type: SSHAlgorithmType.HMAC, title: 'HMAC' },
        { type: SSHAlgorithmType.HOSTKEY, title: _('Host key') },
        { type: SSHAlgorithmType.COMPRESSION, title: 'Compression' },
    ]

    const connectionModeItem = (mode: SSHConnectionMode, description?: string) =>
        <Dropdown.Item onSelect={() => {
            if (mode !== connectionMode()) {
                setConnectionMode(mode)
                props.markChanged()
            }
        }}>
            <div>
                <div>{t(CONNECTION_MODE_TITLES[mode])}</div>
                <Show when={description}><div class='tw:text-muted-foreground'>{t(description!)}</div></Show>
            </div>
        </Dropdown.Item>

    return <div class='ssh-profile-settings'>
        <Nav defaultValue='general'>
            <Nav.List>
                <Nav.Link value='general'>{t('General')}</Nav.Link>
                <Show when={!isWeb}>
                    <Nav.Link value='ports'>{t('Ports')}</Nav.Link>
                </Show>
                <Nav.Link value='advanced'>{t('Advanced')}</Nav.Link>
                <Nav.Link value='ciphers'>{t('Ciphers')}</Nav.Link>
                <Nav.Link value='colors'>{t('Colors')}</Nav.Link>
                <Nav.Link value='login-scripts'>{t('Login scripts')}</Nav.Link>
                <Nav.Link value='input'>{t('Input')}</Nav.Link>
            </Nav.List>

            <Nav.Content value='general'>
                <div class='tw:mt-4 tw:flex tw:w-full'>
                    <div class='tw:mb-4 tw:me-2'>
                        <Label class='tw:mb-1.5 tw:block'>{t('Connection')}</Label>
                        <Dropdown>
                            <Dropdown.Toggle class={cn(buttonVariants({ variant: 'secondary' }), 'connection-mode')} caret>
                                {t(CONNECTION_MODE_TITLES[connectionMode()])}
                            </Dropdown.Toggle>
                            <Dropdown.Menu>
                                {connectionModeItem('direct')}
                                <Show when={!isWeb}>
                                    {connectionModeItem('proxyCommand', _('Command\'s stdin/stdout is used instead of a network connection'))}
                                </Show>
                                {connectionModeItem('jumpHost', _('Connect to a different host first and use it as a proxy'))}
                                {connectionModeItem('socksProxy', _('Connect through a proxy server'))}
                                {connectionModeItem('httpProxy', _('Using CONNECT method'))}
                            </Dropdown.Menu>
                        </Dropdown>
                    </div>

                    <div class='tw:mb-4 tw:me-2 tw:w-full'>
                        <Label class='tw:mb-1.5 tw:block'>{t('Host')}</Label>
                        <Show when={!props.profile.isQuickConnect} fallback={
                            <Input disabled placeholder={t('Asked for when the profile is opened')} />
                        }>
                            {textInput('host')}
                        </Show>
                    </div>
                    <div class='tw:mb-4'>
                        <Label class='tw:mb-1.5 tw:block'>{t('Port')}</Label>
                        {numberInput('port', '22')}
                    </div>
                </div>

                <Show when={connectionMode() === 'proxyCommand'}>
                    <div class='tw:mb-4'>
                        <Label class='tw:mb-1.5 tw:block'>{t('Proxy command')}</Label>
                        {textInput('proxyCommand')}
                        <div class='tw:mt-1 tw:text-sm tw:text-muted-foreground'>{t('Supports %h (host), %p (port), %r (user) and %% (a literal %).')}</div>
                    </div>
                </Show>

                <Show when={connectionMode() === 'jumpHost'}>
                    <div class='tw:mb-4'>
                        <Label class='tw:mb-1.5 tw:block'>{t('Jump host')}</Label>
                        <NativeSelect onChange={e => {
                            const index = e.currentTarget.selectedIndex
                            const id = index === 0 ? null : jumpHosts()[index - 1]?.id ?? null
                            update(o => { o.jumpHost = id })
                        }}>
                            <option selected={!options().jumpHost}>{t('Select')}</option>
                            <For each={jumpHosts()}>{x =>
                                <option selected={options().jumpHost === x.id}>{getJumpHostLabel(x)}</option>
                            }</For>
                        </NativeSelect>
                    </div>
                </Show>

                <Show when={connectionMode() === 'socksProxy'}>
                    <div class='tw:flex tw:w-full'>
                        <div class='tw:mb-4 tw:me-2 tw:w-full'>
                            <Label class='tw:mb-1.5 tw:block'>{t('SOCKS proxy host')}</Label>
                            {textInput('socksProxyHost')}
                        </div>
                        <div class='tw:mb-4'>
                            <Label class='tw:mb-1.5 tw:block'>{t('SOCKS proxy port')}</Label>
                            {numberInput('socksProxyPort', '5000')}
                        </div>
                    </div>
                    <div class='tw:mb-4'>
                        <Label class='tw:mb-1.5 tw:block'>{t('SOCKS proxy username')}</Label>
                        {textInput('socksProxyUser', t('None'))}
                        <div class='tw:mt-1 tw:text-xs tw:text-muted-foreground'>{t('The password is asked for when connecting and can be saved in the keychain or vault')}</div>
                    </div>
                </Show>

                <Show when={connectionMode() === 'httpProxy'}>
                    <div class='tw:flex tw:w-full'>
                        <div class='tw:mb-4 tw:me-2 tw:w-full'>
                            <Label class='tw:mb-1.5 tw:block'>{t('HTTP proxy host')}</Label>
                            {textInput('httpProxyHost')}
                        </div>
                        <div class='tw:mb-4'>
                            <Label class='tw:mb-1.5 tw:block'>{t('HTTP proxy port')}</Label>
                            {numberInput('httpProxyPort', '5000')}
                        </div>
                    </div>
                </Show>

                {toggleLine('proxyOnly', t('Tunnels only'), isWeb
                    ? t('Connect without a terminal, to serve as a jump host; the connection shows in the sidebar instead of a tab')
                    : t('Connect without a terminal, for the port forwards, SOCKS proxy and as a jump host; the connection shows in the sidebar instead of a tab'))}

                <div class='tw:mb-4'>
                    <Label class='tw:mb-1.5 tw:block'>{t('Username')}</Label>
                    {textInput('user', t('Ask every time'))}
                </div>

                <div class='tw:mb-4'>
                    <Label class='tw:mb-1.5 tw:block'>{t('Authentication method')}</Label>
                    <ToggleGroup
                        class='ssh-auth-method tw:flex tw:w-full tw:[&>*]:flex-1'
                        value={options().auth ?? null}
                        options={AUTH_METHODS.filter(m => m.web || !isWeb).map(m => ({
                            value: m.value,
                            label: <><i class={cn(m.icon, 'tw:me-1.5')} /><span>{t(m.label)}</span></>,
                        }))}
                        onChange={value => update(o => { o.auth = value })}
                    />
                </div>

                <Show when={options().user && (!options().auth || options().auth === 'password')}>
                    <div class='form-line'>
                        <div class='header'>
                            <div class='title'>{t('Password')}</div>
                            <Show when={hasSavedPassword()} fallback={<div class='description'>{t('Save a password in the keychain')}</div>}>
                                <div class='description'>{t('There is a saved password for this connection')}</div>
                            </Show>
                        </div>
                        <Show when={hasSavedPassword()} fallback={
                            <Button variant='success' class='tw:ms-6' onClick={setPassword}>
                                <i class='nf nf-fa-key' />
                                <span>{t('Set password')}</span>
                            </Button>
                        }>
                            <Button variant='destructive' class='tw:ms-6' onClick={clearSavedPassword}>
                                <i class='nf nf-fa-trash_can' />
                                <span>{t('Forget')}</span>
                            </Button>
                        </Show>
                    </div>
                </Show>

                <Show when={options().user && options().auth !== 'publicKey' && options().auth !== 'agent'}>
                    <div class='form-line'>
                        <div class='header'>
                            <div class='title'>{t('One-time codes')}</div>
                            <Show when={vault.isEnabled()} fallback={<div class='description'>{t('Enable the vault to store an authenticator secret')}</div>}>
                                <Show when={hasOtpSecret()} fallback={<div class='description'>{t('Store an authenticator (TOTP) secret in the vault to answer one-time code prompts')}</div>}>
                                    <Show when={usesSavedOtpSecret()} fallback={<div class='description tw:text-warning'>{t('No enabled secondary verification rule answers with this secret')}</div>}>
                                        <div class='description'>{t('One-time code prompts are answered from the vault')}</div>
                                    </Show>
                                </Show>
                                <div class='description'>
                                    <Show when={verificationRules().length} fallback={t('No secondary verification rule applies to this profile')}>
                                        {t('Secondary verification rules for this profile: {rules}', { rules: verificationRules().map(r => verification.displayName(r)).join(', ') })}
                                    </Show>
                                </div>
                            </Show>
                        </div>
                        <Show when={vault.isEnabled()}>
                            <Show when={hasOtpSecret()} fallback={
                                <Button variant='success' class='tw:ms-6' onClick={setOtpSecret}>
                                    <i class='nf nf-fa-clock' />
                                    <span>{t('Set secret')}</span>
                                </Button>
                            }>
                                <Button variant='destructive' class='tw:ms-6' onClick={clearOtpSecret}>
                                    <i class='nf nf-fa-trash_can' />
                                    <span>{t('Forget')}</span>
                                </Button>
                            </Show>
                        </Show>
                    </div>
                </Show>

                <Show when={!isWeb && options().auth === 'agent'}>
                    <div class='tw:mb-4'>
                        <Label class='tw:mb-1.5 tw:block'>{t('Agent key')}</Label>
                        <Show when={options().agentPublicKey}>
                            <List class='tw:mb-2'>
                                <ListItem class='tw:p-1 tw:ps-4'>
                                    <i class='nf nf-fa-key' />
                                    <div class='tw:me-auto tw:min-w-0 tw:truncate' title={options().agentPublicKey ?? ''}>
                                        {selectedAgentKey() ? [selectedAgentKey()!.comment, selectedAgentKey()!.fingerprint].filter(x => x).join(' · ') : t('Invalid public key')}
                                    </div>
                                    <Button variant='ghost' size='icon' aria-label={t('Remove')} onClick={clearAgentKey}>
                                        <i class='nf nf-fa-trash' />
                                    </Button>
                                </ListItem>
                            </List>
                        </Show>
                        <Button variant='secondary' onClick={chooseAgentKey} disabled={loadingAgentKeys()}>
                            <i class='nf nf-fa-user_secret' />
                            <span>{t('Choose from agent')}</span>
                        </Button>
                        <Show when={agentKeyError()}>
                            <div class='tw:mt-2 tw:text-destructive'>{agentKeyError()}</div>
                        </Show>
                    </div>
                    <Show when={options().agentPublicKey}>
                        {toggleLine('agentIdentitiesOnly', t('Use only this key'), t('Never offer the agent\'s other keys, for servers that limit authentication attempts'))}
                    </Show>
                </Show>

                <Show when={!options().auth || options().auth === 'publicKey'}>
                    <div class='tw:mb-4'>
                        <Label class='tw:mb-1.5 tw:block'>{t('Private keys')}</Label>
                        <Show when={options().privateKeys?.length}>
                            <List class='tw:mb-2'>
                                <For each={options().privateKeys}>{path =>
                                    <ListItem class='tw:p-1 tw:ps-4'>
                                        <i class='nf nf-fa-key' />
                                        <div class='tw:me-auto tw:min-w-0 tw:truncate' title={path}>{path}</div>
                                        <Button variant='ghost' size='icon' aria-label={t('Remove')} onClick={() => removePrivateKey(path)}>
                                            <i class='nf nf-fa-trash' />
                                        </Button>
                                    </ListItem>
                                }</For>
                            </List>
                        </Show>
                        <Button variant='secondary' onClick={addPrivateKey}>
                            <i class='nf nf-fa-folder_open' />
                            <span>{t('Add a private key')}</span>
                        </Button>
                    </div>
                </Show>
            </Nav.Content>

            <Show when={!isWeb}>
                <Nav.Content value='ports'>
                    <SSHPortForwardingConfig
                        model={options().forwardedPorts ?? []}
                        onForwardAdded={onForwardAdded}
                        onForwardRemoved={onForwardRemoved}
                    />
                </Nav.Content>
            </Show>

            <Nav.Content value='advanced'>
                <Show when={!isWeb}>
                    {toggleLine('mosh', t('Use mosh'), t('Log in over SSH to start mosh-server, then connect with the local mosh-client over UDP'))}
                    <Show when={options().mosh}>
                        <div class='form-line'>
                            <div class='header'>
                                <div class='title'>{t('mosh-server command')}</div>
                                <div class='description'>{t('Run on the remote host; set a full path if mosh-server is not in the PATH of non-interactive shells')}</div>
                            </div>
                            {textInput('moshServer', 'mosh-server', 'tw:w-1/3')}
                        </div>
                        <div class='form-line'>
                            <div class='header'>
                                <div class='title'>{t('mosh-client path')}</div>
                                <div class='description'>{t('Leave empty to look for mosh-client in PATH')}</div>
                            </div>
                            <PathInput
                                mode='file'
                                class='tw:w-1/3'
                                placeholder='mosh-client'
                                aria-label={t('mosh-client path')}
                                value={options().moshClient}
                                onInput={value => update(o => { o.moshClient = value })}
                            />
                        </div>
                    </Show>
                    {toggleLine('x11', t('X11 forwarding'))}
                    {toggleLine('agentForward', t('Agent forwarding'), t('The server can use every key in the agent, not only the one picked for login'))}
                </Show>
                {toggleLine('skipBanner', t('Skip MoTD/banner'), t('Will prevent the SSH greeting from showing up'))}
                {toggleLine('reuseSession', t('Reuse session for multiple tabs'), 'Multiplex multiple shells through the same connection')}
                {toggleLine('rememberCwd', t('Remember current directory'), t('Duplicated and restored tabs will start in the last working directory, if the remote shell is set up to report it (see the "Shell working directory reporting" wiki page)'))}
                <div class='form-line'>
                    <div class='header'>
                        <div class='title'>{t('Terminal type')}</div>
                        <div class='description'>{t('Value of $TERM reported to the remote host (e.g. xterm-256color, vt100)')}</div>
                    </div>
                    <ComboInput
                        class='tw:w-1/3'
                        placeholder='xterm-256color'
                        aria-label={t('Terminal type')}
                        toggleLabel={t('Common terminal types')}
                        options={TERMINAL_TYPES.map(o => ({ ...o, description: o.description && t(o.description) }))}
                        value={options().term ?? ''}
                        onChange={value => update(o => { o.term = value })}
                    />
                </div>
                <div class='form-line'>
                    <div class='header'>
                        <div class='title'>{t('Remote command')}</div>
                        <div class='description'>{t('Run this command on the remote host instead of the login shell (same as RemoteCommand in ssh_config)')}</div>
                    </div>
                    {textInput('remoteCommand', 'tmux new -A -s main', 'tw:w-1/3')}
                </div>
                <div class='form-line'>
                    <div class='header'>
                        <div class='title'>{t('SFTP server command')}</div>
                        <div class='description'>{t('Run this command to start SFTP when the server\'s sftp subsystem is broken; leave empty to use the subsystem')}</div>
                    </div>
                    {textInput('sftpServerCommand', '/usr/lib/openssh/sftp-server', 'tw:w-1/3')}
                </div>
                {formLine(t('Keep Alive Interval (Milliseconds)'), numberInput('keepaliveInterval', '0', 'tw:w-1/3'))}
                {formLine(t('Max Keep Alive Count'), numberInput('keepaliveCountMax', '3', 'tw:w-1/3'))}
                {formLine(t('Ready Timeout (Milliseconds)'), numberInput('readyTimeout', '20000', 'tw:w-1/3'))}
            </Nav.Content>

            <Nav.Content value='ciphers'>
                <For each={ALGORITHM_SECTIONS}>{section =>
                    <div class='form-line tw:items-start'>
                        <div class='header'>
                            <div class='title'>{t(section.title)}</div>
                        </div>
                        <div class='tw:w-3/4'>
                            <For each={supportedAlgorithms[section.type]}>{alg =>
                                <div>
                                    <Checkbox
                                        text={alg}
                                        checked={(options().algorithms?.[section.type] ?? []).includes(alg)}
                                        onChange={v => update(o => {
                                            o.algorithms[section.type] = toggleAlgorithm(preferredAlgorithmList(section.type, o.algorithms[section.type] ?? []), section.type, alg, v)
                                        })}
                                    />
                                </div>
                            }</For>
                        </div>
                    </div>
                }</For>
            </Nav.Content>

            <Nav.Content value='colors'>
                <ColorSchemeSelector
                    value={props.profile.terminalColorScheme}
                    onChange={scheme => props.update(p => { p.terminalColorScheme = (scheme ?? null) as any })}
                />
            </Nav.Content>

            <Nav.Content value='login-scripts'>
                <LoginScriptsSettings options={options()} update={fn => update(o => fn(o))} />
            </Nav.Content>

            <Nav.Content value='input'>
                <InputProcessingSettings options={options().input} update={fn => update(o => fn(o.input))} />
            </Nav.Content>
        </Nav>
    </div>
}

/** @deprecated Angular-era name */
export const SSHProfileSettingsComponent = SSHProfileSettings
