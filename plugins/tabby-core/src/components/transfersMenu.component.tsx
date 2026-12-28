/* eslint-disable solid/no-innerhtml -- only bundled SVG icons (`?raw` imports) are inserted as HTML */
import { For, Show } from 'solid-js'
import { FileDownload, PlatformService, type FileTransfer } from '../api/platform'
import { useService } from '../di'
import { Button, Dropdown, Progress, TranslateService, formatFileSize, tooltip, useTicker, useTranslate } from '../ui'
import timesIcon from '../icons/times.svg?raw'
import checkIcon from '../icons/check.svg?raw'
import downloadIcon from '../icons/download.svg?raw'
import uploadIcon from '../icons/upload.svg?raw'
import resumeIcon from '../icons/resume.svg?raw'
import './transfersMenu.component.css'

/** Props of `TransfersMenu` */
export interface TransfersMenuProps {
    transfers: FileTransfer[]
    /** `@Output() transfersChange` of the `[(transfers)]` two-way binding */
    onTransfersChange: (transfers: FileTransfer[]) => void
    /**
     * Was `@HostBinding('class.vibrant')` reading `config.store.appearance.vibrancy`;
     * read ConfigService here once it is ported.
     */
    vibrant?: boolean
}

/**
 * Solid port of TransfersMenuComponent (worked example 3 in
 * docs/migration/SOLID_PORTING.md): `*ngFor` over mutable objects,
 * HostBinding, two-way `@Output`, inline SVG icons, ngbTooltip,
 * ngb-progressbar, the filesize pipe, and an async confirmation.
 */
export function TransfersMenu (props: TransfersMenuProps) {
    const platform = useService(PlatformService)
    const translate = useService(TranslateService)
    const t = useTranslate()
    // FileTransfer objects mutate themselves; Angular saw that on every zone tick
    const tick = useTicker(250)

    const isDownload = (transfer: FileTransfer) => transfer instanceof FileDownload
    const progress = (transfer: FileTransfer) => (tick(), Math.round(100 * transfer.getCompletedBytes() / transfer.getSize()))
    const progressClass = (transfer: FileTransfer) => (tick(), transfer.isComplete() ? 'tw:bg-success' : transfer.isCancelled() ? 'tw:bg-destructive' : 'tw:bg-info')

    const showTransfer = (transfer: FileTransfer) => {
        const path = (transfer as any).filePath
        if (path) {
            platform.showItemInFolder(path)
        }
    }

    const removeTransfer = (transfer: FileTransfer) => {
        if (!transfer.isComplete()) {
            transfer.cancel()
        }
        props.onTransfersChange(props.transfers.filter(x => x !== transfer))
    }

    /** The continuation shows up as a transfer of its own */
    const resumeTransfer = (transfer: FileTransfer) => {
        const resume = transfer.resume
        props.onTransfersChange(props.transfers.filter(x => x !== transfer))
        resume?.().catch(error => console.warn('Resuming', transfer.getName(), 'failed:', error))
    }

    const removeAll = async () => {
        if (props.transfers.some(x => !x.isComplete())) {
            const { response } = await platform.showMessageBox({
                type: 'warning',
                message: translate.instant('There are active file transfers'),
                buttons: [translate.instant('Abort all'), translate.instant('Do not abort')],
                defaultId: 1,
                cancelId: 1,
            })
            if (response === 1) {
                return
            }
        }
        for (const transfer of props.transfers) {
            if (!transfer.isComplete()) {
                transfer.cancel()
            }
        }
        props.onTransfersChange([])
    }

    return <div class={['transfers-menu', { vibrant: props.vibrant }]}>
        <div class='transfers-menu-header tw:flex tw:items-center'>
            <Dropdown.Header>{t('File transfers')}</Dropdown.Header>
            <Button variant='ghost' size='icon' class='tw:ms-auto' aria-label={t('Abort all')} onClick={e => { e.stopPropagation(); removeAll() }} innerHTML={timesIcon} />
        </div>
        <For each={props.transfers}>
            {transfer => <div class='transfer' onClick={() => showTransfer(transfer)}>
                <div class='icon' innerHTML={isDownload(transfer) ? downloadIcon : uploadIcon} />
                <div class='main'>
                    <div class='name no-wrap' ref={tooltip(() => transfer.getName())}>
                        {transfer.getName()}
                        <Show when={(tick(), transfer.getStatus())}>
                            {status => <span class='tw:ms-2 tw:text-muted-foreground'>({status()})</span>}
                        </Show>
                    </div>
                    <Progress class='tw:my-1' value={progress(transfer)} barClass={progressClass(transfer)} />
                    <div class='metadata'>
                        <div class='size'>{formatFileSize(transfer.getSize())}</div>
                        <Show when={(tick(), transfer.getSpeed())}>
                            {speed => <div class='speed'>{formatFileSize(speed())}/s</div>}
                        </Show>
                    </div>
                </div>
                <Show when={(tick(), transfer.isCancelled() && transfer.resume)}>
                    <Button
                        variant='ghost'
                        size='icon'
                        aria-label={t('Resume')}
                        ref={tooltip(() => t('Resume'))}
                        onClick={e => { e.stopPropagation(); resumeTransfer(transfer) }}
                        innerHTML={resumeIcon}
                    />
                </Show>
                <Button
                    variant='ghost'
                    size='icon'
                    onClick={e => { e.stopPropagation(); removeTransfer(transfer) }}
                    innerHTML={(tick(), transfer.isComplete()) ? checkIcon : timesIcon}
                />
            </div>}
        </For>
    </div>
}
