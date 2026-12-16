import { For, Show, createSignal, onSettled } from 'solid-js'
import type { JSX } from '@solidjs/web'
import {
    Alert, Backend, Button, ConfigService, ConptyProgress, ConptyStatus, HostAppService, Input, List, NumberInput, ListItem, Platform, PlatformService, WIN_BUILD_BUNDLED_CONPTY_SUPPORTED, WIN_BUILD_CONPTY_SUPPORTED,
    altKeyName, isWindowsBuild, metaKeyName, useService, useTranslate,
} from 'tabby-core'
import { BundledConptyService } from '../services/bundledConpty.service'
import { ConfigToggle, FormLine, RadioButtons, ToggleLine, ValueSelect } from 'tabby-settings'

/** Settings > Terminal (was `TerminalSettingsTabComponent`) */
export function TerminalSettingsTab (): JSX.Element {
    const t = useTranslate()
    const config = useService(ConfigService)
    const hostApp = useService(HostAppService)
    const platform = useService(PlatformService)
    const terminal = () => config.store.terminal
    const save = () => config.save()
    const setTerminal = <K extends string>(key: K, value: unknown) => {
        terminal()[key] = value
        save()
    }
    const toggle = (key: string, title: string, description?: string) =>
        <ConfigToggle title={title} description={description} path={`terminal.${key}`} />

    const isWeb = hostApp.platform === Platform.Web
    const isConPTYAvailable = isWindowsBuild(WIN_BUILD_CONPTY_SUPPORTED)
    const isBundledConPTYAvailable = isWindowsBuild(WIN_BUILD_BUNDLED_CONPTY_SUPPORTED)
    const conptyAPI = useService(Backend).conpty
    const hasConptyDownload = !!conptyAPI
    const bundledConpty = useService(BundledConptyService)
    // Set while the toggle is being turned on: the setting itself only flips once installed
    const [conptyProgress, setConptyProgress] = createSignal<ConptyProgress|null>(null)
    const [conptyStatus, setConptyStatus] = createSignal<ConptyStatus|null>(null)
    const refreshConptyStatus = () => conptyAPI?.status().then(setConptyStatus, () => setConptyStatus(null))
    onSettled(() => { void refreshConptyStatus() })
    const installConpty = async () => {
        setConptyProgress({ received: 0, total: 0 })
        try {
            await bundledConpty.enable(setConptyProgress)
        } finally {
            setConptyProgress(null)
            await refreshConptyStatus()
        }
    }
    const toggleBundledConpty = async (value: boolean) => {
        if (!value) {
            await bundledConpty.disable()
            await refreshConptyStatus()
            return
        }
        await installConpty()
    }

    const openWSLVolumeMixer = () => {
        platform.openPath('sndvol.exe')
        platform.exec('wsl.exe', ['tput', 'bel'])
    }

    return <div class='terminal-settings-tab content-box'>
        <div>
            <h3 class='tw:mb-4'>{t('Rendering')}</h3>

            <Show when={!isWeb}>
                <FormLine title={t('Frontend')} description={t('Switches terminal frontend implementation (experimental)')}>
                    <ValueSelect
                        options={[
                            { value: 'xterm-webgl', label: 'xterm (WebGL)' },
                            { value: 'xterm', label: 'xterm (DOM)' },
                        ]}
                        value={terminal().frontend}
                        onChange={v => setTerminal('frontend', v)}
                    />
                </FormLine>
            </Show>

            <FormLine title={t('Scrollback')} description={t('Number of lines kept in the buffer')}>
                <NumberInput
                    min={0}
                    value={terminal().scrollbackLines}
                    onChange={value => value !== null && setTerminal('scrollbackLines', value)}
                />
            </FormLine>

            {toggle(
                'unloadHiddenTabs',
                t('Unload hidden tabs'),
                t('Frees the memory of terminal tabs hidden for 30 seconds. Their output is kept and shown when you switch back.'),
            )}

            {toggle('drawBoldTextInBrightColors', t('Draw bold text in bright colors'))}

            <ConfigToggle
                title={t('Sixel graphics support (experimental)')}
                description={t('Display images via Sixel escape sequences')}
                path='terminal.sixel'
                requireRestart
            />

            <FormLine title={t('Character widths')} description={t('How many columns emoji and other combined characters take; pick Unicode 11 if a remote program draws them misaligned')}>
                <ValueSelect
                    options={[
                        { value: 'graphemes', label: t('Grapheme clusters (Unicode 18)') },
                        { value: '11', label: 'Unicode 11' },
                    ]}
                    value={terminal().unicodeWidth}
                    onChange={v => setTerminal('unicodeWidth', v)}
                />
            </FormLine>

            <ConfigToggle
                title={t('Show program status on tabs')}
                description={t('Programs that report what they are doing (OSC 7501) get a dot on their tab: working, waiting for you, failed or done')}
                path='terminal.programStatus'
                default
                requireRestart
            />
        </div>

        <div class='tw:mt-6'>
            <h3>{t('Keyboard')}</h3>
            {toggle('altIsMeta', t('Use {altKeyName} as the Meta key', { altKeyName }), t('Lets the shell handle Meta key instead of OS'))}
            {toggle(
                'altArrowIsMeta',
                t('Send {altKeyName}+arrow keys as Meta', { altKeyName }),
                t('Sends the Meta modifier instead of emulating Ctrl+arrow word jumps'),
            )}
            {toggle('scrollOnInput', t('Scroll on input'), t('Scrolls the terminal to the bottom on user input'))}
        </div>

        <div class='tw:mt-6'>
            <h3>{t('Mouse')}</h3>

            <FormLine
                title={t('Right click')}
                description={terminal().rightClick === 'paste' ? t('Long-click for context menu') : undefined}
            >
                <ValueSelect
                    options={[
                        { value: 'off', label: t('Off') },
                        { value: 'menu', label: t('Context menu') },
                        { value: 'paste', label: t('Paste') },
                        { value: 'clipboard', label: t('Paste if no selection, else copy') },
                    ]}
                    value={terminal().rightClick}
                    onChange={v => setTerminal('rightClick', v)}
                />
            </FormLine>

            <Show when={hostApp.platform === Platform.macOS}>
                {toggle('rightClickSelectsWord', t('Select word on right click'))}
            </Show>

            {toggle('pasteOnMiddleClick', t('Paste on middle-click'))}

            <FormLine title={t('Word separators')} description={t('Double-click selection will stop at these characters')}>
                <Input
                    type='text'
                    placeholder={' ()[]{}\'"'}
                    value={terminal().wordSeparator}
                    onInput={e => setTerminal('wordSeparator', e.currentTarget.value)}
                />
            </FormLine>

            <Show when={config.store.clickableLinks}>
                <FormLine title={t('Require a key to click links')} description={t('When enabled, links are only clickable while holding this key')}>
                    <ValueSelect
                        options={[
                            { value: null, label: t('No modifier') },
                            ...hostApp.platform !== Platform.macOS ? [{ value: 'ctrlKey', label: 'Ctrl' }] : [],
                            { value: 'altKey', label: altKeyName },
                            { value: 'shiftKey', label: 'Shift' },
                            { value: 'metaKey', label: metaKeyName },
                        ]}
                        value={config.store.clickableLinks.modifier}
                        onChange={v => { config.store.clickableLinks.modifier = v; save() }}
                    />
                </FormLine>
            </Show>
        </div>

        <div class='tw:mt-6'>
            <h3>{t('Clipboard')}</h3>
            {toggle('copyOnSelect', t('Copy on select'))}
            {toggle('copyAsHTML', t('Copy with formatting'))}
            {toggle('bracketedPaste', t('Bracketed paste (requires shell support)'), t('Prevents accidental execution of pasted commands'))}
            {toggle('warnOnMultilinePaste', t('Warn on multi-line paste'), t('Show a confirmation box when pasting multiple lines'))}
            {toggle('replaceNewlinesWithSpacesOnPaste', t('Replace line breaks with spaces'), t('Flatten pasted text into a single line for terminals that do not support multiline paste'))}
            {toggle('trimWhitespaceOnPaste', t('Trim whitespace and newlines'), t('Remove whitespace and newlines around the copied text'))}

            <FormLine
                title={t('Programs can copy to the clipboard')}
                description={t('Programs in the terminal, including ones on remote hosts, can set the clipboard with the OSC 52 escape sequence. Reading the clipboard is never allowed.')}
            >
                <ValueSelect
                    options={[
                        { value: 'ask', label: t('Ask once per session') },
                        { value: 'allow', label: t('Allow') },
                        { value: 'deny', label: t('Deny') },
                    ]}
                    value={terminal().clipboardWrite ?? 'ask'}
                    onChange={v => setTerminal('clipboardWrite', v)}
                />
            </FormLine>

            <Show when={terminal().clipboardWrite === 'ask' && terminal().clipboardWriteAllowedHosts?.length}>
                <FormLine title={t('Hosts always allowed to copy')}>
                    <List>
                        <For each={terminal().clipboardWriteAllowedHosts as string[]}>{host =>
                            <ListItem>
                                <code class='tw:me-auto'>{host}</code>
                                <Button
                                    variant='ghost'
                                    size='icon-sm'
                                    title={t('Remove')}
                                    onClick={() => setTerminal('clipboardWriteAllowedHosts', (terminal().clipboardWriteAllowedHosts as string[]).filter(x => x !== host))}
                                >
                                    <i class='nf nf-fa-trash' />
                                </Button>
                            </ListItem>
                        }</For>
                    </List>
                </FormLine>
            </Show>
        </div>

        <div class='tw:mt-6'>
            <h3>{t('File transfers')}</h3>
            <FormLine
                title={t('Maximum ZMODEM download size (MiB)')}
                description={t('Larger files sent with sz are skipped. 0 means no limit.')}
            >
                <NumberInput
                    min={0}
                    value={terminal().zmodemMaxDownloadSize ?? 0}
                    onChange={value => setTerminal('zmodemMaxDownloadSize', Math.max(0, value ?? 0))}
                />
            </FormLine>
        </div>

        <div class='tw:mt-6'>
            <h3>{t('Sound')}</h3>

            <FormLine title={t('Terminal bell')}>
                <RadioButtons
                    aria-label='bell'
                    options={[
                        { value: 'off', label: t('Off') },
                        { value: 'visual', label: t('Visual') },
                        { value: 'audible', label: t('Audible') },
                    ]}
                    value={terminal().bell}
                    onChange={v => setTerminal('bell', v)}
                />
            </FormLine>

            <Show when={!isWeb}>
                {toggle('bellFlashFrame', t('Flash taskbar'), t('Flash the taskbar or dock icon when the terminal bell rings and the window is not focused'))}
            </Show>

            {toggle('desktopNotifications', t('Desktop notifications'), t('Show notifications sent by programs (OSC 9, 777 and 99) when their terminal is not focused'))}
            {toggle('tmuxIntegration', t('tmux integration'), t('Open the windows and panes of `tmux -CC` as tabs and splits'))}

            <Show when={terminal().bell !== 'audible' && (terminal().profile || '').startsWith('wsl')}>
                <Alert variant='info'>
                    <div class='tw:me-auto'>{t('WSL terminal bell can only be muted via Volume Mixer')}</div>
                    <Button variant='secondary' onClick={openWSLVolumeMixer}>{t('Show Mixer')}</Button>
                </Alert>
            </Show>
        </div>

        <div class='tw:mt-6'>
            <h3>{t('Startup')}</h3>
            <Show when={!isWeb}>
                {toggle('autoOpen', t('Auto-open a terminal on app start'))}
            </Show>
            <ConfigToggle title={t('Restore terminal tabs on app start')} path='recoverTabs' />
            <Show when={config.store.recoverTabs}>
                <ConfigToggle
                    title={t('Restore terminal history')}
                    description={t('Bring back the scrollback of restored tabs, not just the tabs')}
                    path='recoverTabsHistory'
                    default
                />
                <ConfigToggle
                    title={t('Reconnect restored tabs on app start')}
                    description={t('Connect every restored session at once, rather than each one when its tab is first opened')}
                    path='recoverTabsConnect'
                />
            </Show>
        </div>

        <Show when={hostApp.platform === Platform.Windows}>
            <div class='tw:mt-6'>
                <h3>{t('Windows')}</h3>
                <Show when={isConPTYAvailable && hasConptyDownload}>
                    {/* Shown off below build 19041 rather than hidden, so the requirement is visible */}
                    <ToggleLine
                        title={t('Use the downloaded ConPTY')}
                        description={isBundledConPTYAvailable
                            ? t('Downloads the newer ConPTY from Windows Terminal (Microsoft, via nuget.org) for your user')
                            : t('Windows 10 2004 (build 19041) or above is required for the downloaded ConPTY')}
                        checked={isBundledConPTYAvailable && (!!terminal().useConPTY || !!conptyProgress())}
                        disabled={!isBundledConPTYAvailable || !!conptyProgress()}
                        onChange={v => void toggleBundledConpty(v)}
                    />
                </Show>
                <Show when={isConPTYAvailable && isBundledConPTYAvailable && conptyStatus()?.supported ? conptyStatus() : null}>
                    {status => <FormLine
                        title={t('Download ConPTY {version}', { version: status().version })}
                        description={status().installed
                            ? t('ConPTY {version} is already downloaded. It is the version this release of Tabby uses, so there is nothing to download.', { version: status().version })
                            : t('Downloads {size} MB and turns the newer ConPTY on', { size: (status().downloadSize / 1024 / 1024).toFixed(1) })}
                    >
                        <Button
                            variant='secondary'
                            disabled={status().installed || !!conptyProgress()}
                            onClick={() => void installConpty()}
                        >{status().installed ? t('Up to date') : t('Download')}</Button>
                    </FormLine>}
                </Show>
                <Show when={conptyProgress()}>
                    {progress => <div class='tw:text-muted-foreground tw:text-sm' role='status'>
                        {progress().total
                            ? t('Downloading ConPTY: {percent}%', { percent: Math.floor(progress().received * 100 / progress().total) })
                            : t('Downloading ConPTY')}
                    </div>}
                </Show>
                {toggle('setComSpec', t('Set Tabby as %COMSPEC%'), t('Allows opening .bat files in tabs, but breaks some shells'))}
                {toggle('windowsRefreshEnvironment', t('Refresh environment variables from registry'), t('Reload PATH and other variables from the Windows registry for each new session'))}
            </div>
        </Show>
    </div>
}
