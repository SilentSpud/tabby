import { For, createSignal, onCleanup } from 'solid-js'
import { dynamic } from '@solidjs/web'
import type { JSX } from '@solidjs/web'
import { Button, ConfigService, HotkeysService, Kbd, KbdGroup, ModalBody, ModalFooter, ModalHeader, ModalTitle, Progress, useActiveModal, useService, useSubscription, useTranslate, type Keystroke } from 'tabby-core'
import './hotkeyInputModal.component.css'

const INPUT_TIMEOUT = 1000

const Host = dynamic(() => 'hotkey-input-modal')

/**
 * Records a key sequence; closes with `Keystroke[]` one second after the last
 * key, or is dismissed with Cancel. Open it with `{ keyboard: false }` so that
 * Escape can be recorded.
 */
export function HotkeyInputModal (): JSX.Element {
    const t = useTranslate()
    const modal = useActiveModal<Keystroke[]>()
    const hotkeys = useService(HotkeysService)
    const config = useService(ConfigService)
    const [value, setValue] = createSignal<Keystroke[]>([])
    const [timeoutProgress, setTimeoutProgress] = createSignal(0)
    const strokes: Keystroke[] = []
    let lastKeyEvent: number|null = null

    hotkeys.clearCurrentKeystrokes()
    hotkeys.disable()
    useSubscription(hotkeys.keyEvent$, event => {
        if (event instanceof KeyboardEvent) {
            event.preventDefault()
            event.stopPropagation()
        }
    })
    useSubscription(hotkeys.keystroke$, keystroke => {
        lastKeyEvent = performance.now()
        strokes.push(keystroke)
        setValue([...strokes])
    })

    const interval = setInterval(() => {
        if (!lastKeyEvent) {
            return
        }
        const progress = Math.min(100, (performance.now() - lastKeyEvent) * 100 / INPUT_TIMEOUT)
        setTimeoutProgress(progress)
        if (progress === 100) {
            clearInterval(interval)
            modal.close([...strokes])
        }
    }, 25)

    onCleanup(() => {
        clearInterval(interval)
        hotkeys.clearCurrentKeystrokes()
        hotkeys.enable()
    })

    return <Host class={['hotkey-input-modal', { animated: !!config.store.accessibility.animations }]}>
        <ModalHeader>
            <ModalTitle>{t('Press the key now')}</ModalTitle>
        </ModalHeader>
        <ModalBody class='tw:p-0'>
            <KbdGroup class='tw:flex tw:h-14 tw:gap-2 tw:p-3' data-testid='hotkey-strokes'>
                <For each={value()}>{stroke => <Kbd class='stroke tw:h-8 tw:px-2.5 tw:text-xl tw:text-foreground'>{stroke}</Kbd>}</For>
            </KbdGroup>
            <Progress class='tw:mb-4 tw:h-1 tw:rounded-none' barClass='tw:bg-info tw:transition-none' value={timeoutProgress()} />
        </ModalBody>
        <ModalFooter>
            <Button variant='outline' onClick={() => modal.dismiss()}>{t('Cancel')}</Button>
        </ModalFooter>
    </Host>
}
