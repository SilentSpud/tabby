import type { ConfigService } from 'tabby-core'
import type { Frontend } from '../frontends/frontend'

export interface TerminalMouseHost {
    config: ConfigService
    cancelMultifocus (): void
    paste (): void
    rightMouseDown (event: MouseEvent): void
    rightMouseUp (event: MouseEvent): void
    sendInput (data: string): void
}

/** Middle-click paste, right-click menus and Alt+wheel for a terminal tab */
export class TerminalMouse {
    private rightClickLeftToApp = false

    constructor (private host: TerminalMouseHost) { }

    handle (event: MouseEvent, frontend: Frontend): void {
        const terminal = this.host.config.store.terminal
        if (event.type === 'mousedown') {
            if (event.which === 1) {
                this.host.cancelMultifocus()
            }
            if (event.which === 2) {
                if (terminal.pasteOnMiddleClick) {
                    this.host.paste()
                }
                event.preventDefault()
                event.stopPropagation()
                return
            }
            if (event.which === 3 || event.which === 1 && event.ctrlKey) {
                // Right-click is off and the app tracks the mouse: xterm has reported
                // the press and listens for the release on `document`, so leave both
                // events alone. Decided on the press, as the app may change modes in response.
                this.rightClickLeftToApp = terminal.rightClick === 'off' && frontend.isMouseTrackingActive()
                if (!this.rightClickLeftToApp) {
                    this.host.rightMouseDown(event)
                }
                return
            }
        }
        if (event.type === 'mouseup') {
            if (event.which === 2) {
                // WebKitGTK pastes the primary selection on the release unless it's cancelled,
                // on top of the paste above. Left alone, that native paste is the OS behaviour.
                if (terminal.pasteOnMiddleClick) {
                    event.preventDefault()
                }
                return
            }
            if (event.which === 3 || event.which === 1 && event.ctrlKey) {
                if (!this.rightClickLeftToApp) {
                    this.host.rightMouseUp(event)
                }
                return
            }
        }
        if (event.type === 'mousewheel') {
            let wheelDeltaY = 0

            if ('wheelDeltaY' in event) {
                wheelDeltaY = (event as unknown as WheelEvent)['wheelDeltaY']
            } else {
                wheelDeltaY = (event as unknown as WheelEvent).deltaY
            }

            if (event.altKey) {
                event.preventDefault()
                const delta = Math.round(wheelDeltaY / 50)
                this.host.sendInput((delta > 0 ? '\u001bOA' : '\u001bOB').repeat(Math.abs(delta)))
            }
        }
    }
}
