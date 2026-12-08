import { Injectable } from '@angular/core'
import { Observable, Subject, Subscription } from 'rxjs'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { TerminalDecorator, BaseTerminalTabComponent, BaseTerminalProfile } from 'tabby-terminal'
import { ShellType, TerminalTabComponent } from 'tabby-local'
import { physicalToCss, quotePath, rectContains } from './pathQuote'

interface FileDrop {
    paths: string[]
    /** CSS pixels relative to the webview */
    x: number
    y: number
}

let drops$: Observable<FileDrop>|null = null

/**
 * One webview listener shared by all terminals. With Tauri's native drag-drop handling on,
 * the webview gets no DOM `drop` with file paths, only this event.
 */
function fileDrops (): Observable<FileDrop> {
    if (!drops$) {
        const subject = new Subject<FileDrop>()
        drops$ = subject
        getCurrentWebview().onDragDropEvent(event => {
            if (event.payload.type === 'drop') {
                const { x, y } = physicalToCss(event.payload.position, window.devicePixelRatio)
                subject.next({ paths: event.payload.paths, x, y })
            }
        }).catch(error => {
            console.error('Could not listen for file drops', error)
        })
    }
    return drops$
}

/** @hidden */
@Injectable()
export class TauriPathDropDecorator extends TerminalDecorator {
    attach (terminal: BaseTerminalTabComponent<BaseTerminalProfile>): void {
        setTimeout(() => {
            // Keep the DOM from navigating to dropped files
            this.subscribeUntilDetached(terminal, terminal.frontend?.dragOver$.subscribe(event => {
                event.preventDefault()
            }))
            this.subscribeUntilDetached(terminal, terminal.frontend?.drop$.subscribe(event => {
                event.preventDefault()
            }))
            const subscription: Subscription = fileDrops().subscribe(drop => {
                if (this.isDropTarget(terminal, drop)) {
                    for (const path of drop.paths) {
                        this.injectPath(terminal, path)
                    }
                }
            })
            this.subscribeUntilDetached(terminal, subscription)
        })
    }

    private isDropTarget (terminal: BaseTerminalTabComponent<BaseTerminalProfile>, drop: FileDrop): boolean {
        const element: HTMLElement|undefined = terminal.element.nativeElement
        if (!element?.isConnected) {
            return false
        }
        // Inactive tabs and split panes stay in the DOM; ask what is actually under the cursor
        const hit = document.elementFromPoint(drop.x, drop.y)
        if (hit) {
            return element.contains(hit)
        }
        return rectContains(element.getBoundingClientRect(), drop)
    }

    private injectPath (terminal: BaseTerminalTabComponent<BaseTerminalProfile>, path: string) {
        let data = quotePath(path, this.getShellType(terminal)) + ' '

        if (terminal.config.store.terminal.bracketedPaste && terminal.frontend?.supportsBracketedPaste()) {
            data = `\x1b[200~${data}\x1b[201~`
        }

        terminal.sendInput(data)
    }

    private getShellType (terminal: BaseTerminalTabComponent<BaseTerminalProfile>): ShellType {
        const profileShellType = terminal instanceof TerminalTabComponent ? terminal.profile.options.shellType : null
        return profileShellType ?? 'unix'
    }
}
