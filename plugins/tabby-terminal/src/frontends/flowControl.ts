import { BehaviorSubject, filter, firstValueFrom } from 'rxjs'
import type { Terminal } from '@xterm/xterm'

/** Holds back writes while xterm's parser is too far behind */
export class FlowControl {
    private blocked = false
    private blocked$ = new BehaviorSubject<boolean>(false)
    private pendingCallbacks = 0
    private lowWatermark = 5
    private highWatermark = 10
    private bytesWritten = 0
    private bytesThreshold = 1024 * 128
    /** Writes waiting for the parser to catch up */
    private waiting = 0

    constructor (private xterm: () => Terminal) { }

    async write (data: string) {
        if (this.blocked) {
            this.waiting++
            await firstValueFrom(this.blocked$.pipe(filter(x => !x)))
            this.waiting--
        }
        this.bytesWritten += data.length
        if (this.bytesWritten > this.bytesThreshold) {
            this.pendingCallbacks++
            this.bytesWritten = 0
            if (!this.blocked && this.pendingCallbacks > this.highWatermark) {
                this.blocked = true
                this.blocked$.next(true)
            }
            this.xterm().write(data, () => {
                this.pendingCallbacks--
                if (this.blocked && this.pendingCallbacks < this.lowWatermark) {
                    this.blocked = false
                    this.blocked$.next(false)
                }
            })
        } else {
            this.xterm().write(data)
        }
    }

    /** Resolves once everything written so far has been parsed */
    async drain (): Promise<void> {
        while (this.blocked || this.waiting) {
            await (this.blocked ? firstValueFrom(this.blocked$.pipe(filter(x => !x))) : Promise.resolve())
        }
        await new Promise<void>(resolve => this.xterm().write('', resolve))
    }
}
