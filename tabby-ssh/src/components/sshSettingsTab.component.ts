import { Component, HostBinding } from '@angular/core'
import { X11Socket } from '../session/x11'
import { Backend, ConfigService, HostAppService, Platform } from 'tabby-core'

/** @hidden */
@Component({
    templateUrl: './sshSettingsTab.component.pug',
})
export class SSHSettingsTabComponent {
    Platform = Platform
    defaultX11Display = ''

    @HostBinding('class.content-box') true

    constructor (
        public config: ConfigService,
        public hostApp: HostAppService,
        backend: Backend,
    ) {
        X11Socket.getEnvironmentDisplay(backend).then(display => {
            const spec = X11Socket.resolveDisplaySpec(display)
            if ('path' in spec) {
                this.defaultX11Display = spec.path
            } else {
                this.defaultX11Display = `${spec.host}:${spec.port}`
            }
        })
    }
}
