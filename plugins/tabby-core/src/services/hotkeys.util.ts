import { hostInfo } from '../hostInfo'

/** Name of the Meta key on this OS, as used in keystrokes. */
export const metaKeyName = {
    darwin: '⌘',
    win32: 'Win',
    linux: 'Super',
}[hostInfo.platform] ?? 'Super'

/** Name of the Alt key on this OS, as used in keystrokes. */
export const altKeyName = {
    darwin: '⌥',
    win32: 'Alt',
    linux: 'Alt',
}[hostInfo.platform] ?? 'Alt'

/** The fields of a keyboard, mouse or wheel event used to name keystrokes. */
export interface KeyEventData {
    ctrlKey?: boolean
    metaKey?: boolean
    altKey?: boolean
    shiftKey?: boolean
    key?: string
    code?: string
    deltaX?: number
    deltaY?: number
    deltaMode?: number
    button?: number
    eventName: string
    time: number
    registrationTime: number
}

const REGEX_LATIN_KEYNAME = /^[A-Za-z]$/

/** A single key's name, such as `Ctrl` or `WheelUp`. */
export type KeyName = string
/** Keys held together, joined with `-`, such as `Ctrl-Shift-T`. */
export type Keystroke = string

export function getKeyName (event: KeyEventData): KeyName {
    if (event.eventName === 'mouseup' || event.eventName === 'auxclick') {
        if (event.button === 1) {
            return 'MiddleClick'
        }
        return 'Mouse'
    }

    if (event.eventName === 'wheel') {
        const deltaX = event.deltaX ?? 0
        const deltaY = event.deltaY ?? 0
        if (Math.abs(deltaY) >= Math.abs(deltaX) && deltaY !== 0) {
            return deltaY < 0 ? 'WheelUp' : 'WheelDown'
        }
        if (deltaX !== 0) {
            return deltaX < 0 ? 'WheelLeft' : 'WheelRight'
        }
        return 'Wheel'
    }

    let key: string
    if (event.key === 'Control') {
        key = 'Ctrl'
    } else if (event.key === 'Meta') {
        key = metaKeyName
    } else if (event.key === 'Alt') {
        key = altKeyName
    } else if (event.key === 'Shift') {
        key = 'Shift'
    } else if (event.key === '`') {
        key = '`'
    } else if (event.key === '~') {
        key = '~'
    } else {
        key = event.code ?? ''
        if (event.key && REGEX_LATIN_KEYNAME.test(event.key)) {
            // Handle Dvorak etc via the reported "character" instead of the scancode
            key = event.key.toUpperCase()
        } else {
            key = key.replace('Key', '')
            key = key.replace('Arrow', '')
            key = key.replace('Digit', '')
            key = {
                Comma: ',',
                Period: '.',
                Slash: '/',
                Backslash: '\\',
                IntlBackslash: '`',
                Minus: '-',
                Equal: '=',
                Semicolon: ';',
                Quote: '\'',
                BracketLeft: '[',
                BracketRight: ']',
            }[key] ?? key
        }
    }
    return key
}

export function getKeystrokeName (keys: KeyName[]): Keystroke {
    const strictOrdering: KeyName[] = ['Ctrl', metaKeyName, altKeyName, 'Shift']
    keys = [
        ...strictOrdering.map(x => keys.find(k => k === x)).filter(x => !!x) as KeyName[],
        ...keys.filter(k => !strictOrdering.includes(k)),
    ]
    return keys.join('-')
}

const WHEEL_DELTA_MODE_PX = [1, 40, 800]
const WHEEL_STEP_PX = 50
const WHEEL_STEP_INTERVAL_MS = 120
const WHEEL_GESTURE_GAP_MS = 250

/**
 * Decides which wheel events of a gesture count as a hotkey step. Trackpads (and pinch,
 * which arrives as Ctrl+wheel) send dozens of small events per gesture, so after the
 * first one it waits for a notch's worth of movement, at a bounded rate.
 */
export class WheelStepDamper {
    private keystroke: Keystroke|null = null
    private accumulated = 0
    private lastEventTime = -Infinity
    private lastStepTime = -Infinity

    step (keystroke: Keystroke, event: Pick<KeyEventData, 'deltaX'|'deltaY'|'deltaMode'>, time: number): boolean {
        const newGesture = keystroke !== this.keystroke || time - this.lastEventTime > WHEEL_GESTURE_GAP_MS
        this.keystroke = keystroke
        this.lastEventTime = time
        const delta = Math.max(Math.abs(event.deltaX ?? 0), Math.abs(event.deltaY ?? 0))
        this.accumulated = (newGesture ? 0 : this.accumulated) + delta * (WHEEL_DELTA_MODE_PX[event.deltaMode ?? 0] ?? 1)
        if (!newGesture && (this.accumulated < WHEEL_STEP_PX || time - this.lastStepTime < WHEEL_STEP_INTERVAL_MS)) {
            return false
        }
        this.accumulated = 0
        this.lastStepTime = time
        return true
    }
}
