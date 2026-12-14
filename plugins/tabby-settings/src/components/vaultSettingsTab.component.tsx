import { For, Show, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import {
    BackendError, Button, Card, ConfigService, Dropdown, ModalService, NotificationsService, PlatformService, PromptModal, Toggle,
    TranslateService, VaultService, VAULT_SECRET_TYPE_FILE, base64ToBytes, buttonVariants, bytesToBase64, useService, useSubscription,
    useTranslate, type PromptResult, type Vault, type VaultBiometricStatus, type VaultFileSecret, type VaultSecret,
} from 'tabby-core'
import { SetVaultPassphraseModal } from './setVaultPassphraseModal.component'
import { ShowSecretModal } from './showSecretModal.component'
import { FormLine, SearchField, SettingsHeading } from './settingsForm'

/** Human-readable name of a vault secret */
function getSecretLabel (translate: TranslateService, secret: VaultSecret): string {
    const key = secret.key as any
    if (secret.type === 'ssh:password') {
        return translate.instant('SSH password for {user}@{host}:{port}', key)
    }
    if (secret.type === 'ssh:socks-password') {
        return translate.instant('SOCKS proxy password for {user}@{host}:{port}', key)
    }
    if (secret.type === 'ssh:otp') {
        return translate.instant('Authenticator secret for {user}@{host}:{port}', key)
    }
    if (secret.type === 'sudo:password') {
        return translate.instant('sudo password for {user} on {host}', key)
    }
    if (secret.type === 'ssh:key-passphrase') {
        return translate.instant('Passphrase for a private key with hash {hash}...', { hash: key.hash.substring(0, 8) })
    }
    if (secret.type === VAULT_SECRET_TYPE_FILE) {
        return translate.instant('File: {description}', key)
    }
    // A plugin's secret: listed by the description its key carries, when it has one
    if (typeof key.description === 'string' && key.description) {
        return key.description
    }
    return translate.instant('Unknown secret of type {type} for {key}', { type: secret.type, key: JSON.stringify(secret.key) })
}

/** "Vault" settings page (was `VaultSettingsTabComponent`) */
export function VaultSettingsTab (): JSX.Element {
    const t = useTranslate()
    const vault = useService(VaultService)
    const config = useService(ConfigService)
    const platform = useService(PlatformService)
    const modals = useService(ModalService)
    const translate = useService(TranslateService)
    const notifications = useService(NotificationsService)

    const [contents, setContents] = createSignal<Vault|null>(null)
    const [searchTerm, setSearchTerm] = createSignal('')
    // VaultService state is not reactive: re-read it when the vault or the config changes
    const [revision, setRevision] = createSignal(0)
    const bump = () => setRevision(revision() + 1)
    useSubscription(vault.contentChanged$, bump)
    useSubscription(config.changed$, bump)
    const enabled = () => (revision(), vault.isEnabled())

    const [biometric, setBiometric] = createSignal<VaultBiometricStatus|null>(null)
    const refreshBiometric = async () => setBiometric(await vault.biometricStatus())
    refreshBiometric()
    useSubscription(vault.contentChanged$, () => { refreshBiometric() })

    const label = (secret: VaultSecret) => getSecretLabel(translate, secret)
    const filteredSecrets = () => {
        const term = searchTerm().toLowerCase()
        return contents()?.secrets.filter(secret => label(secret).toLowerCase().includes(term)) ?? []
    }

    const loadVault = async () => {
        setContents(await vault.load())
    }
    if (vault.isOpen()) {
        loadVault()
    }

    const askPassphrase = () => modals.open<Record<string, never>, string|null>(SetVaultPassphraseModal, {}).result.catch(() => null)

    const enableVault = async () => {
        const passphrase = await askPassphrase()
        if (passphrase) {
            await vault.setEnabled(true, passphrase)
            setContents(await vault.load(passphrase))
            bump()
        }
    }

    const disableVault = async () => {
        if ((await platform.showMessageBox({
            type: 'warning',
            message: translate.instant('Delete vault contents?'),
            buttons: [translate.instant('Delete'), translate.instant('Keep')],
            defaultId: 1,
            cancelId: 1,
        })).response === 0) {
            await vault.setEnabled(false)
            setContents(null)
            bump()
        }
    }

    const changePassphrase = async () => {
        let current = contents()
        if (!current) {
            current = await vault.load()
            setContents(current)
        }
        if (!current) {
            return
        }
        const passphrase = await askPassphrase()
        if (passphrase) {
            await vault.save(current, passphrase)
        }
    }

    const toggleConfigEncrypted = async () => {
        config.store.encrypted = !config.store.encrypted
        try {
            await config.save()
        } catch (e) {
            config.store.encrypted = !config.store.encrypted
            throw e
        }
    }

    const biometricTitle = () => biometric()?.method === 'touch-id' ? t('Unlock with Touch ID') : t('Unlock with Windows Hello')

    const toggleBiometric = async () => {
        if (biometric()?.enrolled) {
            await vault.disableBiometric()
            await refreshBiometric()
            return
        }
        // Always typed here, even with the vault open: enrolling stores this passphrase
        const result = await modals.open<any, PromptResult|null>(PromptModal, {
            prompt: translate.instant('Master passphrase'),
            password: true,
        }).result.catch(() => null)
        if (result?.value) {
            try {
                await vault.enrollBiometric(result.value)
            } catch (error) {
                const e = BackendError.from(error)
                if (e.kind === 'bad_decrypt') {
                    notifications.error(translate.instant('Incorrect passphrase'))
                } else if (e.kind !== 'cancelled') {
                    notifications.error(translate.instant('Could not set up biometric unlock'), e.message)
                }
            }
        }
        await refreshBiometric()
    }

    const showSecret = (secret: VaultSecret) => {
        modals.open(ShowSecretModal, { title: label(secret), secret })
    }

    const removeSecret = (secret: VaultSecret) => {
        const current = contents()
        if (!current) {
            return
        }
        setContents({ ...current, secrets: current.secrets.filter(x => x !== secret) })
        vault.removeSecret(secret.type, secret.key)
    }

    const replaceFileContent = async (secret: VaultFileSecret) => {
        const transfers = await platform.startUpload()
        if (!transfers.length) {
            return
        }
        await vault.updateSecret(secret, {
            ...secret,
            value: bytesToBase64(await transfers[0].readAll()),
        })
        loadVault()
    }

    const renameFile = async (secret: VaultFileSecret) => {
        const result = await modals.open<any, PromptResult|null>(PromptModal, {
            prompt: translate.instant('New name'),
            value: secret.key.description,
        }).result.catch(() => null)
        const description = result?.value
        if (!description) {
            return
        }
        await vault.updateSecret(secret, { ...secret, key: { ...secret.key, description } })
        loadVault()
    }

    const exportFile = async (secret: VaultFileSecret) => {
        vault.forgetPassphrase()
        const full = await vault.getSecret(secret.type, secret.key) as VaultFileSecret|null
        if (!full) {
            return
        }
        const content = base64ToBytes(full.value)
        const download = await platform.startDownload(full.key.description, 0o600, content.length)
        if (download) {
            await download.write(content)
            download.close()
        }
    }

    return <div class='content-box vault-settings-tab'>
        <Show when={enabled()} fallback={
            <div class='tw:text-center'>
                <i class='nf nf-fa-key nf-3x tw:m-4' />
                <SettingsHeading class='tw:m-4'>{t('Vault is not configured')}</SettingsHeading>
                <div class='tw:m-4'>{t('Vault is an always-encrypted container for secrets such as SSH passwords and private key passphrases.')}</div>
                <Button class='tw:m-2' onClick={enableVault}>{t('Set master passphrase')}</Button>
            </div>
        }>
            <div class='tw:flex tw:items-center tw:mb-4'>
                <SettingsHeading class='tw:m-0'>{t('Vault')}</SettingsHeading>
                <div class='tw:flex tw:ms-auto'>
                    <Dropdown placement='bottom-end'>
                        <Dropdown.Toggle class={buttonVariants({ variant: 'secondary' })} caret>{t('Options')}</Dropdown.Toggle>
                        <Dropdown.Menu>
                            <Dropdown.Item onSelect={changePassphrase}>
                                <i class='nf nf-fw nf-fa-key' />
                                <span>{t('Change the master passphrase')}</span>
                            </Dropdown.Item>
                            <Dropdown.Item onSelect={disableVault}>
                                <i class='nf nf-fw nf-fa-circle_radiation' />
                                <span>{t('Erase the Vault')}</span>
                            </Dropdown.Item>
                        </Dropdown.Menu>
                    </Dropdown>
                </div>
            </div>

            <Show when={contents()} fallback={
                <div class='tw:text-center'>
                    <i class='nf nf-fa-key nf-3x' />
                    <SettingsHeading class='tw:m-4'>{t('Vault is locked')}</SettingsHeading>
                    <Button class='tw:m-2' onClick={loadVault}>{t('Show vault contents')}</Button>
                </div>
            }>{vaultContents => <>
                <SearchField class='tw:mb-6' placeholder={t('Filter')} value={searchTerm()} onInput={setSearchTerm} />

                <Show when={!vaultContents().secrets.length}>
                    <div class='tw:text-center'>
                        <i class='nf nf-md-set_none nf-3x' />
                        <SettingsHeading class='tw:m-4'>{t('Vault is empty')}</SettingsHeading>
                    </div>
                </Show>

                <Show when={filteredSecrets().length}>
                <Card class='tw:flex tw:flex-col tw:p-1.5'>
                    <For each={filteredSecrets()}>{secret =>
                        <div class='tw:flex tw:items-center tw:gap-3 tw:h-9 tw:ps-3 tw:rounded-md tw:hover:bg-accent'>
                            <i class='nf nf-fa-key' />
                            <div class='tw:me-auto'>{label(secret)}</div>
                            <div class='hover-reveal'>
                                <Dropdown placement='bottom-end'>
                                    <Dropdown.Toggle class={buttonVariants({ variant: 'ghost', size: 'icon' })} aria-label={t('Options')}>
                                        <i class='nf nf-fa-ellipsis_vertical' />
                                    </Dropdown.Toggle>
                                    <Dropdown.Menu>
                                        <Dropdown.Item onSelect={() => showSecret(secret)}>
                                            <i class='nf nf-fw nf-fa-eye' />
                                            <span>{t('Show')}</span>
                                        </Dropdown.Item>
                                        <Show when={secret.type === VAULT_SECRET_TYPE_FILE}>
                                            <Dropdown.Item onSelect={() => renameFile(secret as VaultFileSecret)}>
                                                <i class='nf nf-fw nf-fa-pencil' />
                                                <span>{t('Rename')}</span>
                                            </Dropdown.Item>
                                            <Dropdown.Item onSelect={() => replaceFileContent(secret as VaultFileSecret)}>
                                                <i class='nf nf-fw nf-fa-file_import' />
                                                <span>{t('Replace')}</span>
                                            </Dropdown.Item>
                                            <Dropdown.Item onSelect={() => exportFile(secret as VaultFileSecret)}>
                                                <i class='nf nf-fw nf-fa-file_export' />
                                                <span>{t('Export')}</span>
                                            </Dropdown.Item>
                                        </Show>
                                        <Dropdown.Item onSelect={() => removeSecret(secret)}>
                                            <i class='nf nf-fw nf-fa-trash' />
                                            <span>{t('Delete')}</span>
                                        </Dropdown.Item>
                                    </Dropdown.Menu>
                                </Dropdown>
                            </div>
                        </div>
                    }</For>
                </Card>
                </Show>

                <SettingsHeading class='tw:mt-12'>{t('Options')}</SettingsHeading>
                <FormLine title={t('Encrypt config file')} description={t('Puts all of Tabby\'s configuration into the vault')}>
                    <Toggle checked={!!config.store.encrypted} onChange={() => toggleConfigEncrypted()} />
                </FormLine>
                <Show when={biometric()?.method}>
                    <FormLine
                        title={biometricTitle()}
                        description={t('The system releases the master passphrase only after its own check; the passphrase keeps working. Changing the passphrase turns this off.')}
                    >
                        <Toggle checked={!!biometric()?.enrolled} onChange={() => toggleBiometric()} />
                    </FormLine>
                </Show>
            </>}</Show>
        </Show>
    </div>
}
