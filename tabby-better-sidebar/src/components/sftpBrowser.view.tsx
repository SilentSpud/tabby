import '../jsxTags'
import { createComponent, createEffect, createRoot, For, onCleanup, runWithOwner, Show } from 'solid-js'
import { insert, registerDelegatedRoot, unregisterDelegatedRoot, type JSX } from '@solidjs/web'
import { autofocus, Injector, InjectorProvider, useService } from 'tabby-core'
import { SidebarPlusI18nService } from '../i18n'
import { SidebarPlusSftpBrowserComponent } from './sftpBrowser.component'

/**
 * The sidebar's SFTP file list, rendered into the controller's own host
 * element (`ctrl.element`, a `sidebar-plus-sftp-browser`).
 *
 * The controller (sftpBrowser.component.ts) holds every handler and field;
 * this is the old pug template. Reads go through the controller (a
 * ReactiveController), so they re-render after every gesture, timer and
 * SFTP answer the way Angular's change detection did.
 */
export function SidebarPlusSftpBrowserView (props: { ctrl: SidebarPlusSftpBrowserComponent }): JSX.Element {
    const ctrl = props.ctrl
    const i18n = useService(SidebarPlusI18nService)
    const t = (key: string, params?: Record<string, any>) => i18n.t(key, params)

    // Host bindings: tabindex only with the clipboard option on.
    createEffect(() => ctrl.clipboardEnabled, enabled => {
        if (enabled) {
            ctrl.element.setAttribute('tabindex', '-1')
        } else {
            ctrl.element.removeAttribute('tabindex')
        }
    })

    // Was @HostListener('document:click'/'document:keydown'). Called through
    // the prototype, so that a keystroke typed in a terminal does not
    // re-render every browser: only what the handlers actually change does.
    const proto = SidebarPlusSftpBrowserComponent.prototype
    const onClick = (e: MouseEvent) => proto.onDocumentClick.call(ctrl, e)
    const onKeydown = (e: KeyboardEvent) => proto.onDocumentKeydown.call(ctrl, e)
    document.addEventListener('click', onClick)
    document.addEventListener('keydown', onKeydown)
    onCleanup(() => {
        document.removeEventListener('click', onClick)
        document.removeEventListener('keydown', onKeydown)
    })

    // Was ngAfterViewChecked: clamps a floating menu that just opened. Called
    // unwrapped (through the prototype) so that the call itself does not
    // schedule another render; it only writes when a menu was flagged.
    createEffect(() => ctrl.$version.track(), () => {
        SidebarPlusSftpBrowserComponent.prototype.ngAfterViewChecked.call(ctrl)
    })

    const sentinel = (el: HTMLElement) => {
        if (typeof IntersectionObserver !== 'function') {
            return
        }
        // After the element is in the document, so the observer finds its root
        queueMicrotask(() => { ctrl.loadMoreSentinelRef = { nativeElement: el } })
        onCleanup(() => { ctrl.loadMoreSentinelRef = undefined })
    }

    const sortCaret = (on: () => boolean) => <Show when={on()}>
        <i class={['fa fa-fw fas sort-indicator', { 'fa-caret-up': !ctrl.sortDescending, 'fa-caret-down': ctrl.sortDescending }]} />
    </Show>

    const menuPos = () => ({ left: `${ctrl.backgroundMenuX}px`, top: `${ctrl.backgroundMenuY}px` })

    return <>
        <div class='sftp-toolbar d-flex align-items-center'>
            <Show when={ctrl.editingPath !== null}>
                <input
                    class='form-control form-control-sm flex-grow-1'
                    type='text'
                    ref={autofocus}
                    value={ctrl.editingPath ?? ''}
                    onInput={e => { ctrl.editingPath = e.currentTarget.value }}
                    onKeyDown={e => {
                        if (e.key === 'Enter') {
                            ctrl.confirmPath()
                        } else if (e.key === 'Escape') {
                            ctrl.editingPath = null
                        }
                    }}
                    onBlur={() => { ctrl.editingPath = null }}
                />
            </Show>
            <Show when={ctrl.editingPath === null}>
                <div class='sftp-breadcrumb flex-grow-1' onDblClick={() => ctrl.editPath()} title={t('Double-click to type a path')}>
                    <a class='crumb' onClick={() => ctrl.goRoot()}>/</a>
                    <For each={ctrl.pathSegments}>{segment =>
                        <a class='crumb' onClick={() => ctrl.navigate(segment.path)}>{segment.name}</a>
                    }</For>
                </div>
            </Show>
            <button
                class='btn btn-link btn-sm sftp-tool sftp-favorites-button'
                type='button'
                aria-haspopup='true'
                aria-expanded={ctrl.favoritesMenuOpen ? 'true' : 'false'}
                onClick={e => ctrl.toggleFavoritesMenu(e)}
                title={t('Favorite folders')}
            >
                <div class={['fa fa-fw fa-star', { fas: ctrl.isCurrentFavorite, far: !ctrl.isCurrentFavorite }]} />
            </button>
            <Show when={ctrl.editingPath === null}>
                <button class='btn btn-link btn-sm sftp-tool' type='button' onClick={() => ctrl.editPath()} title={t('Type the path by hand')}>
                    <div class='fa fa-fw fas fa-pen' />
                </button>
            </Show>
            <button class='btn btn-link btn-sm sftp-tool' type='button' onClick={() => ctrl.navigate(ctrl.path)} title={t('Refresh')}>
                <div class='fa fa-fw fas fa-sync-alt' />
            </button>
            <Show when={!ctrl.showFilter}>
                <button class='btn btn-link btn-sm sftp-tool' type='button' onClick={() => { ctrl.showFilter = true }} title={t('Filter the list')}>
                    <div class='fa fa-fw fas fa-filter' />
                </button>
            </Show>
            <button class='btn btn-link btn-sm sftp-tool' type='button' onClick={() => ctrl.openCreateDirectoryModal()} title={t('New remote folder')}>
                <div class='fa fa-fw fas fa-folder-plus' />
            </button>
            <button class='btn btn-link btn-sm sftp-tool' type='button' onClick={() => ctrl.upload()} title={t('Send files to the server')}>
                <div class='fa fa-fw fas fa-file-upload' />
            </button>
            <button class='btn btn-link btn-sm sftp-tool' type='button' onClick={() => ctrl.uploadFolder()} title={t('Send a folder to the server')}>
                <div class='fa fa-fw fas fa-file-import' />
            </button>
        </div>

        <Show when={ctrl.showFilter}>
            <div class='sftp-filter-bar d-flex align-items-center'>
                <input
                    class='form-control form-control-sm flex-grow-1'
                    type='text'
                    placeholder={t('Filter...')}
                    ref={autofocus}
                    value={ctrl.filterText}
                    onInput={e => {
                        ctrl.filterText = e.currentTarget.value
                        ctrl.onFilterChange()
                    }}
                    onKeyDown={e => e.key === 'Escape' && ctrl.clearFilter()}
                />
                <button class='btn btn-link btn-sm sftp-tool' type='button' onClick={() => ctrl.clearFilter()} title={t('Clear the filter')}>
                    <div class='fa fa-fw fas fa-times' />
                </button>
            </div>
        </Show>

        <div
            class={['sftp-body', { 'sftp-drop-here': ctrl.dropInCurrentDirectory }]}
            onDragOver={e => ctrl.onDragOver(e)}
            onDragLeave={e => ctrl.onDragLeave(e)}
            onDrop={e => ctrl.onDrop(e)}
            onContextMenu={e => ctrl.onBackgroundContextMenu(e)}
            onClick={e => ctrl.clearSelectionFromBackground(e)}
        >
            <Show when={ctrl.sftp} fallback={<div class='sftp-message'>{t('Connecting...')}</div>}>
                <Show when={ctrl.fileList !== null} fallback={<div class='sftp-message'>{t('Loading...')}</div>}>
                    <div class={['sftp-grid', { 'with-col-borders': ctrl.showColumnBorders, 'with-zebra': ctrl.showZebra }]}>
                        <div class='sftp-row sftp-header-row' style={{ 'grid-template-columns': ctrl.gridTemplate }}>
                            <div class='cell-icon' />
                            <div class='cell-name sortable' onClick={() => ctrl.sortByName()} title={t('Sort by this column')}>
                                {t('Name')}
                                {sortCaret(() => ctrl.isSortedByName)}
                            </div>
                            <For each={ctrl.visibleColumns}>{column =>
                                <div
                                    class={['cell-value', { 'cell-right': !!column.numeric, sortable: !!ctrl.sortKeyForColumn(column) }]}
                                    onClick={() => ctrl.onHeaderClick(column)}
                                    title={column.description}
                                >
                                    {column.label}
                                    {sortCaret(() => ctrl.sortKeyForColumn(column) === ctrl.sortKey)}
                                </div>
                            }</For>
                        </div>

                        <Show when={ctrl.canGoUp}>
                            <div
                                class={['sftp-row sftp-row-up', { 'sftp-drop-target': ctrl.dropOnUpRow }]}
                                style={{ 'grid-template-columns': ctrl.gridTemplate }}
                                onClick={() => ctrl.goUp()}
                                title={t('Go up one level')}
                            >
                                <div class='cell-icon'><div class='fa fa-fw fas fa-level-up-alt' /></div>
                                <div class='cell-name'>..</div>
                                <For each={ctrl.visibleColumns}>{() => <div class='cell-value' />}</For>
                            </div>
                        </Show>

                        <For each={ctrl.visibleRows}>{(row, i) =>
                            <div
                                class={['sftp-row', {
                                    'sftp-zebra': i() % 2 === 1,
                                    'sftp-dim': row.hidden,
                                    'sftp-selected': ctrl.isSelected(row.item),
                                    'sftp-preparing': ctrl.isDragPreparing(row.item),
                                    'sftp-drop-target': ctrl.isDropTarget(row.item),
                                    'sftp-drag-source': ctrl.isDragSource(row.item),
                                }]}
                                style={{ 'grid-template-columns': ctrl.gridTemplate }}
                                data-path={row.item.fullPath}
                                draggable='true'
                                onDragStart={e => ctrl.onDragStart(row.item, e)}
                                onDragEnd={e => ctrl.onDragEnd(e)}
                                onClick={e => ctrl.select(row.item, e)}
                                onDblClick={() => ctrl.openItem(row.item)}
                                onContextMenu={e => ctrl.showContextMenu(row.item, e)}
                                title={row.tooltip}
                            >
                                <div class='cell-icon'><i class={['fa-fw', row.icon]} /></div>
                                <div class='cell-name'>
                                    {row.item.name}
                                    <Show when={ctrl.isDragPreparing(row.item)}>
                                        <span class='sftp-preparing-note'>{t('preparing...')}</span>
                                    </Show>
                                </div>
                                <For each={row.cells}>{(cell, c) =>
                                    <div class={['cell-value', { 'cell-right': !!ctrl.visibleColumns[c()]?.numeric }]} title={cell}>{cell}</div>
                                }</For>
                            </div>
                        }</For>

                        <Show when={ctrl.hasMoreRows}>
                            <div class='sftp-load-more' ref={sentinel}>{t('… {n} more items', { n: ctrl.remainingRowCount })}</div>
                        </Show>
                    </div>
                </Show>
                <Show when={ctrl.filterFoundNothing}>
                    <div class='sftp-message'>{t('No file matches the filter.')}</div>
                </Show>
            </Show>
        </div>

        <Show when={ctrl.backgroundMenuOpen}>
            <div class='sftp-floating-menu' style={menuPos()}>
                <a class='menu-item' onClick={() => ctrl.createDirectoryFromMenu()}>
                    <div class='fa fa-fw fas fa-folder-plus me-2' /><span>{t('Create a folder')}</span>
                </a>
                <a class='menu-item' onClick={() => ctrl.createFileFromMenu()}>
                    <div class='fa fa-fw fas fa-file-circle-plus me-2' /><span>{t('Create a file')}</span>
                </a>
                <Show when={ctrl.clipboardEnabled}>
                    <a class='menu-item' onClick={() => ctrl.pasteFromMenu()} title={t('Paste files copied here, or copied in your file manager')}>
                        <div class='fa fa-fw fas fa-paste me-2' /><span>{t('Paste')}</span>
                    </a>
                </Show>
                <div class='menu-separator' />
                <a class='menu-item' onClick={() => ctrl.openDisplayMenu()}>
                    <div class='fa fa-fw fas fa-table-columns me-2' /><span>{t('Display settings')}</span>
                </a>
            </div>
        </Show>

        <Show when={ctrl.displayMenuOpen}>
            <div class='sftp-floating-menu' style={menuPos()}>
                <div class='menu-title'>{t('Columns')}</div>
                <div class='menu-item menu-item-disabled'>
                    <div class='menu-check'>✓</div><span>{t('Name')}</span>
                </div>
                <For each={ctrl.availableColumns} keyed={c => c.id}>{column =>
                    <a class='menu-item' onClick={() => ctrl.toggleColumn(column())} title={column().description}>
                        <div class='menu-check'>{ctrl.isColumnVisible(column()) ? '✓' : ''}</div>
                        <span>{column().description}</span>
                    </a>
                }</For>
                <div class='menu-separator' />
                <div class='menu-title'>{t('Sort by')}</div>
                <For each={ctrl.sortOptions} keyed={o => o.key}>{option =>
                    <a class='menu-item' onClick={() => ctrl.sortBy(option().key)}>
                        <div class='menu-check'>{option().key === ctrl.sortKey ? (ctrl.sortDescending ? '▼' : '▲') : ''}</div>
                        <span>{option().label}</span>
                    </a>
                }</For>
                <div class='menu-separator' />
                <For each={ctrl.displayToggles} keyed={o => o.key}>{toggle =>
                    <a class='menu-item' onClick={() => ctrl.toggleDisplayOption(toggle().key)}>
                        <div class='menu-check'>{ctrl.isToggleOn(toggle().key) ? '✓' : ''}</div>
                        <span>{toggle().label}</span>
                    </a>
                }</For>
            </div>
        </Show>

        <Show when={ctrl.favoritesMenuOpen}>
            <div class='sftp-floating-menu sftp-favorites-menu' style={menuPos()}>
                <div class='menu-title'>{t('Favorites')}</div>
                <Show when={!ctrl.profileId}>
                    <div class='menu-item menu-item-disabled'><span>{t('Favorites are saved per profile, and this session has none.')}</span></div>
                </Show>
                <Show when={ctrl.profileId && !ctrl.favorites.length}>
                    <div class='menu-item menu-item-disabled'><span>{t('No favorites yet — add the current folder below.')}</span></div>
                </Show>
                <For each={ctrl.favorites} keyed={false}>{fav =>
                    <div class='menu-item favorite-item' onClick={() => ctrl.goToFavorite(fav())} title={fav()}>
                        <div class='menu-check'>★</div>
                        <span class='favorite-path'>{fav()}</span>
                        <span class='favorite-remove' title={t('Remove from favorites')} onClick={e => {
                            ctrl.removeFavorite(fav())
                            e.stopPropagation()
                        }}>
                            <div class='fa fa-fw fas fa-times' />
                        </span>
                    </div>
                }</For>
                <Show when={ctrl.profileId}>
                    <div class='menu-separator' />
                    <a class='menu-item' onClick={() => ctrl.toggleCurrentFavorite()}>
                        <div class='menu-check'>{ctrl.isCurrentFavorite ? '★' : '☆'}</div>
                        <span>{ctrl.isCurrentFavorite ? t('Remove the current folder') : t('Add the current folder')}</span>
                    </a>
                </Show>
            </div>
        </Show>
    </>
}

/** A browser as held by SidebarPlusSftpPanelCacheService: the controller, its host element and its Solid root. */
export interface SftpPanelRef {
    readonly instance: SidebarPlusSftpBrowserComponent
    readonly element: HTMLElement
    dispose (): void
}

/**
 * Builds a browser: instantiates the controller, lets `init` set its inputs
 * (session, path, labels) and mounts the view in its own root, owned by no
 * component, into the controller's host element. Was `createComponent()`.
 * `ngOnInit()` (which opens the SFTP channel) is left to the first attach,
 * as Angular ran it on the first change detection pass.
 */
export function createSftpBrowserPanel (injector: Injector, init: (instance: SidebarPlusSftpBrowserComponent) => void): SftpPanelRef {
    const instance = injector.instantiate(SidebarPlusSftpBrowserComponent)
    init(instance)
    let disposeRoot: () => void = () => null
    runWithOwner(null, () => {
        createRoot(dispose => {
            disposeRoot = dispose
            const content = createComponent(InjectorProvider, {
                value: injector,
                get children () {
                    return createComponent(SidebarPlusSftpBrowserView, { ctrl: instance })
                },
            })
            insert(instance.element, () => content)
        })
    })
    // The panel moves between hosts (sidebar, dock) and sits detached while
    // cached, so it cannot count on an ancestor render root for Solid's
    // delegated events (click, dblclick, input...): it is its own root. A
    // nesting root still sees the event afterwards, resuming from here.
    registerDelegatedRoot(instance.element)
    return {
        instance,
        element: instance.element,
        dispose: () => {
            disposeRoot()
            unregisterDelegatedRoot(instance.element)
            instance.element.remove()
            instance.ngOnDestroy()
        },
    }
}
