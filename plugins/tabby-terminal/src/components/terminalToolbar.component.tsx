import { Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { AppService, Button, SplitTabComponent, draggable, useService, useTranslate } from 'tabby-core'
import type { BaseTerminalTabComponent } from '../api/baseTerminalTab.component'
import './terminalToolbar.component.css'

/** Props of {@link TerminalToolbar}. */
export interface TerminalToolbarProps {
    tab: BaseTerminalTabComponent<any>
    class?: string
    /** Toolbar contents (was `ng-content`) */
    children?: JSX.Element
}

/**
 * The toolbar of terminal tabs with `enableToolbar` (was `terminal-toolbar`):
 * a drag handle for split panes, the subclass' buttons and the pin button.
 * Render it as a child of {@link BaseTerminalTabView}, which positions it.
 */
export function TerminalToolbar (props: TerminalToolbarProps): JSX.Element {
    const t = useTranslate()
    const app = useService(AppService)
    const tab = () => props.tab

    const shouldShowDragHandle = () => {
        const parent = tab().topmostParent
        if (!(parent instanceof SplitTabComponent)) {
            return false
        }
        parent.layoutVersion.track()
        return parent.getAllTabs().length > 1
    }

    return <div
        class={['terminal-toolbar', props.class]}
        onMouseEnter={() => tab().showToolbar()}
        onMouseLeave={() => tab().hideToolbar()}
    >
        <div class='content'>
            <Show when={shouldShowDragHandle()}>
                <i
                    class='nf nf-fa-grip_vertical drag-handle'
                    ref={draggable({
                        data: () => tab(),
                        group: 'app-tabs',
                        onDragStart: () => app.emitTabDragStarted(tab()),
                        onDragEnd: () => setTimeout(() => {
                            app.emitTabDragEnded()
                            app.emitTabsChanged()
                        }),
                    })}
                />
            </Show>

            {props.children}

            <Show when={tab().enableToolbar}>
                <Button
                    variant='ghost'
                    size='sm'
                    onClick={() => tab().togglePinToolbar()}
                    onMouseEnter={() => tab().showToolbar()}
                    onMouseLeave={() => tab().hideToolbar()}
                >
                    <i class='nf nf-fa-thumbtack' />
                    <span>{tab().pinToolbar ? t('Unpin') : t('Pin')}</span>
                </Button>
            </Show>
        </div>
    </div>
}
