import { createSignal, For, Show } from 'solid-js'
import {
    ALL_LANGUAGES, Dropdown, ModalService, Nav, NotificationsService, Toggle, TranslateService,
    autofocus, tooltip, useActiveModal, useObservable, useService, useTranslate,
} from 'tabby-core'
import { BOOTSTRAP_DATA, type BootstrapData } from './boot/boot'

function DemoModal (props: { name: string }) {
    const modal = useActiveModal<string>()
    const t = useTranslate()
    const [value, setValue] = createSignal(props.name)
    return <>
        <div class='modal-header'><h3 class='m-0'>{t('Rename')}</h3></div>
        <div class='modal-body'>
            <input class='form-control' ref={autofocus({ select: true })} value={value()} onInput={e => setValue(e.currentTarget.value)}
                onKeyDown={e => e.key === 'Enter' && modal.close(value())} />
        </div>
        <div class='modal-footer'>
            <button class='btn btn-primary' onClick={() => modal.close(value())}>{t('Save')}</button>
            <button class='btn btn-secondary' onClick={() => modal.dismiss()}>{t('Cancel')}</button>
        </div>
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

    return <div class='container py-4 selectable' style={{ 'max-width': '800px' }}>
        <h1 class='tabby-title text-start mb-3'>{name()}</h1>
        <Show when={data.safeModeReason}>
            <div class='alert alert-danger'>Safe mode: {String(data.safeModeReason)}</div>
        </Show>
        <Nav value={tab()} onChange={setTab}>
            <Nav.List class='nav-tabs mb-3'>
                <Nav.Link value='primitives'>Primitives</Nav.Link>
                <Nav.Link value='plugins'>{t('Plugins')}</Nav.Link>
            </Nav.List>
            <Nav.Content value='primitives'>
                <div class='d-flex gap-2 align-items-center mb-3'>
                    <button class='btn btn-primary' onClick={rename} ref={tooltip(() => t('Rename'))}>{t('Rename')}</button>
                    <button class='btn btn-secondary' onClick={() => notifications.info(t('Copied'), name())}>Toast</button>
                    <button class='btn btn-danger' onClick={() => notifications.error('Something failed', 'details')}>Error toast</button>
                    <Dropdown>
                        <Dropdown.Toggle class='btn btn-secondary' caret>{t('Language')}</Dropdown.Toggle>
                        <Dropdown.Menu class='overflow-auto' style={{ 'max-height': '50vh' }}>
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
                <ul class='list-group'>
                    <For each={data.installedPlugins}>
                        {plugin => <li class='list-group-item d-flex'>
                            <span>{plugin.packageName}</span>
                            <span class='ms-auto text-muted'>{plugin.isBuiltin ? 'built-in' : plugin.version}</span>
                        </li>}
                    </For>
                </ul>
            </Nav.Content>
        </Nav>
    </div>
}
