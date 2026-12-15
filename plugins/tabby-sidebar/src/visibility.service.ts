import { Injectable } from 'tabby-core'
import { Subject } from 'rxjs'

/** `shown`; `collapsed` to a strip that expands it; `hidden` entirely, back through the hotkey or the command */
export type SidebarMode = 'shown'|'collapsed'|'hidden'

const MODES: readonly SidebarMode[] = ['shown', 'collapsed', 'hidden']

/**
 * Whether the sidebar is shown, collapsed or hidden (#12).
 *
 * Neither is switching the plugin off. `sidebarPlus.enabled` unmounts the
 * component: the filter and the selection are lost, and every press would be
 * a synced `config.save()`. Here the component stays mounted and is only taken
 * off the screen, so bringing it back finds everything where it was.
 *
 * Per machine, in localStorage, like the tree's width: having room on a laptop
 * screen says nothing about the desktop the config syncs to.
 */
@Injectable({ providedIn: 'root' })
export class SidebarPlusVisibilityService {
    /** Emits whether the tree is off the screen on every change. */
    readonly changed = new Subject<boolean>()

    private _mode: SidebarMode = readMode()

    get mode (): SidebarMode {
        return this._mode
    }

    /** The tree is off the screen, collapsed or hidden. */
    get hidden (): boolean {
        return this._mode !== 'shown'
    }

    /** Show or hide entirely; a collapsed sidebar is shown. */
    toggle (): void {
        this.setMode(this._mode === 'shown' ? 'hidden' : 'shown')
    }

    toggleCollapsed (): void {
        this.setMode(this._mode === 'shown' ? 'collapsed' : 'shown')
    }

    setHidden (hidden: boolean): void {
        this.setMode(hidden ? 'hidden' : 'shown')
    }

    setMode (mode: SidebarMode): void {
        if (mode === this._mode) {
            return
        }
        this._mode = mode
        window.localStorage.sidebarPlusMode = mode
        delete window.localStorage.sidebarPlusHidden
        this.changed.next(this.hidden)
    }
}

function readMode (): SidebarMode {
    const stored = window.localStorage.sidebarPlusMode
    if (MODES.includes(stored)) {
        return stored
    }
    // Before collapsing existed, the toggle hotkey's state
    return window.localStorage.sidebarPlusHidden === '1' ? 'hidden' : 'shown'
}
