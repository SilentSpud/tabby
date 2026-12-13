import { For, Show, createMemo, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { ConfigService, HotkeysService, PlatformService, tooltip, useService, useTranslate, _, type Hotkey, type HotkeyDescription } from 'tabby-core'
import { MultiHotkeyInput, type NormalizedHotkey } from './multiHotkeyInput.component'
import './hotkeySettingsTab.component.scss'

_('Search hotkeys')

function toHotkeyIdentifier (hotkey: string[] | string): string {
    return Array.isArray(hotkey) ? hotkey.join('$#!') : hotkey
}

/** Reads `config.store.hotkeys.<id>` (ids may be dotted, e.g. `profile.xyz`) */
export function readHotkeys (store: any, id: string): (string | string[])[] {
    let ptr: any = store.hotkeys
    for (const token of id.split('.')) {
        ptr = ptr?.[token]
        if (ptr == null) {
            return []
        }
    }
    return Array.isArray(ptr) ? ptr : []
}

/** Writes `config.store.hotkeys.<id>`, creating intermediate objects */
export function writeHotkeys (store: any, id: string, hotkeys: NormalizedHotkey[]): void {
    let ptr: any = store
    let prop = 'hotkeys'
    for (const token of id.split(/\./g)) {
        if (ptr[prop] == null || typeof ptr[prop] !== 'object' || Array.isArray(ptr[prop])) {
            ptr[prop] = {}
        }
        ptr = ptr[prop]
        prop = token
    }
    ptr[prop] = hotkeys.map(hotkey =>
        hotkey.strokes.length === 1 && Array.isArray(hotkey.strokes)
            ? hotkey.strokes[0]
            : hotkey.strokes,
    )
}

/** "Hotkeys" settings page (was `HotkeySettingsTabComponent`) */
export function HotkeySettingsTab (): JSX.Element {
    const t = useTranslate()
    const config = useService(ConfigService)
    const platform = useService(PlatformService)
    const hotkeysService = useService(HotkeysService)
    const [filter, setFilter] = createSignal('')
    const [descriptions, setDescriptions] = createSignal<HotkeyDescription[]>([])
    hotkeysService.getHotkeyDescriptions().then(setDescriptions)

    const duplicates = createMemo(() => {
        const all = Object.values(config.store.hotkeys)
            .filter((value: unknown) => Array.isArray(value))
            .flat()
            .map((hotkey: string | string[]) => toHotkeyIdentifier(hotkey))
        return new Set(all.filter(hotkey => all.indexOf(hotkey) !== all.lastIndexOf(hotkey)))
    })

    const getHotkeys = (id: string): Hotkey[] =>
        readHotkeys(config.store, id).map(strokes => ({ strokes, isDuplicate: duplicates().has(toHotkeyIdentifier(strokes)) }))

    const setHotkeys = (id: string, hotkeys: NormalizedHotkey[]) => {
        writeHotkeys(config.store, id, hotkeys)
        config.save()
    }

    const matches = (hotkey: HotkeyDescription, query: string): boolean => {
        const s = hotkey.name + hotkey.id + getHotkeys(hotkey.id).map(h => h.strokes).toString()
        return s.toLowerCase().includes(query.toLowerCase())
    }

    return <div class='hotkey-settings-tab'>
        <h3 class='mb-3'>{t('Hotkeys')}</h3>

        <div class='input-group mb-4'>
            <div class='input-group-text'><i class='nf nf-fw nf-fa-magnifying_glass' /></div>
            <input class='form-control' type='search' placeholder={t('Search hotkeys')}
                value={filter()} onInput={e => setFilter(e.currentTarget.value)} />
        </div>

        <div class='mb-3'>
            <For each={descriptions()}>{hotkey =>
                <Show when={!filter() || matches(hotkey, filter())}>
                    <div class='row align-items-center' data-hotkey-id={hotkey.id}>
                        <div class='col-7 py-2 hotkey-name-cell'>
                            <span ref={tooltip(hotkey.id)} onClick={() => platform.setClipboard({ text: hotkey.id })}>{t(hotkey.name)}</span>
                        </div>
                        <div class='col-5 pe-3'>
                            <MultiHotkeyInput hotkeys={getHotkeys(hotkey.id)} onHotkeysChange={v => setHotkeys(hotkey.id, v)} />
                        </div>
                    </div>
                </Show>
            }</For>
        </div>
    </div>
}
