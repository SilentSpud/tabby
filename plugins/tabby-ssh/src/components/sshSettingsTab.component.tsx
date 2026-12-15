import { createSignal, Show } from 'solid-js'
import { Alert, Backend, ConfigService, HostAppService, Input, NativeSelect, PathInput, Platform, Toggle, useService, useTranslate } from 'tabby-core'
import { X11Socket } from '../session/x11'

/**
 * Settings → SSH
 * @hidden
 */
export function SSHSettingsTab () {
    const t = useTranslate()
    const config = useService(ConfigService)
    const hostApp = useService(HostAppService)
    const backend = useService(Backend)
    const [defaultX11Display, setDefaultX11Display] = createSignal('')
    const ssh = () => config.store.ssh

    X11Socket.getEnvironmentDisplay(backend).then(display => {
        const spec = X11Socket.resolveDisplaySpec(display)
        setDefaultX11Display('path' in spec ? spec.path : `${spec.host}:${spec.port}`)
    }).catch(() => null)

    const set = (key: string, value: any) => {
        config.store.ssh[key] = value
        config.save()
    }
    const isWindows = hostApp.platform === Platform.Windows
    const isWeb = hostApp.platform === Platform.Web

    return <div class='content-box ssh-settings-tab'>
        <h3 class='tw:mb-4'>SSH</h3>

        <div class='form-line'>
            <div class='header'>
                <div class='title'>{t('Warn when closing active connections')}</div>
            </div>
            <Toggle checked={!!ssh().warnOnClose} onChange={v => set('warnOnClose', v)} />
        </div>

        <div class='form-line'>
            <div class='header'>
                <div class='title'>{t('Verify host keys when connecting')}</div>
            </div>
            <Toggle checked={!!ssh().verifyHostKeys} onChange={v => set('verifyHostKeys', v)} />
        </div>

        <Show when={isWindows}>
            <div class='form-line'>
                <div class='header'>
                    <div class='title'>{t('WinSCP path')}</div>
                    <div class='description'>{t('When WinSCP is detected, you can launch an SCP session from the context menu.')}</div>
                </div>
                <PathInput
                    mode='file'
                    filters={[{ name: 'WinSCP', extensions: ['exe'] }]}
                    class='tw:w-1/3'
                    placeholder='Auto-detect'
                    aria-label={t('WinSCP path')}
                    value={ssh().winSCPPath}
                    onInput={value => set('winSCPPath', value || null)}
                />
            </div>

            <div class='form-line'>
                <div class='header'>
                    <div class='title'>{t('Agent type')}</div>
                    <div class='description'>{t('Forces a specific SSH agent connection type.')}</div>
                </div>
                <NativeSelect class='tw:w-1/3' onChange={e => set('agentType', e.currentTarget.value)}>
                    <option value='auto' selected={ssh().agentType === 'auto'}>{t('Automatic')}</option>
                    <option value='pageant' selected={ssh().agentType === 'pageant'}>Pageant</option>
                    <option value='pipe' selected={ssh().agentType === 'pipe'}>Named pipe</option>
                </NativeSelect>
            </div>
        </Show>

        <Show when={!isWeb && ssh().agentType === 'pipe'}>
            <div class='form-line'>
                <div class='header'>
                    <div class='title'>{t('Agent pipe path')}</div>
                    <div class='description'>{t('Sets the SSH agent\'s named pipe path.')}</div>
                </div>
                <Input
                    class='tw:w-1/3'
                    placeholder='Default: \\.\pipe\openssh-ssh-agent'
                    value={ssh().agentPath ?? ''}
                    onInput={e => set('agentPath', e.currentTarget.value || null)}
                />
            </div>
        </Show>

        <Show when={!isWeb}>
            <div class='form-line'>
                <div class='header'>
                    <div class='title'>{t('Override X11 display')}</div>
                    <div class='description'>{t('Path or address of the local X11 socket')}</div>
                </div>
                <Input
                    class='tw:w-1/3'
                    placeholder={defaultX11Display()}
                    value={ssh().x11Display ?? ''}
                    onInput={e => set('x11Display', e.currentTarget.value || null)}
                />
            </div>
        </Show>

        <Show when={isWeb}>
            <Alert variant='info'>{t('In the browser, SSH connections are encrypted end to end in this page and only relayed by the connection gateway. Agent authentication, agent and X11 forwarding, port forwarding and proxy commands need the desktop app.')}</Alert>
        </Show>

        <Alert variant='info'>{t('SSH connection management is now done through the "Profiles & connections" tab')}</Alert>
    </div>
}
