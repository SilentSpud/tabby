// A sample third-party plugin; scripts/build-typings.mjs compiles it against the published typings
import { definePlugin, ConfigProvider, Injectable, BaseTabComponent, Injector } from 'tabby-core'
import { TerminalDecorator, BaseTerminalTabComponent } from 'tabby-terminal'
import { ConfigToggle, FormLine, RadioButtons, SettingsTabProvider, ValueSelect } from 'tabby-settings'
import { SSHProfile } from 'tabby-ssh'
import { createSignal } from 'solid-js'

@Injectable()
class MyConfig extends ConfigProvider {
    defaults = { myPlugin: { enabled: true } }
}

@Injectable()
class MyTab extends BaseTabComponent {
    static view = View
    constructor (injector: Injector) { super(injector) }
    onInit (): void { this.setTitle('Mine') }
    onDestroy (): void { super.onDestroy() }
}

@Injectable()
class MyDecorator extends TerminalDecorator {
    attach (tab: BaseTerminalTabComponent<any>): void { console.log(tab.title) }
}

export function View () {
    const [n] = createSignal(1)
    return <div>{n()}</div>
}

export function MySettings () {
    const [mode, setMode] = createSignal<string|null>(null)
    return <div class='content-box'>
        <ConfigToggle title='Enabled' description='Turns the plugin on' path='myPlugin.enabled' default />
        <FormLine title='Mode'>
            <RadioButtons value={mode()} onChange={setMode} options={[{ value: null, label: 'Auto' }, { value: 'on', label: 'On' }]} />
        </FormLine>
        <FormLine title='Fallback'>
            <ValueSelect value={mode()} onChange={setMode} options={[{ value: null, label: 'None' }, { value: 'on', label: 'On' }]} />
        </FormLine>
    </div>
}

export const p: SSHProfile | null = null
export type X = SettingsTabProvider | MyTab

export default definePlugin({
    id: 'my-plugin',
    providers: [
        { provide: ConfigProvider, useClass: MyConfig, multi: true },
        { provide: TerminalDecorator, useClass: MyDecorator, multi: true },
    ],
})
