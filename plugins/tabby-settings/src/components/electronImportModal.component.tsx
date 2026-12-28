import * as yaml from 'js-yaml'
import { createSignal, For, Show, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import {
    Alert, Backend, Badge, Button, Checkbox, ConfigService, Injector, ModalBody, ModalFooter, ModalHeader, ModalService, ModalTitle,
    NotificationsService, TranslateService, VaultService, _, type Vault, fontAwesomeToNerdFont, loadNerdFontGlyphs, serializeConfig, useActiveModal, useTranslate,
} from 'tabby-core'
import {
    GENERAL_SECTION, applyElectronImport, convertElectronIcons, describeElectronConfig, parseElectronConfig, type ElectronConfig, type ImportSelection,
} from '../electronImport'

const SECTION_LABELS: Record<string, string> = {
    [GENERAL_SECTION]: _('General'),
    appearance: _('Appearance'),
    terminal: _('Terminal'),
    hotkeys: _('Hotkeys'),
    ssh: 'SSH',
    serial: _('Serial'),
    telnet: 'Telnet',
    vault: _('Vault'),
    profileDefaults: _('Profile defaults'),
    configSync: _('Config sync'),
    clickableLinks: _('Clickable links'),
    accessibility: _('Accessibility'),
    hacks: _('Hacks'),
}

export interface ElectronImportModalProps {
    source: ElectronConfig
    /** This config has a vault, which importing one would replace */
    hasVault: boolean
    /** This config is encrypted with its vault, so the imported secrets are added to it instead */
    mergesVault?: boolean
}

/** Lists what upstream Tabby's config holds; closes with the selection, or `null` */
export function ElectronImportModal (props: ElectronImportModalProps): JSX.Element {
    const t = useTranslate()
    const modal = useActiveModal<ImportSelection|null>()
    // Read once: the dialog shows a snapshot of the old config
    const source = untrack(() => props.source)
    const [profiles, setProfiles] = createSignal(new Set(source.profiles.map(p => p.index)))
    const [sections, setSections] = createSignal(new Set(
        source.sections.map(s => s.key).filter(k => k !== 'vault' || !untrack(() => props.hasVault)),
    ))

    const folders = () => {
        const byName = new Map<string, typeof source.profiles>()
        for (const p of source.profiles) {
            byName.set(p.groupName, [...byName.get(p.groupName) ?? [], p])
        }
        return [...byName.entries()].sort(([a], [b]) => a ? b ? a.localeCompare(b) : -1 : 1)
    }
    const toggle = <T,>(set: Set<T>, items: T[], on: boolean) => {
        const next = new Set(set)
        for (const item of items) {
            if (on) {
                next.add(item)
            } else {
                next.delete(item)
            }
        }
        return next
    }
    const allChosen = (indices: number[]) => indices.every(i => profiles().has(i))
    const nothing = () => !profiles().size && !sections().size

    return <>
        <ModalHeader>
            <ModalTitle>{t('Import from Tabby (Electron)')}</ModalTitle>
        </ModalHeader>
        <ModalBody class='tw:flex tw:flex-col tw:gap-4'>
            <div class='tw:text-sm tw:text-muted-foreground'>
                {t('Your settings from the Electron version of Tabby were found. Choose what to copy into this one; nothing changes in the old app.')}
            </div>

            <Show when={source.profiles.length}>
                <section class='tw:flex tw:flex-col tw:gap-1'>
                    <Checkbox
                        class='tw:font-medium'
                        checked={allChosen(source.profiles.map(p => p.index))}
                        onChange={on => setProfiles(toggle(profiles(), source.profiles.map(p => p.index), on))}
                        text={t('Profiles ({count})', { count: source.profiles.length })}
                    />
                    <div class='tw:max-h-72 tw:overflow-y-auto tw:rounded-md tw:border tw:border-solid tw:border-border tw:p-2 tw:ps-4'>
                        <For each={folders()}>{([name, items]) => <div class='tw:mb-1'>
                            <Checkbox
                                checked={allChosen(items.map(p => p.index))}
                                onChange={on => setProfiles(toggle(profiles(), items.map(p => p.index), on))}
                                text={<span class='tw:text-muted-foreground'>{name || t('Ungrouped')}</span>}
                            />
                            <div class='tw:flex tw:flex-col tw:gap-1 tw:ps-6 tw:pt-1'>
                                <For each={items}>{p => <Checkbox
                                    checked={profiles().has(p.index)}
                                    onChange={on => setProfiles(toggle(profiles(), [p.index], on))}
                                    text={<span class='tw:flex tw:items-center tw:gap-2'>
                                        {p.name}
                                        <Show when={p.type}><Badge variant='secondary'>{p.type}</Badge></Show>
                                    </span>}
                                />}</For>
                            </div>
                        </div>}</For>
                    </div>
                </section>
            </Show>

            <Show when={source.sections.length}>
                <section class='tw:flex tw:flex-col tw:gap-1'>
                    <div class='tw:font-medium tw:text-sm'>{t('Settings')}</div>
                    <div class='tw:grid tw:grid-cols-2 tw:gap-x-4 tw:gap-y-1'>
                        <For each={source.sections}>{s => <Checkbox
                            checked={sections().has(s.key)}
                            onChange={on => setSections(toggle(sections(), [s.key], on))}
                            text={SECTION_LABELS[s.key] ? t(SECTION_LABELS[s.key]) : s.key}
                        />}</For>
                    </div>
                    <Show when={props.hasVault && sections().has('vault')}>
                        <Alert variant='warning' class='tw:mt-2'>
                            {props.mergesVault
                                ? t('The secrets in the imported vault are added to this one, replacing any for the same thing.')
                                : t('Importing the vault replaces this one, and the secrets in it.')}
                        </Alert>
                    </Show>
                </section>
            </Show>
        </ModalBody>
        <ModalFooter>
            <Button disabled={nothing()} onClick={() => modal.close({ profiles: profiles(), sections: sections() })}>
                {t('Import')}
            </Button>
            <Button variant='outline' onClick={() => modal.close(null)}>{t('Not now')}</Button>
        </ModalFooter>
    </>
}

/**
 * Reads upstream Tabby's config, lets the user pick what to bring over and merges it in.
 * `startup` is the one-time offer: silent when there is nothing, and remembered once answered.
 */
export async function importElectronConfig (injector: Injector, startup = false): Promise<void> {
    const config = injector.get(ConfigService)
    const notifications = injector.get(NotificationsService)
    const translate = injector.get(TranslateService)
    const t = (key: string, params?: Record<string, unknown>) => translate.instant(key, params)
    const markOffered = async () => {
        if (startup && !config.store.electronImportOffered) {
            config.store.electronImportOffered = true
            await config.save()
        }
    }

    const text = await injector.get(Backend).config.readElectron?.().catch(() => null) ?? null
    if (!text) {
        if (!startup) {
            notifications.info(t('No config from the Electron version of Tabby was found'))
        }
        return
    }

    const vaults = injector.get(VaultService)
    let store: Record<string, any>
    let oldVault: Vault|null = null
    try {
        store = parseElectronConfig(text)
        if (store.encrypted) {
            // The whole config sits in its vault: unlocking it takes the old passphrase
            oldVault = await vaults.decrypt(store.vault)
            store = { ...oldVault.config, vault: store.vault }
        }
        config.migrateForeign(store)
        const glyphs = new Set((await loadNerdFontGlyphs()).map(g => g.name))
        convertElectronIcons(store, icon => fontAwesomeToNerdFont(icon, glyphs))
    } catch (e) {
        notifications.error(t('Could not read the config of the Electron version of Tabby'), String(e))
        // A cancelled passphrase prompt too: offered once, the settings can still import it
        await markOffered()
        return
    }

    const source = describeElectronConfig(store)
    if (!source.profiles.length && !source.sections.length) {
        await markOffered()
        return
    }
    const current = (yaml.load(config.readRaw()) ?? {}) as Record<string, any>
    const selection = await injector.get(ModalService)
        .open<ElectronImportModalProps, ImportSelection|null>(ElectronImportModal, {
            source, hasVault: !!current.vault, mergesVault: !!current.encrypted,
        }, { size: 'lg' })
        .result.catch(() => null)
    if (!selection) {
        await markOffered()
        return
    }
    const mergesSecrets = !!current.encrypted && selection.sections.has('vault') && !!store.vault
    let vaultError: string|null = null
    if (mergesSecrets) {
        try {
            oldVault ??= await vaults.decrypt(store.vault)
            if (!vaults.isEnabled()) {
                throw new Error('Vault not configured')
            }
            await vaults.importSecrets(oldVault.secrets)
        } catch (e) {
            vaultError = String(e)
        }
    }
    if (current.encrypted) {
        // Unlocks it for writeRaw(), so that no dialog holds up other vault changes
        await vaults.load()
    }
    await vaults.runExclusive(async () => {
        // Read again: settings and secrets may have changed since the dialog opened
        const latest = (yaml.load(config.readRaw()) ?? {}) as Record<string, any>
        const merged = applyElectronImport(latest, source, selection)
        merged.electronImportOffered = true
        if (mergesSecrets) {
            // Saving re-encrypts the config with the current vault, which would drop an imported one unseen
            merged.vault = latest.vault
        }
        await config.writeRaw(serializeConfig(merged))
    })
    if (vaultError) {
        notifications.error(t('Imported from the Electron version of Tabby, except the vault, which could not be unlocked'), vaultError)
    } else {
        notifications.notice(t('Imported from the Electron version of Tabby'))
    }
}
