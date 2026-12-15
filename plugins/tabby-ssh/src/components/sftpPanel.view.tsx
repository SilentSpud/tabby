/* eslint-disable solid/no-innerhtml -- only bundled SVG icons (`?raw` imports) are inserted as HTML */
import { For, Show } from 'solid-js'
import { Alert, Button, Input, InputGroup, List, LocaleService, autofocus, listItemClass, dropZone, formatDate, formatFileSize, useService, useTranslate } from 'tabby-core'
import timesIcon from '../../../tabby-core/src/icons/times.svg?raw'
import type { SFTPPanelComponent } from './sftpPanel.component'
import './sftpPanel.component.css'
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
                <div class='sftp-breadcrumb' onDblClick={() => panel.editPath()}>
                    <Button variant='link' size='sm' class='sftp-breadcrumb-item tw:px-1.5 tw:font-bold' onClick={() => panel.navigate('/')}>SFTP</Button>
                    <For each={panel.pathSegments}>{segment => <>
                        <span class='sftp-breadcrumb-divider' aria-hidden='true'>/</span>
                        <Button variant='link' size='sm' class='sftp-breadcrumb-item tw:px-1.5' onClick={() => panel.navigate(segment.path)}>{segment.name}</Button>
                    </>}</For>
                </div>
            }>
                <Input
                    class='sftp-path-input tw:w-0 tw:grow'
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

            <div class='breadcrumb-spacer tw:h-full tw:grow' onDblClick={() => panel.editPath()} />

            <Button variant='link' size='sm' class='tw:shrink-0' disabled={!panel.connected} onClick={() => panel.navigate(panel.path)}>
                <i class='nf nf-fa-rotate' />
                <div>{t('Refresh')}</div>
            </Button>

            <Show when={!panel.showFilter}>
                <Button variant='link' size='sm' class='tw:shrink-0' disabled={!panel.connected} onClick={() => { panel.showFilter = true }}>
                    <i class='nf nf-fa-filter' />
                    <div>{t('Filter')}</div>
                </Button>
            </Show>

            <Button variant='link' size='sm' class='tw:shrink-0' disabled={!panel.connected} onClick={() => panel.openCreateDirectoryModal()}>
                <i class='nf nf-fa-plus' />
                <div>{t('Create directory')}</div>
            </Button>

            <Button variant='link' size='sm' class='tw:shrink-0' disabled={!panel.connected} onClick={() => panel.upload()}>
                <i class='nf nf-fa-upload' />
                <div>{t('Upload files')}</div>
            </Button>

            <Button variant='link' size='sm' class='tw:shrink-0' disabled={!panel.connected} onClick={() => panel.uploadFolder()}>
                <i class='nf nf-fa-upload' />
                <div>{t('Upload folder')}</div>
            </Button>

            <Button variant='ghost' size='icon-sm' class='sftp-close' title={t('Close')} aria-label={t('Close')} onClick={() => panel.close()} innerHTML={timesIcon} />
        </div>

        <Show when={panel.showFilter}>
            <div class='filter-bar tw:border-b tw:border-solid tw:border-border tw:px-4 tw:py-2'>
                <InputGroup>
                    <Input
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
                    <Button variant='secondary' class='sftp-clear-filter' onClick={() => panel.clearFilter()}>
                        <i class='nf nf-fa-xmark' />
                    </Button>
                </InputGroup>
            </div>
        </Show>

        <div class='body' ref={dropZone({
            startUpload: e => panel.platform.startUploadFromDragEvent(e, true),
            onTransfer: upload => panel.uploadOneFolder(upload),
        })}>
            <Show when={panel.shouldShowCWDTip && !panel.cwdDetectionAvailable}>
                <Alert variant='info' class='sftp-cwd-tip tw:cursor-pointer' onClick={() => panel.platform.openExternal(CWD_DETECTION_HELP_URL)}>
                    <div class='tw:me-auto'>
                        <strong>{t('Working directory detection')}</strong>
                        <div>{t('Learn how to allow Tabby to detect remote shell\'s working directory.')}</div>
                    </div>
                    <Button variant='ghost' size='icon-sm' aria-label={t('Close')} onClick={e => {
                        e.stopPropagation()
                        panel.dismissCWDTip()
                    }}>
                        <i class='nf nf-fa-xmark' />
                    </Button>
                </Alert>
            </Show>

            <Show when={panel.connectionError !== null}>
                <Alert variant='destructive' class='sftp-connection-error tw:flex-col tw:items-start tw:gap-0'>
                    <strong>{t('Could not open SFTP')}</strong>
                    <div class='sftp-connection-error-message'>{panel.connectionError}</div>
                    <Button size='sm' class='sftp-retry tw:mt-2' onClick={() => panel.retry()}>
                        <i class='nf nf-fa-arrow_rotate_right' />
                        {t('Retry')}
                    </Button>
                </Alert>
            </Show>

            <Show when={panel.connectionError === null && panel.sftp && !panel.connecting} fallback={
                <Show when={panel.connectionError === null}><div>{t('Connecting')}</div></Show>
            }>
                <Show when={panel.fileList !== null} fallback={<div>{t('Loading')}</div>}>
                    <List class='sftp-file-list'>
                        <Show when={panel.path !== '/' && !filterActive()}>
                            <div class={listItemClass({ action: true }, 'sftp-go-up')} onClick={() => panel.goUp()}>
                                <i class='nf nf-fw nf-fa-turn_up' />
                                <div>{t('Go up')}</div>
                            </div>
                        </Show>
                        <For each={panel.filteredFileList}>{item =>
                            <div
                                class={listItemClass({ action: true }, 'sftp-item')}
                                onContextMenu={e => panel.showContextMenu(item, e)}
                                onClick={() => panel.open(item)}
                            >
                                <i class={['nf-fw', panel.getIcon(item)]} />
                                <div class='name'>{item.name}</div>
                                <div class='tw:me-auto' />
                                <Show when={!item.isDirectory}>
                                    <div class='size'>{formatFileSize(item.size)}</div>
                                </Show>
                                <div class='date'>{formatDate(item.modified, locale.getLocale())}</div>
                                <div class='mode'>{panel.getModeString(item)}</div>
                            </div>
                        }</For>
                    </List>
                    <Show when={filterActive() && panel.filteredFileList.length === 0}>
                        <Alert variant='info' class='sftp-no-matches tw:mt-4 tw:justify-center tw:gap-2'>
                            <i class='nf nf-fa-magnifying_glass' />
                            <span>{t('No files match the filter "{filterText}"', { filterText: panel.filterText })}</span>
                        </Alert>
                    </Show>
                </Show>
            </Show>
        </div>
    </div>
}
