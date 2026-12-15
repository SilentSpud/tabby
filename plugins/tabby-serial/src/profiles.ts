import { _, Injectable, NewTabParameters, PartialProfile, SelectorService, HostAppService, Platform, TranslateService, QuickConnectProfileProvider, NotificationsService } from 'tabby-core'
import slugify from 'slugify'
import deepClone from 'clone-deep'
import { VerificationTarget, VerificationTargetProvider, baseVerificationTarget, registerVerificationTargetProvider } from 'tabby-terminal'
import { SerialProfileSettings } from './components/serialProfileSettings.component'
import { SerialTabComponent } from './components/serialTab.component'
import { SerialService } from './services/serial.service'
import { SerialProfile } from './api'
import { selectBaudRate } from './baudRate'

@Injectable({ providedIn: 'root' })
export class SerialProfilesService extends QuickConnectProfileProvider<SerialProfile> implements VerificationTargetProvider {
    id = 'serial'
    name = _('Serial')
    newProfileTitle = _('New Serial Connection')
    settingsComponent = SerialProfileSettings
    configDefaults = {
        options: {
            port: null,
            baudrate: null,
            databits: 8,
            stopbits: 1,
            parity: 'none',
            rtscts: false,
            xon: false,
            xoff: false,
            xany: false,
            inputMode: null,
            outputMode: null,
            inputNewlines: null,
            outputNewlines: null,
            scripts: [],
            slowSend: false,
            input: { backspace: 'backspace' },
        },
        clearServiceMessagesOnConnect: false,
    }

    constructor (
        private selector: SelectorService,
        private serial: SerialService,
        private hostApp: HostAppService,
        private translate: TranslateService,
        private notifications: NotificationsService,
    ) {
        super()
        registerVerificationTargetProvider(this.id, this)
    }

    getVerificationTarget (profile: SerialProfile, user?: string|null): VerificationTarget {
        const device = profile.options?.port
        // the device stands in for a host; serial has no port number
        return { ...baseVerificationTarget(profile, user), host: typeof device === 'string' ? device : null, port: null }
    }

    async getBuiltinProfiles (): Promise<SerialProfile[]> {
        if (this.hostApp.platform === Platform.Web) {
            return [
                {
                    id: `serial:web`,
                    type: 'serial',
                    name: this.translate.instant('Serial Connection'),
                    icon: 'nf nf-fa-microchip',
                    isBuiltin: true,
                } as SerialProfile,
            ]
        }

        return [
            {
                id: `serial:template`,
                type: 'serial',
                name: this.translate.instant('Serial Connection'),
                icon: 'nf nf-fa-microchip',
                isBuiltin: true,
                isTemplate: true,
            } as SerialProfile,
            ...(await this.serial.listPorts()).map(p => ({
                id: `serial:port-${slugify(p.name).replace('.', '-')}`,
                type: 'serial',
                // Without a description, name the device: several ports all called "Serial" can't be told apart
                name: this.translate.instant('Serial: {description}', { description: p.description ?? p.name }),
                icon: 'nf nf-fa-microchip',
                isBuiltin: true,
                options: {
                    port: p.name,
                },
            } as SerialProfile)),
        ]
    }

    async getNewTabParameters (profile: SerialProfile): Promise<NewTabParameters<SerialTabComponent>> {
        // No device set: ask. The web build picks its own port when the session starts.
        const askForPort = !profile.options.port && this.hostApp.platform !== Platform.Web
        if (askForPort || !profile.options.baudrate) {
            profile = deepClone({ ...profile })
        }

        if (askForPort) {
            const ports = await this.serial.listPorts()
            if (!ports.length) {
                this.notifications.error(this.translate.instant('No serial ports found'))
                throw new Error('No serial ports found')
            }
            profile.options.port = ports.length === 1 ? ports[0].name : await this.selector.show(
                this.translate.instant('Select a serial port'),
                ports.map(p => ({
                    name: p.name,
                    description: p.description,
                    result: p.name,
                })),
            )
        }

        if (!profile.options.baudrate) {
            const rate = await selectBaudRate(this.selector, this.translate, this.notifications)
            if (!rate) {
                throw new Error('No baud rate chosen')
            }
            profile.options.baudrate = rate
        }
        return {
            type: SerialTabComponent,
            inputs: { profile },
        }
    }

    getSuggestedName (profile: SerialProfile): string {
        return this.getDescription(profile)
    }

    getDescription (profile: SerialProfile): string {
        return profile.options.port
    }

    quickConnect (query: string): PartialProfile<SerialProfile> {
        let port = query
        let baudrate = 115200
        if (query.includes('@')) {
            baudrate = parseInt(port.split('@')[1]) || baudrate
            port = port.split('@')[0]
        } else if (query.includes(':')) {
            baudrate = parseInt(port.split(':')[1]) || baudrate
            port = port.split(':')[0]
        }

        return {
            name: query,
            type: 'serial',
            options: {
                port,
                baudrate,
            },
        }
    }

    intoQuickConnectString (profile: SerialProfile): string|null {
        if (!profile.options.port) {
            return null
        }
        // baudrate defaults to null ("not chosen yet"), unlike ssh/telnet's real port
        // defaults - so null and 115200 both render bare, and both parse back to 115200
        const { port, baudrate } = profile.options
        return baudrate && baudrate !== 115200 ? `${port}@${baudrate}` : port
    }
}
