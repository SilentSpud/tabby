/* eslint-disable solid/no-innerhtml -- only bundled SVG icons (`?raw` imports) are inserted as HTML */
import { For, Show } from 'solid-js'
import { LocaleService, autofocus, dropZone, formatDate, formatFileSize, useService, useTranslate } from 'tabby-core'
import timesIcon from '../../../tabby-core/src/icons/times.svg?raw'
import type { SFTPPanelComponent } from './sftpPanel.component'
import './sftpPanel.component.scss'
import { CWD_DETECTION_HELP_URL } from '../config'

export interface SFTPPanelViewProps {
    panel: SFTPPanelComponent
    class?: string
}

/** View of [[SFTPPanelComponent]] (was `sftpPanel.component.pug`) */
export function SFTPPanelView (props: SFTPPanelViewProps) {
    const t = useTranslate()
    const locale = useService(LocaleService)
    const panel = props.panel
    const filterActive = () => panel.showFilter && panel.filterText.trim() !== ''

    return <div class={['sftp-panel', props.class]}>
        <div class='header'>
            <Show when={panel.editingPath !== null} fallback={
                <div class='breadcrumb' onDblClick={() => panel.editPath()}>
                    <a class='breadcrumb-item text-decoration-none' onClick={() => panel.navigate('/')}>SFTP</a>
                    <For each={panel.pathSegments}>{segment =>
                        <a class='breadcrumb-item text-decoration-none' onClick={() => panel.navigate(segment.path)}>{segment.name}</a>
                    }</For>
                </div>
            }>
                <input
                    class='form-control flex-grow-1 w-0'
                    type='text'
                    ref={autofocus}
                    value={panel.editingPath ?? ''}
                    onInput={e => { panel.editingPath = e.currentTarget.value }}
                    onKeyDown={e => {
                        if (e.key === 'Enter') {
                            panel.editingPath = e.currentTarget.value
                            panel.confirmPath()
                        } else if (e.key === 'Escape') {
                            panel.editingPath = null
                        }
                    }}
                    onBlur={() => { panel.editingPath = null }}
                />
            </Show>

            <div class='breadcrumb-spacer flex-grow-1 h-100' onDblClick={() => panel.editPath()} />

            <button class='btn btn-link btn-sm flex-shrink-0 d-flex' disabled={!panel.connected} onClick={() => panel.navigate(panel.path)}>
                <i class='nf nf-fa-rotate me-1' />
                <div>{t('Refresh')}</div>
            </button>

            <Show when={!panel.showFilter}>
                <button class='btn btn-link btn-sm flex-shrink-0 d-flex' disabled={!panel.connected} onClick={() => { panel.showFilter = true }}>
                    <i class='nf nf-fa-filter me-1' />
                    <div>{t('Filter')}</div>
                </button>
            </Show>

            <button class='btn btn-link btn-sm flex-shrink-0 d-flex' disabled={!panel.connected} onClick={() => panel.openCreateDirectoryModal()}>
                <i class='nf nf-fa-plus me-1' />
                <div>{t('Create directory')}</div>
            </button>

            <button class='btn btn-link btn-sm flex-shrink-0 d-flex' disabled={!panel.connected} onClick={() => panel.upload()}>
                <i class='nf nf-fa-upload me-1' />
                <div>{t('Upload files')}</div>
            </button>

            <button class='btn btn-link btn-sm flex-shrink-0 d-flex' disabled={!panel.connected} onClick={() => panel.uploadFolder()}>
                <i class='nf nf-fa-upload me-1' />
                <div>{t('Upload folder')}</div>
            </button>

            <button class='btn btn-link text-decoration-none sftp-close' title={t('Close')} onClick={() => panel.close()} innerHTML={timesIcon} />
        </div>

        <Show when={panel.showFilter}>
            <div class='filter-bar px-3 py-2 border-bottom'>
                <div class='input-group'>
                    <input
                        class='form-control'
                        type='text'
                        placeholder='Filter...'
                        ref={autofocus}
                        value={panel.filterText}
                        onInput={e => {
                            panel.filterText = e.currentTarget.value
                            panel.onFilterChange()
                        }}
                        onKeyDown={e => {
                            if (e.key === 'Escape') {
                                panel.clearFilter()
                            }
                        }}
                    />
                    <button class='btn btn-secondary' onClick={() => panel.clearFilter()}>
                        <i class='nf nf-fa-xmark' />
                    </button>
                </div>
            </div>
        </Show>

        <div class='body' ref={dropZone({
            startUpload: e => panel.platform.startUploadFromDragEvent(e, true),
            onTransfer: upload => panel.uploadOneFolder(upload),
        })}>
            <Show when={panel.shouldShowCWDTip && !panel.cwdDetectionAvailable}>
                <a class='alert alert-info d-flex align-items-center' onClick={() => panel.platform.openExternal(CWD_DETECTION_HELP_URL)}>
                    <div class='me-auto'>
                        <strong>{t('Working directory detection')}</strong>
                        <div>{t('Learn how to allow Tabby to detect remote shell\'s working directory.')}</div>
                    </div>
                    <button class='close' onClick={e => {
                        e.stopPropagation()
                        panel.dismissCWDTip()
                    }}>
                        <i class='nf nf-fa-xmark' />
                    </button>
                </a>
            </Show>

            <Show when={panel.connectionError !== null}>
                <div class='alert alert-danger sftp-connection-error'>
                    <strong>{t('Could not open SFTP')}</strong>
                    <div class='sftp-connection-error-message'>{panel.connectionError}</div>
                    <button class='btn btn-sm btn-primary mt-2 sftp-retry' onClick={() => panel.retry()}>
                        <i class='nf nf-fa-arrow_rotate_right me-1' />
                        {t('Retry')}
                    </button>
                </div>
            </Show>

            <Show when={panel.connectionError === null && panel.sftp && !panel.connecting} fallback={
                <Show when={panel.connectionError === null}><div>{t('Connecting')}</div></Show>
            }>
                <Show when={panel.fileList !== null} fallback={<div>{t('Loading')}</div>}>
                    <div class='list-group list-group-light'>
                        <Show when={panel.path !== '/' && !filterActive()}>
                            <div class='list-group-item list-group-item-action d-flex align-items-center sftp-go-up' onClick={() => panel.goUp()}>
                                <i class='nf nf-fw nf-fa-turn_up' />
                                <div>{t('Go up')}</div>
                            </div>
                        </Show>
                        <For each={panel.filteredFileList}>{item =>
                            <div
                                class='list-group-item list-group-item-action d-flex align-items-center sftp-item'
                                onContextMenu={e => panel.showContextMenu(item, e)}
                                onClick={() => panel.open(item)}
                            >
                                <i class={['nf-fw', panel.getIcon(item)]} />
                                <div class='name'>{item.name}</div>
                                <div class='me-auto' />
                                <Show when={!item.isDirectory}>
                                    <div class='size'>{formatFileSize(item.size)}</div>
                                </Show>
                                <div class='date'>{formatDate(item.modified, locale.getLocale())}</div>
                                <div class='mode'>{panel.getModeString(item)}</div>
                            </div>
                        }</For>
                    </div>
                    <Show when={filterActive() && panel.filteredFileList.length === 0}>
                        <div class='alert alert-info text-center mt-3'>
                            <i class='nf nf-fa-magnifying_glass me-2' />
                            <span>{t('No files match the filter "{filterText}"', { filterText: panel.filterText })}</span>
                        </div>
                    </Show>
                </Show>
            </Show>
        </div>
    </div>
}
