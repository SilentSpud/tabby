import './iconPickerModal.component.scss'
import { createSignal, For, onCleanup, Show } from 'solid-js'
import { Portal } from '@solidjs/web'
import { ConfigService, PartialProfile, PartialProfileGroup, Profile, ProfileGroup, ProfilesService, useActiveModal, useService, useTranslate } from 'tabby-core'
import { loadIconEntries, PickerIcon } from '../icons'
import { sanitizeSvgIcon } from '../svgSanitizer'
import { SidebarPlusNoticesService } from '../notices.service'
import { SidebarWorkspace } from '../configProvider'
import { SidebarPlusI18nService } from '../i18n'
import { clampInViewport } from '../viewport'
import { ProfileIcon } from './profileIcon'

const MAX_RECENT_ICONS = 20

export interface IconPickerModalProps {
    /** Exactly one of the three is set, matching whichever menu opened the picker. */
    profile?: PartialProfile<Profile>|null
    group?: PartialProfileGroup<ProfileGroup>|null
    workspace?: SidebarWorkspace|null
}

/**
 * The icon picker — favorites, recents, search across the vendored icon sets
 * (including dashboard-icons' light/dark variants), a custom-SVG import, and
 * the per-tile favorite toggle — opened on a profile, a folder, or a
 * workspace.
 *
 * Applies the icon itself, then closes with no value; Close and Escape
 * dismiss. Deliberately loads nothing on open: `loadIconEntries()` (lazy
 * chunks of several MB) is only awaited on the first search.
 */
export function IconPickerModal (props: IconPickerModalProps) {
    const modal = useActiveModal<void>()
    const config = useService(ConfigService)
    const profilesService = useService(ProfilesService)
    const i18n = useService(SidebarPlusI18nService)
    const notices = useService(SidebarPlusNoticesService)
    const t = useTranslate()

    const [iconQuery, setIconQuery] = createSignal('')
    const [iconMatches, setIconMatches] = createSignal<PickerIcon[]>([])
    const [showCustomSvgInput, setShowCustomSvgInput] = createSignal(false)
    const [customSvgText, setCustomSvgText] = createSignal('')
    const [customSvgError, setCustomSvgError] = createSignal<string|null>(null)
    /** The icon a right-click opened the pin/unpin menu on, or null. */
    const [iconMenu, setIconMenu] = createSignal<{ icon: string, x: number, y: number }|null>(null)

    const recentIcons = (): string[] => config.store.sidebarPlus?.recentIcons ?? []
    const favoriteIcons = (): string[] => config.store.sidebarPlus?.favoriteIcons ?? []
    const isFavoriteIcon = (icon: string) => favoriteIcons().includes(icon)

    const onIconContextMenu = (event: MouseEvent, icon: string) => {
        event.preventDefault()
        event.stopPropagation()
        setIconMenu({ icon, x: event.clientX, y: event.clientY })
    }

    // Closes the favorite menu on any click outside it
    const onDocumentClick = (event: MouseEvent) => {
        if (!(event.target as HTMLElement).closest?.('.icon-context-menu')) {
            setIconMenu(null)
        }
    }
    document.addEventListener('click', onDocumentClick)
    onCleanup(() => document.removeEventListener('click', onDocumentClick))

    const toggleFavoriteIcon = (icon: string, event: Event) => {
        event.preventDefault()
        event.stopPropagation()
        config.store.sidebarPlus ??= {}
        const favorites: string[] = [...favoriteIcons()]
        const index = favorites.indexOf(icon)
        if (index === -1) {
            favorites.push(icon)
        } else {
            favorites.splice(index, 1)
        }
        config.store.sidebarPlus.favoriteIcons = favorites
        config.save()
    }

    const onIconQueryChange = async (value: string) => {
        setIconQuery(value)
        const q = value.trim().toLowerCase()
        if (!q) {
            setIconMatches([])
            return
        }
        const entries = await loadIconEntries()
        if (iconQuery().trim().toLowerCase() !== q) {
            return
        }
        setIconMatches(entries
            .filter(e => e.name.includes(q) || e.searchTerms?.some(term => term.includes(q)))
            .slice(0, 40))
    }

    const recordRecentIcon = (icon: string) => {
        config.store.sidebarPlus ??= {}
        const recent: string[] = (config.store.sidebarPlus.recentIcons ?? []).filter((i: string) => i !== icon)
        recent.unshift(icon)
        config.store.sidebarPlus.recentIcons = recent.slice(0, MAX_RECENT_ICONS)
    }

    const updateWorkspaces = (fn: (target: SidebarWorkspace) => void) => {
        config.store.sidebarPlus ??= {}
        const workspaces: SidebarWorkspace[] = config.store.sidebarPlus.workspaces ?? []
        const target = workspaces.find(w => w.id === props.workspace!.id)
        if (target) {
            fn(target)
        }
        config.store.sidebarPlus.workspaces = workspaces
    }

    const applyIcon = async (icon: string) => {
        if (props.profile) {
            const profile = props.profile
            profile.icon = icon
            await profilesService.writeProfile(profile)
        } else if (props.group) {
            await profilesService.writeProfileGroup({ id: props.group.id, icon } as PartialProfileGroup<ProfileGroup>)
        } else if (props.workspace) {
            updateWorkspaces(target => { target.icon = icon })
        } else {
            return
        }
        recordRecentIcon(icon)
        await config.save()
        modal.close()
    }

    const selectIconVariant = (value: string, event: Event) => {
        // Its own handler so the click does not also reach the tile, which
        // would re-apply the tile's default variant right after this one.
        event.preventDefault()
        event.stopPropagation()
        void applyIcon(value)
    }

    const applyCustomSvg = async () => {
        const result = sanitizeSvgIcon(customSvgText())
        if (!result.ok || !result.svg) {
            setCustomSvgError(result.error ? i18n.t(result.error.message, result.error.params) : i18n.t('SVG rejected.'))
            return
        }
        setCustomSvgError(null)
        if (result.warning) {
            notices.notice(i18n.t(result.warning.message, result.warning.params))
        }
        await applyIcon(result.svg)
    }

    /** Offered only for a workspace — folders/profiles have no "back to no icon" entry. */
    const clearWorkspaceIcon = async () => {
        if (!props.workspace) {
            return
        }
        updateWorkspaces(target => { delete target.icon })
        await config.save()
        modal.close()
    }

    const close = () => modal.dismiss()

    const Tile = (p: { icon: string, title: string, variants?: PickerIcon['variants'] }) =>
        <a class='icon-picker-item' href='#' title={p.title}
            onClick={e => { e.preventDefault(); void applyIcon(p.icon) }}
            onContextMenu={e => onIconContextMenu(e, p.icon)}>
            <ProfileIcon icon={p.icon} />
            <Show when={p.variants}>
                <div class='icon-picker-variant-dots'>
                    <For each={p.variants}>{v =>
                        <a class={['icon-picker-variant-dot', {
                            'variant-light': v.key === 'light',
                            'variant-dark': v.key === 'dark',
                            'variant-default': v.key === 'default',
                        }]} href='#'
                        title={v.key === 'light' ? t('Light variant') : v.key === 'dark' ? t('Dark variant') : t('Default variant')}
                        onClick={e => selectIconVariant(v.value, e)} />
                    }</For>
                </div>
            </Show>
        </a>

    // The favorite menu is a nested floating element: clamped to the window
    // once rendered at its real size.
    const placeMenu = (el: HTMLElement) => {
        setTimeout(() => {
            const menu = iconMenu()
            if (!menu || !el.isConnected) {
                return
            }
            const { x, y } = clampInViewport(el, menu.x, menu.y)
            el.style.left = `${x}px`
            el.style.top = `${y}px`
        })
    }

    return <>
        <div class='modal-header'>
            <h5 class='modal-title'>{t('Choose an icon')}</h5>
            <button class='btn-close' onClick={close} />
        </div>
        <div class='modal-body icon-picker-modal'>
            <Show when={props.workspace?.icon}>
                <a class='small d-block mb-1' href='#' onClick={e => { e.preventDefault(); void clearWorkspaceIcon() }}>{t('Remove the icon')}</a>
            </Show>
            <Show when={!iconQuery()}>
                <div class='text-muted small'>{t('Favorites')}</div>
                <Show when={favoriteIcons().length} fallback={
                    <div class='icon-picker-empty'>{t('Right-click an icon: "Add to favorites"')}</div>
                }>
                    <div class='icon-picker-grid'>
                        <For each={favoriteIcons()}>{c => <Tile icon={c} title={c} />}</For>
                    </div>
                </Show>
                <Show when={recentIcons().length}>
                    <div class='text-muted small'>{t('Recently used')}</div>
                    <div class='icon-picker-grid'>
                        <For each={recentIcons()}>{c => <Tile icon={c} title={c} />}</For>
                    </div>
                </Show>
            </Show>
            <input class='form-control form-control-sm mb-1 mt-1' type='text'
                value={iconQuery()}
                placeholder={t('Search (e.g. server, folder, star...)')}
                onInput={e => void onIconQueryChange(e.currentTarget.value)} />
            <Show when={iconMatches().length}>
                <div class='icon-picker-grid'>
                    <For each={iconMatches()}>{e => <Tile icon={e.value} title={e.name} variants={e.variants} />}</For>
                </div>
            </Show>
            <hr />
            <div class='icon-picker-custom'>
                <a class='small' href='#' onClick={e => { e.preventDefault(); setShowCustomSvgInput(!showCustomSvgInput()) }}>{t('Import from an SVG...')}</a>
                <Show when={showCustomSvgInput()}>
                    <textarea class='form-control form-control-sm mt-1' rows='3'
                        value={customSvgText()}
                        placeholder='<svg viewBox="0 0 24 24">...</svg>'
                        onInput={e => setCustomSvgText(e.currentTarget.value)} />
                    <Show when={customSvgError()}>
                        <div class='text-danger small mt-1'>{customSvgError()}</div>
                    </Show>
                    <button class='btn btn-sm btn-secondary mt-1' onClick={() => applyCustomSvg()}>{t('Apply the SVG')}</button>
                </Show>
            </div>
        </div>
        <div class='modal-footer'>
            <button class='btn btn-primary' onClick={close}>{t('Close')}</button>
        </div>
        {/* Outside the scrolling grids, which would clip it */}
        <Show when={iconMenu()}>{menu =>
            <Portal>
                <div class='icon-context-menu' ref={placeMenu}
                    style={{ left: `${menu().x}px`, top: `${menu().y}px` }}
                    onClick={e => e.stopPropagation()}>
                    <a class='group-context-menu-item' href='#' onClick={e => {
                        toggleFavoriteIcon(menu().icon, e)
                        setIconMenu(null)
                    }}>
                        <ProfileIcon class='me-2' icon={menu().icon} />
                        {isFavoriteIcon(menu().icon) ? t('Remove from favorites') : t('Add to favorites')}
                    </a>
                </div>
            </Portal>
        }</Show>
    </>
}
