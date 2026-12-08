/* eslint-disable @typescript-eslint/no-empty-function */
import { BaseSession } from 'tabby-terminal'
import { Logger, bytesToString, posixPath, stringToBytes } from 'tabby-core'

/**
 * Where `data/` (v86, BIOS, ISO, saved state) is served. The page sets
 * `window.tabbyWebDemoDataPath`; the files are not bundled (about 30 MB).
 */
function dataPath (): string {
    return (window as any).tabbyWebDemoDataPath ?? './data'
}

export class Session extends BaseSession {
    private dataPath = dataPath()
    private vm: any
    static v86Loaded = false

    constructor (logger: Logger) {
        super(logger)
    }

    async start (): Promise<void> {
        this.open = true
        this.emitMessage('Hey\r\n')

        if (!Session.v86Loaded) {
            await new Promise<void>(resolve => {
                const script = document.createElement('script')
                script.onload = () => {
                    resolve()
                    Session.v86Loaded = true
                }
                script.src = `${this.dataPath}/v86_all.js`
                document.querySelector('head')?.appendChild(script)
            })
        }

        {
            this.vm = new (window as any).V86Starter({
                bios: {
                    url: `${this.dataPath}/bios.bin`,
                },
                vga_bios: {
                    url: `${this.dataPath}/vgabios.bin`,
                },
                wasm_path: `${this.dataPath}/v86.wasm`,
                cdrom: {
                    url: `${this.dataPath}/linux.iso`,
                },
                initial_state: {
                    url: `${this.dataPath}/v86state.bin`,
                },
                autostart: true,
                disable_keyboard: true,
                disable_speaker: true,
            })
        }

        this.vm.add_listener('emulator-ready', () => {
            this.emitMessage('\r\nVM ready, booting\r\n')
            setTimeout(() => {
                this.emitMessage('[Yes, this is a real demo]\r\n')
            }, 2000)
        })
        this.vm.add_listener('download-progress', (e) => {
            this.emitMessage(`\rDownloading ${posixPath.basename(e.file_name)}: ${Math.floor(e.loaded / 1024)}/${Math.floor(e.total / 1024)} kB         `)
        })
        this.vm.add_listener('download-error', (e) => {
            this.emitMessage(`\r\nDownload error: ${e}\r\n`)
        })

        this.vm.add_listener('serial0-output-char', char => {
            this.emitOutput(stringToBytes(char))
        })
    }

    resize (_columns: number, _rows: number): void { }

    write (data: Uint8Array): void {
        this.vm.serial0_send(bytesToString(data))
    }

    kill (_signal?: string): void {
    }

    emitMessage (msg: string): void {
        this.emitOutput(stringToBytes(msg))
    }

    async gracefullyKillProcess (): Promise<void> { }

    supportsWorkingDirectory (): boolean {
        return false
    }

    async getWorkingDirectory (): Promise<string | null> {
        return null
    }
}
