/** Things on the other end of the demo's Telnet and serial connections */
import type { StreamEndpoint, StreamSink } from './streams'

const decoder = new TextDecoder()

/** A switch's CLI behind Telnet: login, `enable`, a few `show` commands */
export class RouterConsole implements StreamEndpoint {
    private stage: 'user'|'password'|'cli' = 'user'
    private line = ''
    private enabled = false

    constructor (private sink: StreamSink, private name: string) {
        // IAC WILL ECHO, IAC WILL SUPPRESS-GO-AHEAD: the device echoes, as real ones do
        sink.write(new Uint8Array([255, 251, 1, 255, 251, 3]))
        sink.write(`\r\n\r\nUser Access Verification\r\n\r\nUsername: `)
    }

    private get prompt (): string {
        return `${this.name}${this.enabled ? '#' : '>'}`
    }

    /** Where we are in a Telnet command: `cmd` after IAC, `opt` after WILL/WONT/DO/DONT, `sb` inside a subnegotiation */
    private iac: 'cmd'|'opt'|'sb'|'sb-iac'|null = null
    private lastCR = false

    input (data: Uint8Array): void {
        for (const byte of data) {
            if (this.iac === 'cmd') {
                this.iac = byte === 250 ? 'sb' : byte >= 251 && byte <= 254 ? 'opt' : null
                continue
            }
            if (this.iac === 'opt') {
                this.iac = null
                continue
            }
            if (this.iac === 'sb' || this.iac === 'sb-iac') {
                this.iac = this.iac === 'sb-iac' && byte === 240 ? null : byte === 255 ? 'sb-iac' : 'sb'
                continue
            }
            if (byte === 255) {
                this.iac = 'cmd'
                continue
            }
            const ch = String.fromCharCode(byte)
            // CR LF and CR NUL are one Enter
            const afterCR = this.lastCR
            this.lastCR = ch === '\r'
            if ((ch === '\n' || ch === '\0') && afterCR) {
                continue
            }
            if (ch === '\r' || ch === '\n') {
                this.sink.write('\r\n')
                this.submit(this.line.trim())
                this.line = ''
            } else if (ch === '\x7f' || ch === '\b') {
                if (this.line) {
                    this.line = this.line.slice(0, -1)
                    if (this.stage !== 'password') {
                        this.sink.write('\b \b')
                    }
                }
            } else if (ch >= ' ' && ch < '\x7f') {
                this.line += ch
                if (this.stage !== 'password') {
                    this.sink.write(ch)
                }
            }
        }
    }

    private submit (command: string): void {
        if (this.stage === 'user') {
            this.stage = 'password'
            this.sink.write('Password: ')
            return
        }
        if (this.stage === 'password') {
            this.stage = 'cli'
            this.sink.write(`\r\n${this.prompt}`)
            return
        }
        const out = (text: string) => this.sink.write(text.replace(/\n/g, '\r\n'))
        const words = command.split(/\s+/)
        const is = (...prefixes: string[]) => prefixes.every((p, i) => words[i] && p.startsWith(words[i]))
        if (!command) {
            // nothing
        } else if (is('enable')) {
            this.enabled = true
        } else if (is('disable')) {
            this.enabled = false
        } else if (is('exit') || is('logout') || is('quit')) {
            out('\nConnection closed by foreign host.\n')
            this.sink.close()
            return
        } else if (is('show', 'version')) {
            out(`Cisco IOS Software, C2960X Software (C2960X-UNIVERSALK9-M), Version 15.2(7)E10, RELEASE SOFTWARE (fc2)
Technical Support: http://www.cisco.com/techsupport

${this.name} uptime is 41 weeks, 2 days, 7 hours, 12 minutes
System returned to ROM by power-on
System image file is "flash:c2960x-universalk9-mz.152-7.E10.bin"

cisco WS-C2960X-48FPD-L (APM86XXX) processor with 524288K bytes of memory.
48 Gigabit Ethernet interfaces
2 Ten Gigabit Ethernet interfaces
`)
        } else if (is('show', 'ip', 'interface')) {
            out(`Interface              IP-Address      OK? Method Status                Protocol
Vlan1                  192.168.1.2     YES NVRAM  up                    up
Vlan10                 10.0.10.1       YES NVRAM  up                    up
Vlan20                 10.0.20.1       YES NVRAM  up                    up
GigabitEthernet1/0/1   unassigned      YES unset  up                    up
GigabitEthernet1/0/2   unassigned      YES unset  up                    up
GigabitEthernet1/0/3   unassigned      YES unset  down                  down
GigabitEthernet1/0/4   unassigned      YES unset  administratively down down
TenGigabitEthernet1/0/1 unassigned     YES unset  up                    up
`)
        } else if (is('show', 'vlan')) {
            out(`VLAN Name                             Status    Ports
---- -------------------------------- --------- -------------------------------
1    default                          active    Gi1/0/3, Gi1/0/4, Gi1/0/5
10   SERVERS                          active    Gi1/0/1, Gi1/0/2
20   IOT                              active    Gi1/0/10, Gi1/0/11, Gi1/0/12
99   MGMT                             active
`)
        } else if (is('show', 'running-config')) {
            if (!this.enabled) {
                out('% Invalid input detected; try "enable" first.\n')
            } else {
                out(`Building configuration...

Current configuration : 4182 bytes
!
version 15.2
hostname ${this.name}
!
interface GigabitEthernet1/0/1
 description uplink-nas
 switchport access vlan 10
 spanning-tree portfast
!
interface Vlan10
 ip address 10.0.10.1 255.255.255.0
!
line vty 0 4
 transport input telnet ssh
!
end
`)
            }
        } else if (is('?') || is('help')) {
            out('  enable           Turn on privileged commands\n  exit             Exit from the EXEC\n  show version     System hardware and software status\n  show ip interface brief\n  show vlan        VTP VLAN status\n  show running-config\n')
        } else {
            out(`${' '.repeat(this.prompt.length)}^\n% Invalid input detected at '^' marker.\n`)
        }
        out(`\n${this.prompt}`)
    }
}

/** A microcontroller on a serial port: boot log, then sensor readings; echoes and answers a few commands */
export class SerialDevice implements StreamEndpoint {
    private timer: ReturnType<typeof setInterval>|null = null
    private boot: ReturnType<typeof setTimeout>[] = []
    private line = ''
    private paused = false

    constructor (private sink: StreamSink, private port: string, private baudRate: number) {
        this.start()
    }

    private start (): void {
        this.boot = []
        const lines = [
            'ets Jul 29 2019 12:21:46',
            '',
            'rst:0x1 (POWERON_RESET),boot:0x13 (SPI_FAST_FLASH_BOOT)',
            'configsip: 0, SPIWP:0xee',
            'mode:DIO, clock div:2',
            'load:0x3fff0030,len:1184',
            'entry 0x400805e4',
            'I (31) boot: ESP-IDF v5.3.1 2nd stage bootloader',
            'I (31) boot: chip revision: v3.1',
            'I (412) wifi:connected with HomeIoT, aid = 3, channel 6',
            'I (1290) esp_netif_handlers: sta ip: 192.168.20.57, mask: 255.255.255.0, gw: 192.168.20.1',
            'I (1302) app: greenhouse-node ready. Type "help" for commands.',
            '',
        ]
        lines.forEach((text, i) => this.boot.push(setTimeout(() => this.println(text), 80 * i)))
        this.boot.push(setTimeout(() => {
            this.timer = setInterval(() => this.reading(), 2000)
        }, 80 * lines.length))
    }

    private println (text: string): void {
        this.sink.write(text + '\r\n')
    }

    private reading (): void {
        if (this.paused) {
            return
        }
        const temp = (21 + Math.sin(Date.now() / 60000) * 2 + Math.random() * 0.3).toFixed(2)
        const humidity = (58 + Math.random() * 4).toFixed(1)
        const soil = Math.round(410 + Math.random() * 30)
        this.println(`{"t":${Date.now()},"temp_c":${temp},"rh":${humidity},"soil":${soil},"pump":${soil < 415}}`)
    }

    input (data: Uint8Array): void {
        for (const ch of decoder.decode(data)) {
            if (ch === '\r' || ch === '\n') {
                this.sink.write('\r\n')
                this.command(this.line.trim())
                this.line = ''
            } else if (ch === '\x7f' || ch === '\b') {
                this.line = this.line.slice(0, -1)
                this.sink.write('\b \b')
            } else if (ch >= ' ') {
                this.line += ch
                this.sink.write(ch)
            }
        }
    }

    private command (command: string): void {
        switch (command) {
            case '':
                return
            case 'help':
                this.println('commands: help, status, pause, resume, reboot')
                return
            case 'status':
                this.println(`port=${this.port} baud=${this.baudRate} uptime=${Math.round(performance.now() / 1000)}s heap_free=182344 wifi_rssi=-61`)
                return
            case 'pause':
                this.paused = true
                this.println('readings paused')
                return
            case 'resume':
                this.paused = false
                this.println('readings resumed')
                return
            case 'reboot':
                this.println('rebooting...')
                this.dispose()
                this.boot.push(setTimeout(() => this.start(), 600))
                return
            default:
                this.println(`unknown command: ${command}`)
        }
    }

    dispose (): void {
        this.boot.forEach(clearTimeout)
        if (this.timer) {
            clearInterval(this.timer)
            this.timer = null
        }
    }
}
