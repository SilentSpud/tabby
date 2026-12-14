import { createSignal, For, Show } from 'solid-js'
import {
    ALL_LANGUAGES, Alert, Button, Dropdown, Input, List, ListItem, ModalBody, ModalFooter, ModalHeader, ModalService, ModalTitle, Nav,
    NotificationsService, Toggle, TranslateService, autofocus, buttonVariants, tooltip, useActiveModal, useObservable, useService, useTranslate,
} from 'tabby-core'
import { BOOTSTRAP_DATA, type BootstrapData } from './boot/boot'

function DemoModal (props: { name: string }) {
    const modal = useActiveModal<string>()
    const t = useTranslate()
    const [value, setValue] = createSignal(props.name)
    return <>
        <ModalHeader><ModalTitle>{t('Rename')}</ModalTitle></ModalHeader>
        <ModalBody>
            <Input ref={autofocus({ select: true })} value={value()} onInput={e => setValue(e.currentTarget.value)}
                onKeyDown={e => e.key === 'Enter' && modal.close(value())} />
        </ModalBody>
        <ModalFooter>
            <Button onClick={() => modal.close(value())}>{t('Save')}</Button>
            <Button variant='secondary' onClick={() => modal.dismiss()}>{t('Cancel')}</Button>
        </ModalFooter>
    </>
}

/**
 * Shown until a plugin provides `ROOT_COMPONENT` (the ported app root), so
 * `bun run dev:frontend` in a browser shows the UI primitives working with the theme.
 */
export function DevShell () {
    const data = useService<BootstrapData>(BOOTSTRAP_DATA)
    const modals = useService(ModalService)
    const notifications = useService(NotificationsService)
    const translate = useService(TranslateService)
    const t = useTranslate()
    const lang = useObservable(translate.lang$, translate.currentLang)
    const [name, setName] = createSignal('Tabby')
    const [tab, setTab] = createSignal('primitives')
    const [flag, setFlag] = createSignal(true)

    const rename = async () => {
        const result = await modals.open<{ name: string }, string>(DemoModal, { name: name() }).result.catch(() => null)
        if (result) {
            setName(result)
            notifications.notice(t('Saved'))
        }
    }

    return <div class='selectable tw:mx-auto tw:px-3' style={{ 'max-width': '800px', 'padding-block': '1.5rem' }}>
        <h1 class='tabby-title tw:text-left tw:mb-4'>{name()}</h1>
        <Show when={data.safeModeReason}>
            <Alert variant='destructive'>Safe mode: {String(data.safeModeReason)}</Alert>
        </Show>
        <Nav value={tab()} onChange={setTab}>
            <Nav.List class='tw:mb-4'>
                <Nav.Link value='primitives'>Primitives</Nav.Link>
                <Nav.Link value='plugins'>{t('Plugins')}</Nav.Link>
            </Nav.List>
            <Nav.Content value='primitives'>
                <div class='tw:flex tw:gap-2 tw:items-center tw:mb-4'>
                    <Button onClick={rename} ref={tooltip(() => t('Rename'))}>{t('Rename')}</Button>
                    <Button variant='secondary' onClick={() => notifications.info(t('Copied'), name())}>Toast</Button>
                    <Button variant='destructive' onClick={() => notifications.error('Something failed', 'details')}>Error toast</Button>
                    <Dropdown>
                        <Dropdown.Toggle class={buttonVariants({ variant: 'secondary' })} caret>{t('Language')}</Dropdown.Toggle>
                        <Dropdown.Menu class='tw:overflow-auto' style={{ 'max-height': '50vh' }}>
                            <For each={ALL_LANGUAGES}>
                                {item => <Dropdown.Item active={lang() === item.code} onSelect={() => translate.use(item.code)}>
                                    {item.name}
                                </Dropdown.Item>}
                            </For>
                        </Dropdown.Menu>
                    </Dropdown>
                </div>
                <div class='form-line'>
                    <div class='header'>
                        <div class='title'>{t('Enabled')}</div>
                        <div class='description'>{flag() ? 'on' : 'off'}</div>
                    </div>
                    <Toggle checked={flag()} onChange={setFlag} />
                </div>
            </Nav.Content>
            <Nav.Content value='plugins'>
                <List>
                    <For each={data.installedPlugins}>
                        {plugin => <ListItem>
                            <span>{plugin.packageName}</span>
                            <span class='tw:ms-auto tw:text-muted-foreground'>{plugin.isBuiltin ? 'built-in' : plugin.version}</span>
                        </ListItem>}
                    </For>
                </List>
            </Nav.Content>
        </Nav>
    </div>
}
