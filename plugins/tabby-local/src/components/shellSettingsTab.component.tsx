import { Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Alert, ConfigService, Toggle, WIN_BUILD_BUNDLED_CONPTY_SUPPORTED, WIN_BUILD_CONPTY_SUPPORTED, isWindowsBuild, useService, useTranslate } from 'tabby-core'

/** Settings > Shell, Windows only (was `ShellSettingsTabComponent`) */
export function ShellSettingsTab (): JSX.Element {
    const t = useTranslate()
    const config = useService(ConfigService)
    const isConPTYAvailable = isWindowsBuild(WIN_BUILD_CONPTY_SUPPORTED)
    const isBundledConPTYAvailable = isWindowsBuild(WIN_BUILD_BUNDLED_CONPTY_SUPPORTED)

    return <div class='shell-settings-tab content-box'>
        <h3 class='tw:mb-4 tw:text-[1.75rem] tw:font-medium tw:leading-tight'>{t('Shell')}</h3>
        <Show when={isConPTYAvailable}>
            <div class='form-line'>
                <div class='header'>
                    <div class='title'>{t('Use bundled ConPTY')}</div>
                    <div class='description'>{t('Uses the newer ConPTY from Windows Terminal')}</div>
                </div>
                <Toggle checked={!!config.store.terminal.useConPTY} onChange={v => { config.store.terminal.useConPTY = v; config.save() }} />
            </div>
        </Show>
        <Show when={config.store.terminal.useConPTY && isConPTYAvailable && !isBundledConPTYAvailable}>
            <Alert variant='info'>
                <div class='tw:me-auto'>{t('Windows 10 2004 (build 19041) or above is required for the bundled ConPTY')}</div>
            </Alert>
        </Show>
    </div>
}
