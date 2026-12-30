import { Injectable, Inject } from '../di'
import { EventEmitter } from '../reactive'
import { Observable, Subject, filter } from 'rxjs'
import { HotkeyDescription, HotkeyProvider } from '../api/hotkeyProvider'
import { KeyEventData, getKeyName, Keystroke, KeyName, getKeystrokeName, metaKeyName, altKeyName, WheelStepDamper } from './hotkeys.util'
import { ConfigService } from './config.service'
import { HostAppService, Platform } from '../api/hostApp'
import { hostInfo } from '../hostInfo'

function deprecate<T extends (...args: any[]) => any> (fn: T, message: string): T {
    let warned = false
    return function (this: any, ...args: any[]) {
        if (!warned) {
            warned = true
            console.warn(`DeprecationWarning: ${message}`)
        }
        return fn.apply(this, args)
    } as T
}

interface PastKeystroke {
    keystroke: Keystroke
    time: number
}

const WHEEL_EVENT_INTERVAL_MS = 250
const HANDLED_EVENT_NAMES = ['keydown', 'keyup', 'wheel', 'mouseup', 'auxclick']

/** Turns key, wheel and middle click events into the configured hotkeys. */
@Injectable({ providedIn: 'root' })
export class HotkeysService {
    /** @hidden @deprecated Use `keyEvent$`: subscribing here is redirected to it */
    key = new EventEmitter<KeyboardEvent|WheelEvent|MouseEvent>()

    /** @hidden @deprecated Use `hotkey$`: subscribing here is redirected to it */
    matchedHotkey = new EventEmitter<string>()

    /**
     * Fired for each recognized hotkey
     */
    get unfilteredHotkey$ (): Observable<string> { return this._hotkey }

    /**
     * Fired for each recognized hotkey
     */
    get hotkey$ (): Observable<string> {
        return this._hotkey.pipe(filter(() => {
            return document.querySelectorAll('input:focus').length === 0
        }))
    }

    /**
     * Fired for once hotkey is released
     */
    get hotkeyOff$ (): Observable<string> { return this._hotkeyOff }

    /**
     * Fired for each singular key
     */
    get key$ (): Observable<KeyName> { return this._key }

    /**
     * Fired for each key event
     */
    get keyEvent$ (): Observable<KeyboardEvent|WheelEvent|MouseEvent> { return this._keyEvent }

    /**
     * Fired for each singular key combination
     */
    get keystroke$ (): Observable<Keystroke> { return this._keystroke }

    private _hotkey = new Subject<string>()
    private _hotkeyOff = new Subject<string>()
    private _keyEvent = new Subject<KeyboardEvent|WheelEvent|MouseEvent>()
    private _key = new Subject<KeyName>()
    private _keystroke = new Subject<Keystroke>()
    private disabledLevel = 0
    private hotkeyDescriptions: HotkeyDescription[] = []

    private pressedKeys = new Set<KeyName>()
    private pressedKeyTimestamps = new Map<KeyName, number>()
    private pressedHotkey: string|null = null
    private pressedKeystroke: Keystroke|null = null
    private lastKeystrokes: PastKeystroke[] = []
    private recognitionPhase = true
    private suppressNextKeyupKeystroke = false
    private lastEventTimestamp = 0
    private lastWheelTimestamp: number|null = null
    private wheelDamper = new WheelStepDamper()

    private constructor (
        private config: ConfigService,
        @Inject(HotkeyProvider) private hotkeyProviders: HotkeyProvider[],
        hostApp: HostAppService,
    ) {
        this.config.ready$.toPromise().then(async () => {
            const hotkeys = await this.getHotkeyDescriptions()
            this.hotkeyDescriptions = hotkeys

            const registerEvent = (
                eventType: 'keydown'|'keyup'|'wheel'|'mouseup'|'auxclick',
                filterEvent?: (event: KeyboardEvent|WheelEvent|MouseEvent) => boolean,
            ) => {
                const isWheel = eventType === 'wheel'
                document.addEventListener(eventType, event => {
                    if (filterEvent && !filterEvent(event)) {
                        return
                    }
                    this._keyEvent.next(event)
                    const claimed = this.pushKeyEvent(eventType, event)
                    // A claimed wheel would also scroll the terminal (or zoom the page in a browser)
                    if (isWheel ? claimed : hostApp.platform === Platform.Web && this.matchActiveHotkey(true) !== null) {
                        event.preventDefault()
                        event.stopPropagation()
                    }
                }, isWheel ? { capture: true, passive: false } : undefined)
            }

            registerEvent('keydown')
            registerEvent('keyup')
            registerEvent('wheel')
            registerEvent('mouseup', event => 'button' in event && event.button === 1)
            registerEvent('auxclick', event => 'button' in event && event.button === 1)
        })

        // deprecated
        this.matchedHotkey.subscribe = deprecate(s => this.hotkey$.subscribe(s), 'matchedHotkey is deprecated, use hotkey$')
        this.key.subscribe = deprecate(s => this.keyEvent$.subscribe(s), 'key is deprecated, use keyEvent$')
    }

    /**
     * Adds a new key event to the buffer
     *
     * @param eventName - DOM event name
     * @param nativeEvent - event object
     * @returns whether the event completed a hotkey
     */
    pushKeyEvent (eventName: string, nativeEvent: KeyboardEvent|WheelEvent|MouseEvent): boolean {
        // Anything else (keypress, most notably) describes a keystroke this already
        // saw as a keydown, and would match - and so fire - the same hotkey again.
        if (!HANDLED_EVENT_NAMES.includes(eventName)) {
            return false
        }
        if (nativeEvent.timeStamp === this.lastEventTimestamp) {
            return false
        }

        nativeEvent['event'] = eventName

        const eventData = {
            ctrlKey: nativeEvent.ctrlKey,
            metaKey: nativeEvent.metaKey,
            altKey: nativeEvent.altKey,
            shiftKey: nativeEvent.shiftKey,
            code: 'code' in nativeEvent ? nativeEvent.code : '',
            key: 'key' in nativeEvent ? nativeEvent.key : '',
            deltaX: 'deltaX' in nativeEvent ? nativeEvent.deltaX : undefined,
            deltaY: 'deltaY' in nativeEvent ? nativeEvent.deltaY : undefined,
            deltaMode: 'deltaMode' in nativeEvent ? nativeEvent.deltaMode : undefined,
            button: 'button' in nativeEvent ? nativeEvent.button : undefined,
            eventName,
            time: nativeEvent.timeStamp,
            registrationTime: performance.now(),
        }

        for (const [key, time] of this.pressedKeyTimestamps.entries()) {
            if (time < performance.now() - 2000) {
                this.removePressedKey(key)
            }
        }

        const keyName = getKeyName(eventData)

        // During hotkey recording, ignore additional wheel events for a short interval
        if (eventName === 'wheel' && !this.isEnabled()) {
            if (this.lastWheelTimestamp !== null && nativeEvent.timeStamp - this.lastWheelTimestamp < WHEEL_EVENT_INTERVAL_MS) {
                return false
            }
            this.lastWheelTimestamp = nativeEvent.timeStamp
        }

        const isRepeat = eventName === 'keydown' && (nativeEvent as KeyboardEvent).repeat
        if (eventName === 'keydown') {
            this.addPressedKey(keyName, eventData)
            this.recognitionPhase = true
            if (!(nativeEvent as KeyboardEvent).repeat) {
                this.suppressNextKeyupKeystroke = false
            }
            this.updateModifiers(eventData)
        }
        if (eventName === 'keyup') {
            const shouldSuppressKeystroke = this.suppressNextKeyupKeystroke
            this.suppressNextKeyupKeystroke = false
            const keystroke = getKeystrokeName([...this.pressedKeys])
            if (!shouldSuppressKeystroke && keystroke && this.recognitionPhase) {
                this._keystroke.next(keystroke)
                this.lastKeystrokes.push({
                    keystroke,
                    time: performance.now(),
                })
                this.recognitionPhase = false
            }
            this.pressedKeys.clear()
            this.pressedKeyTimestamps.clear()
            this.removePressedKey(keyName)
        }
        let wheelStep = true
        if (eventName === 'wheel' || eventName === 'mouseup' || eventName === 'auxclick') {
            this.updateModifiers(eventData)
            this.addPressedKey(keyName, eventData)
            const keystroke = getKeystrokeName([...this.pressedKeys])
            if (eventName === 'wheel') {
                wheelStep = this.wheelDamper.step(keystroke, eventData, nativeEvent.timeStamp)
            }
            this._keystroke.next(keystroke)
            this.lastKeystrokes.push({
                keystroke,
                time: performance.now(),
            })
            this.pressedKeystroke = keystroke
            this.recognitionPhase = true
            this.suppressNextKeyupKeystroke = true
        }

        if (this.pressedKeys.size) {
            this.pressedKeystroke = getKeystrokeName([...this.pressedKeys])
        } else {
            this.pressedKeystroke = null
        }

        const matched = this.matchActiveHotkey()
        {
            if (matched) {
                // Holding a toggle's keys would otherwise flip it with every auto-repeat
                const repeatBlocked = isRepeat && !this.getHotkeyDescription(matched)?.repeat
                // A damped wheel event is still the hotkey's, it just doesn't fire it
                if (repeatBlocked) {
                    this.recognitionPhase = false
                } else if (this.recognitionPhase && wheelStep) {
                    this.emitHotkeyOn(matched)
                    if (eventName === 'wheel' || eventName === 'mouseup' || eventName === 'auxclick') {
                        this.emitHotkeyOff(matched)
                    }
                }
            } else if (this.pressedHotkey) {
                this.emitHotkeyOff(this.pressedHotkey)
            }
        }

        this._key.next(getKeyName(eventData))

        if (hostInfo.platform === 'darwin' && eventData.metaKey && eventName === 'keydown' && !['Ctrl', 'Shift', altKeyName, metaKeyName, 'Enter'].includes(keyName)) {
            // macOS will swallow non-modified keyups if Cmd is held down
            this.pushKeyEvent('keyup', nativeEvent)
        }

        if (eventName === 'wheel' || eventName === 'mouseup' || eventName === 'auxclick') {
            this.recognitionPhase = false
            this.pressedKeys.clear()
            this.pressedKeyTimestamps.clear()
            this.pressedKeystroke = null
        }

        this.lastEventTimestamp = nativeEvent.timeStamp
        return matched !== null
    }

    /** The keystrokes typed so far plus the one being held; empty when no key is down. */
    getCurrentKeystrokes (): Keystroke[] {
        if (!this.pressedKeystroke) {
            return []
        }
        return [...this.lastKeystrokes.map(x => x.keystroke), this.pressedKeystroke]
    }

    /** The hotkey the current keystrokes complete, or null; `partial` also matches an unfinished sequence. */
    matchActiveHotkey (partial = false): string|null {
        if (!this.isEnabled() || !this.pressedKeystroke) {
            return null
        }
        const matches: {
            id: string,
            sequence: string[],
        }[] = []

        const currentSequence = this.getCurrentKeystrokes()

        const config = this.getHotkeysConfig()
        for (const id in config) {
            for (const sequence of config[id]) {
                if (currentSequence.length < sequence.length) {
                    continue
                }
                if (sequence[sequence.length - 1] !== this.pressedKeystroke) {
                    continue
                }

                let lastIndex = 0
                let matched = true
                for (const item of sequence) {
                    const nextOffset = currentSequence.slice(lastIndex).findIndex(
                        x => x.toLowerCase() === item.toLowerCase(),
                    )
                    if (nextOffset === -1) {
                        matched = false
                        break
                    }
                    lastIndex += nextOffset
                }

                if (partial ? lastIndex > 0 : matched) {
                    matches.push({
                        id,
                        sequence,
                    })
                }
            }
        }

        matches.sort((a, b) => b.sequence.length - a.sequence.length)
        if (!matches.length) {
            return null
        }
        if (matches[0].sequence.length > 1) {
            this.clearCurrentKeystrokes()
        }
        return matches[0].id
    }

    /** Discards the pressed keys and the sequence typed so far. */
    clearCurrentKeystrokes (): void {
        this.lastKeystrokes = []
        this.pressedKeys.clear()
        this.pressedKeyTimestamps.clear()
        this.pressedKeystroke = null
        this.pressedHotkey = null
    }

    /** The registered description of a hotkey id. */
    getHotkeyDescription (id: string): HotkeyDescription {
        return this.hotkeyDescriptions.filter((x) => x.id === id)[0]
    }

    /** Undoes one {@link disable}. */
    enable (): void {
        this.disabledLevel--
    }

    /** Stops hotkey matching, for instance while recording one. Calls nest. */
    disable (): void {
        this.disabledLevel++
    }

    /** Whether every `disable` has been undone. */
    isEnabled (): boolean {
        return this.disabledLevel === 0
    }

    /** The bindable actions of all enabled {@link HotkeyProvider}s. */
    async getHotkeyDescriptions (): Promise<HotkeyDescription[]> {
        return (
            await Promise.all(
                this.config.enabledServices(this.hotkeyProviders)
                    .map(async x => x.provide()),
            )
        ).reduce((a, b) => a.concat(b))
    }

    private updateModifiers (event: KeyEventData) {
        for (const [prop, key] of Object.entries({
            ctrlKey: 'Ctrl',
            metaKey: metaKeyName,
            altKey: altKeyName,
            shiftKey: 'Shift',
        })) {
            if (!event[prop] && this.pressedKeys.has(key)) {
                this.removePressedKey(key)
            }
            if (event[prop] && !this.pressedKeys.has(key)) {
                this.addPressedKey(key, event)
            }
        }
    }

    private emitHotkeyOn (hotkey: string) {
        if (this.pressedHotkey) {
            if (this.pressedHotkey !== hotkey) {
                this.emitHotkeyOff(this.pressedHotkey)
            }
        }
        console.debug('Matched hotkey', hotkey)
        this._hotkey.next(hotkey)
        this.pressedHotkey = hotkey
        this.recognitionPhase = false
    }

    private emitHotkeyOff (hotkey: string) {
        console.debug('Unmatched hotkey', hotkey)
        this._hotkeyOff.next(hotkey)
        this.pressedHotkey = null
    }

    private getHotkeysConfig () {
        return this.getHotkeysConfigRecursive(this.config.store.hotkeys)
    }

    private getHotkeysConfigRecursive (branch: any) {
        const keys = {}
        for (const key in branch) {
            let value = branch[key]
            if (value instanceof Object && !(value instanceof Array)) {
                const subkeys = this.getHotkeysConfigRecursive(value)
                for (const subkey in subkeys) {
                    keys[key + '.' + subkey] = subkeys[subkey]
                }
            } else {
                if (typeof value === 'string') {
                    value = [value]
                }
                if (!(value instanceof Array)) {
                    continue
                }
                if (value.length > 0) {
                    value = value.map((item: string | string[]) => typeof item === 'string' ? [item] : item)
                    keys[key] = value
                }
            }
        }
        return keys
    }

    private addPressedKey (keyName: KeyName, eventData: KeyEventData) {
        this.pressedKeys.add(keyName)
        this.pressedKeyTimestamps.set(keyName, eventData.registrationTime)
    }

    private removePressedKey (key: KeyName) {
        this.pressedKeys.delete(key)
        this.pressedKeyTimestamps.delete(key)
    }
}
