/** VK_NONAME, which some Windows IMEs put on the keydown events they synthesize */
const VK_NONAME = 252

/**
 * Whether a keydown is one that a Windows streaming or voice IME (e.g. Doubao) synthesized
 * during a composition. xterm.js's CompositionHelper only lets CapsLock (20), Process (229)
 * and the modifiers (16-18) through while composing; any other keydown finalizes the
 * composition, so the preedit gets sent early and the committed text then arrives again.
 *
 * xterm 6 sets `_keyDownSeen` before calling the custom key handler and returns before
 * CompositionHelper.keydown when the handler returns false, so dropping the event there
 * leaves the composition alone.
 */
export function isWindowsIMESyntheticKeyDown (isWindows: boolean, event: Pick<KeyboardEvent, 'type'|'keyCode'|'isComposing'>): boolean {
    return isWindows && event.type === 'keydown' && event.keyCode === VK_NONAME && event.isComposing
}
