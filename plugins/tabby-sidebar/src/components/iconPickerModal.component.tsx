import './iconPickerModal.component.css'
import { createSignal, For, Show } from 'solid-js'
import { Button, ConfigService, ContextMenuItem, Input, ToggleGroup, ModalBody, ModalCloseButton, ModalFooter, ModalHeader, ModalTitle, PartialProfile, PointContextMenu, PartialProfileGroup, Profile, ProfileGroup, ProfilesService, Separator, Textarea, useActiveModal, useService, useTranslate } from 'tabby-core'
import { IconSource, loadIconEntries, PickerIcon } from '../icons'
import { sanitizeSvgIcon } from '../svgSanitizer'
import { SidebarPlusNoticesService } from '../notices.service'
import { SidebarWorkspace } from '../configProvider'
import { SidebarPlusI18nService } from '../i18n'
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
 * dismiss. Deliberately loads nothing on open: `loadIconEntries()` (assets
 * of several MB) is only awaited on the first search of a source.
 */
export function IconPickerModal (props: IconPickerModalProps) {
    const modal = useActiveModal<void>()
    const config = useService(ConfigService)
    const profilesService = useService(ProfilesService)
    const i18n = useService(SidebarPlusI18nService)
    const notices = useService(SidebarPlusNoticesService)
    const t = useTranslate()

    const [iconQuery, setIconQuery] = createSignal('')
    const [iconSource, setIconSource] = createSignal<IconSource>('icons')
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

    const toggleFavoriteIcon = (icon: string) => {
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
        const source = iconSource()
        let entries: PickerIcon[]
        try {
            entries = await loadIconEntries(source)
        } catch (error) {
            console.error('[tabby-sidebar] Could not load the icons:', error)
            return
        }
        if (iconQuery().trim().toLowerCase() !== q || iconSource() !== source) {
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
        <div class='icon-picker-tile' onContextMenu={e => onIconContextMenu(e, p.icon)}>
            <button type='button' class='icon-picker-item' title={p.title} aria-label={p.title} onClick={() => void applyIcon(p.icon)}>
                <ProfileIcon icon={p.icon} />
            </button>
            <Show when={p.variants}>
                <div class='icon-picker-variant-dots'>
                    <For each={p.variants}>{v => {
                        const label = () => v.key === 'light' ? t('Light variant') : v.key === 'dark' ? t('Dark variant') : t('Default variant')
                        return <button type='button' class={['icon-picker-variant-dot', {
                            'variant-light': v.key === 'light',
                            'variant-dark': v.key === 'dark',
                            'variant-default': v.key === 'default',
                        }]}
                        title={label()}
                        aria-label={label()}
                        onClick={e => selectIconVariant(v.value, e)} />
                    }}</For>
                </div>
            </Show>
        </div>

    return <>
        <ModalHeader>
            <ModalTitle>{t('Choose an icon')}</ModalTitle>
            <ModalCloseButton onClick={close} />
        </ModalHeader>
        <ModalBody class='icon-picker-modal'>
            <Show when={props.workspace?.icon}>
                <Button variant='link' size='sm' class='tw:mb-1 tw:px-0' onClick={() => void clearWorkspaceIcon()}>{t('Remove the icon')}</Button>
            </Show>
            <Show when={!iconQuery()}>
                <div class='tw:text-muted-foreground tw:text-sm'>{t('Favorites')}</div>
                <Show when={favoriteIcons().length} fallback={
                    <div class='icon-picker-empty'>{t('Right-click an icon: "Add to favorites"')}</div>
                }>
                    <div class='icon-picker-grid'>
                        <For each={favoriteIcons()}>{c => <Tile icon={c} title={c} />}</For>
                    </div>
                </Show>
                <Show when={recentIcons().length}>
                    <div class='tw:text-muted-foreground tw:text-sm'>{t('Recently used')}</div>
                    <div class='icon-picker-grid'>
                        <For each={recentIcons()}>{c => <Tile icon={c} title={c} />}</For>
                    </div>
                </Show>
            </Show>
            <Input class='tw:h-7 tw:px-2 tw:my-1'
                value={iconQuery()}
                placeholder={t('Search (e.g. server, folder, star...)')}
                onInput={e => void onIconQueryChange(e.currentTarget.value)} />
            <ToggleGroup
                class='tw:mb-1'
                aria-label={t('Icon set')}
                value={iconSource()}
                options={[{ value: 'icons' as IconSource, label: t('Icons') }, { value: 'logos' as IconSource, label: t('Service logos') }]}
                onChange={source => {
                    setIconSource(source)
                    void onIconQueryChange(iconQuery())
                }}
            />
            <Show when={iconMatches().length}>
                <div class='icon-picker-grid'>
                    <For each={iconMatches()}>{e => <Tile icon={e.value} title={e.name} variants={e.variants} />}</For>
                </div>
            </Show>
            <Separator class='tw:my-4' />
            <div class='icon-picker-custom'>
                <Button variant='link' size='sm' class='tw:px-0' aria-expanded={showCustomSvgInput() ? 'true' : 'false'} onClick={() => setShowCustomSvgInput(!showCustomSvgInput())}>{t('Import from an SVG...')}</Button>
                <Show when={showCustomSvgInput()}>
                    <Textarea class='tw:mt-1 tw:min-h-0 tw:px-2 tw:py-1' rows='3'
                        value={customSvgText()}
                        placeholder='<svg viewBox="0 0 24 24">...</svg>'
                        onInput={e => setCustomSvgText(e.currentTarget.value)} />
                    <Show when={customSvgError()}>
                        <div class='tw:text-destructive tw:text-sm tw:mt-1'>{customSvgError()}</div>
                    </Show>
                    <Button variant='secondary' size='sm' class='tw:mt-1' onClick={() => applyCustomSvg()}>{t('Apply the SVG')}</Button>
                </Show>
            </div>
        </ModalBody>
        <ModalFooter>
            <Button onClick={close}>{t('Close')}</Button>
        </ModalFooter>
        <Show keyed when={iconMenu()}>{menu =>
            <PointContextMenu x={menu.x} y={menu.y} onClose={() => setIconMenu(null)}>
                <ContextMenuItem onSelect={() => toggleFavoriteIcon(menu.icon)}>
                    <ProfileIcon icon={menu.icon} />
                    {isFavoriteIcon(menu.icon) ? t('Remove from favorites') : t('Add to favorites')}
                </ContextMenuItem>
            </PointContextMenu>
        }</Show>
    </>
}
