import { createSignal, For, Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { HostAppService, Input, Label, NativeSelect, Nav, Platform, ProfileSettingsProps, Toggle, Typeahead, inputClass, useService, useTranslate } from 'tabby-core'
import { ColorSchemeSelector, InputProcessingSettings, LoginScriptsSettings, StreamProcessingSettings } from 'tabby-terminal'
import { BAUD_RATES, SerialPortInfo, SerialProfile } from '../api'
import { SerialService } from '../services/serial.service'

/** Baud rate suggestions for what has been typed so far */
function baudRateSuggestions (query: string): number[] {
    return BAUD_RATES.filter(x => !query || x.toString().startsWith(query))
}

/** "/dev/ttyUSB0 (FTDI ...)" in the port picker */
function formatPort (ports: SerialPortInfo[], name: string): string {
    const p = ports.find(x => x.name === name)
    return p?.description ? `${name} (${p.description})` : name
}

type SerialOptions = SerialProfile['options']

/**
 * The serial part of the profile editor, with the port picker
 * @hidden
 */
export function SerialProfileSettings (props: ProfileSettingsProps<SerialProfile>) {
    const t = useTranslate()
    const serial = useService(SerialService)
    const hostApp = useService(HostAppService)
    const [foundPorts, setFoundPorts] = createSignal<SerialPortInfo[]>([])
    serial.listPorts().then(setFoundPorts)

    const options = () => props.profile.options
    const update = (fn: (o: SerialOptions) => void) => props.update(p => fn(p.options))
    const isWeb = hostApp.platform === Platform.Web

    const numberLine = (key: 'databits'|'stopbits', title: JSX.Element, placeholder: string) => <div class='form-line'>
        <div class='header'><div class='title'>{title}</div></div>
        <Input
            class='tw:w-1/3'
            type='number'
            placeholder={placeholder}
            value={options()[key] ?? ''}
            onInput={e => {
                const value = e.currentTarget.value === '' ? null : e.currentTarget.valueAsNumber
                update(o => { (o as any)[key] = value })
            }}
        />
    </div>
    const toggleLine = (key: 'rtscts'|'xon'|'xoff'|'xany'|'slowSend', title: JSX.Element, description?: JSX.Element) => <div class='form-line'>
        <div class='header'>
            <div class='title'>{title}</div>
            <Show when={description}><div class='description'>{description}</div></Show>
        </div>
        <Toggle checked={!!options()[key]} onChange={v => update(o => { o[key] = v })} />
    </div>

    const PARITIES = [
        { value: 'none', label: () => t('None'), windowsOnly: false },
        { value: 'even', label: () => 'Even', windowsOnly: false },
        { value: 'odd', label: () => 'Odd', windowsOnly: false },
        { value: 'mark', label: () => 'Mark', windowsOnly: true },
        { value: 'space', label: () => 'Space', windowsOnly: true },
    ].filter(x => !x.windowsOnly || hostApp.platform === Platform.Windows)

    return <div class='serial-profile-settings'>
        <Nav defaultValue='general'>
            <Nav.List>
                <Nav.Link value='general'>{t('General')}</Nav.Link>
                <Nav.Link value='advanced'>{t('Advanced')}</Nav.Link>
                <Nav.Link value='colors'>{t('Colors')}</Nav.Link>
                <Nav.Link value='login-scripts'>{t('Login scripts')}</Nav.Link>
                <Nav.Link value='input'>{t('Input')}</Nav.Link>
            </Nav.List>

            <Nav.Content value='general'>
                <div class='tw:grid tw:grid-cols-12 tw:gap-4'>
                    <Show when={!isWeb}>
                        <div class='tw:col-span-6'>
                            <div class='tw:mb-4'>
                                <Label class='tw:block tw:mb-1.5'>{t('Device')}</Label>
                                <Typeahead<string>
                                    class={inputClass('serial-port-input')}
                                    placeholder={t('Ask every time')}
                                    value={options().port ?? ''}
                                    onChange={value => update(o => { o.port = value })}
                                    search={() => foundPorts().map(x => x.name)}
                                    resultFormatter={name => formatPort(foundPorts(), name)}
                                    openOnFocus
                                />
                            </div>
                        </div>
                    </Show>

                    <div class='tw:col-span-6'>
                        <div class='tw:mb-4'>
                            <Label class='tw:block tw:mb-1.5'>{t('Baud rate')}</Label>
                            <Typeahead<number>
                                class={inputClass('serial-baud-input')}
                                type='number'
                                placeholder={t('Ask every time')}
                                value={options().baudrate?.toString() ?? ''}
                                onChange={value => update(o => { o.baudrate = value ? parseInt(value) : null as any })}
                                search={baudRateSuggestions}
                                resultFormatter={x => x.toString()}
                                inputFormatter={x => x.toString()}
                                openOnFocus
                            />
                        </div>
                    </div>
                </div>

                <StreamProcessingSettings options={options()} update={fn => update(o => fn(o))} />
            </Nav.Content>

            <Nav.Content value='advanced'>
                {numberLine('databits', t('Data bits'), '8')}
                {numberLine('stopbits', t('Stop bits'), '1')}
                <div class='form-line'>
                    <div class='header'><div class='title'>{t('Parity')}</div></div>
                    <NativeSelect class='tw:w-1/3' onChange={e => {
                        const value = PARITIES[e.currentTarget.selectedIndex].value
                        update(o => { o.parity = value as SerialOptions['parity'] })
                    }}>
                        <For each={PARITIES}>{p =>
                            <option value={p.value} selected={options().parity === p.value}>{p.label()}</option>
                        }</For>
                    </NativeSelect>
                </div>
                {toggleLine('rtscts', 'RTS / CTS')}
                {toggleLine('xon', 'XON')}
                {toggleLine('xoff', 'XOFF')}
                {toggleLine('xany', 'Xany')}
                {toggleLine('slowSend', t('Slow feed'), t('Sends data one byte at a time'))}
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
export const SerialProfileSettingsComponent = SerialProfileSettings
