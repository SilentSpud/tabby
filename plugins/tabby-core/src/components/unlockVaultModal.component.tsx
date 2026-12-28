import { createSignal, For, Show, onSettled } from 'solid-js'
import { BackendError, type VaultBiometricMethod } from '../api/backend'
import { Alert, Button, Dropdown, ModalBody, PasswordInput, autofocus, buttonVariants, useActiveModal, useTranslate } from '../ui'

/** What `UnlockVaultModal` closes with when the user unlocks */
export interface UnlockVaultResult {
    /** Empty when `biometric` is set */
    passphrase: string
    /** The vault was opened by Windows Hello / Touch ID and stays open on the native side */
    biometric?: boolean
    /** Minutes to keep the passphrase in memory, 0 for none */
    rememberFor: number
}

export interface UnlockVaultBiometric {
    method: VaultBiometricMethod
    /** Shows the OS prompt; rejects with a `BackendError` */
    unlock: (rememberFor: number) => Promise<void>
}

export interface UnlockVaultProps {
    /** Offered, and started once, when biometric unlock is set up */
    biometric?: UnlockVaultBiometric
}

const REMEMBER_OPTIONS = [1, 5, 15, 60, 1440, 10080]

function rememberForDisplay (minutes: number): string {
    if (minutes >= 1440) {
        return `${Math.round(minutes / 1440 * 10) / 10} day`
    } else if (minutes >= 60) {
        return `${Math.round(minutes / 60 * 10) / 10} hour`
    }
    return `${minutes} min`
}

function storedRememberFor (): number {
    const stored = globalThis.localStorage?.vaultRememberPassphraseFor
    if (stored === undefined || stored === null || stored === '') {
        return 1
    }
    const parsed = parseInt(stored, 10)
    return isNaN(parsed) ? 1 : parsed
}

/** Solid port of UnlockVaultModalComponent: closes with {@link UnlockVaultResult} or `null` */
export function UnlockVaultModal (props: UnlockVaultProps) {
    const modal = useActiveModal<UnlockVaultResult | null>()
    const t = useTranslate()
    const [passphrase, setPassphrase] = createSignal('')
    const [rememberFor, setRememberFor] = createSignal(storedRememberFor())
    const [biometricDropped, setBiometricDropped] = createSignal(false)
    const biometricAvailable = () => !!props.biometric && !biometricDropped()
    const [biometricBusy, setBiometricBusy] = createSignal(false)
    const [biometricError, setBiometricError] = createSignal<string|null>(null)

    const ok = (value = passphrase()) => {
        globalThis.localStorage.vaultRememberPassphraseFor = rememberFor()
        modal.close({ passphrase: value, rememberFor: rememberFor() })
    }
    const cancel = () => modal.close(null)

    const biometricLabel = () => props.biometric?.method === 'touch-id' ? t('Unlock with Touch ID') : t('Unlock with Windows Hello')

    const unlockWithBiometric = async () => {
        if (!props.biometric || biometricBusy()) {
            return
        }
        setBiometricBusy(true)
        setBiometricError(null)
        try {
            await props.biometric.unlock(rememberFor())
            globalThis.localStorage.vaultRememberPassphraseFor = rememberFor()
            modal.close({ passphrase: '', biometric: true, rememberFor: rememberFor() })
        } catch (error) {
            const e = BackendError.from(error)
            if (e.kind === 'stale' || e.kind === 'not_enrolled') {
                // The native side already deleted the enrolment
                setBiometricDropped(true)
                setBiometricError(t('Biometric unlock was turned off because it no longer matches this vault ({reason}). Enter the passphrase, then turn it on again in the Vault settings.', { reason: e.message }))
            } else if (e.kind !== 'cancelled') {
                setBiometricError(e.message)
            }
        } finally {
            setBiometricBusy(false)
        }
    }

    onSettled(() => {
        unlockWithBiometric()
    })

    return <ModalBody>
        <div class='tw:flex tw:items-center tw:mb-4'>
            <h3 class='tw:m-0 tw:text-2xl tw:font-medium'>{t('Vault is locked')}</h3>
            <div class='tw:ms-auto'>
                <Dropdown placement='bottom-end'>
                    <Dropdown.Toggle class={buttonVariants({ variant: 'link' })} caret>
                        <Show when={rememberFor()} fallback={t('Do not remember')}>
                            {t('Remember for {time} while Tabby is open', { time: rememberForDisplay(rememberFor()) })}
                        </Show>
                    </Dropdown.Toggle>
                    <Dropdown.Menu>
                        <Dropdown.Item onSelect={() => setRememberFor(0)}>{t('Do not remember')}</Dropdown.Item>
                        <For each={REMEMBER_OPTIONS}>{x =>
                            <Dropdown.Item onSelect={() => setRememberFor(x)}>{rememberForDisplay(x)}</Dropdown.Item>
                        }</For>
                    </Dropdown.Menu>
                </Dropdown>
            </div>
        </div>
        <div class='tw:text-muted-foreground tw:text-sm tw:mb-4'>
            {t('The master passphrase is kept in memory only. Closing Tabby requires unlocking the vault again.')}
        </div>
        <Show when={biometricAvailable()}>
            <Button class='tw:w-full tw:mb-4' disabled={biometricBusy()} onClick={() => unlockWithBiometric()}>
                <i class='nf nf-fa-fingerprint' />
                {biometricLabel()}
            </Button>
        </Show>
        <Show when={biometricError()}>
            <Alert variant='warning'>{biometricError()}</Alert>
        </Show>
        <div class='tw:flex tw:gap-2'>
            <PasswordInput
                ref={autofocus}
                placeholder={t('Master passphrase')}
                aria-label={t('Master passphrase')}
                value={passphrase()}
                onInput={setPassphrase}
                onKeyDown={e => {
                    if (e.key === 'Enter' && !e.repeat && passphrase()) {
                        e.preventDefault()
                        ok()
                    } else if (e.key === 'Escape') {
                        e.preventDefault()
                        e.stopPropagation()
                        cancel()
                    }
                }}
            />
            <Show when={passphrase()}>
                <Button variant='secondary' size='icon' aria-label={t('Unlock')} onClick={() => ok()}><i class='nf nf-fa-check' /></Button>
            </Show>
        </div>
    </ModalBody>
}
