import { createSignal, For, Show } from 'solid-js'
import { Dropdown, autofocus, useActiveModal, useTranslate } from '../ui'

export interface UnlockVaultResult {
    passphrase: string
    /** Minutes to keep the passphrase in memory, 0 for none */
    rememberFor: number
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

/** Solid port of UnlockVaultModalComponent: closes with [[UnlockVaultResult]] or `null` */
export function UnlockVaultModal () {
    const modal = useActiveModal<UnlockVaultResult | null>()
    const t = useTranslate()
    const [passphrase, setPassphrase] = createSignal('')
    const [rememberFor, setRememberFor] = createSignal(storedRememberFor())

    const ok = (value = passphrase()) => {
        globalThis.localStorage.vaultRememberPassphraseFor = rememberFor()
        modal.close({ passphrase: value, rememberFor: rememberFor() })
    }
    const cancel = () => modal.close(null)

    return <div class='modal-body'>
        <div class='d-flex align-items-center mb-3'>
            <h3 class='m-0'>{t('Vault is locked')}</h3>
            <div class='ms-auto'>
                <Dropdown placement='bottom-end'>
                    <Dropdown.Toggle class='btn btn-link' caret>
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
        <div class='text-muted small mb-3'>
            {t('The master passphrase is kept in memory only. Closing Tabby requires unlocking the vault again.')}
        </div>
        <div class='input-group'>
            <input
                class='form-control form-control-lg'
                type='password'
                ref={autofocus}
                placeholder='Master passphrase'
                value={passphrase()}
                onInput={e => setPassphrase(e.currentTarget.value)}
                onKeyUp={e => {
                    if (e.key === 'Enter' && e.currentTarget.value) {
                        ok(e.currentTarget.value)
                    }
                }}
                onKeyDown={e => {
                    if (e.key === 'Escape') {
                        e.preventDefault()
                        e.stopPropagation()
                        cancel()
                    }
                }}
            />
            <Show when={passphrase()}>
                <button class='btn btn-secondary' onClick={() => ok()}><i class='fas fa-check' /></button>
            </Show>
        </div>
    </div>
}
