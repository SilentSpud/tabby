import type { JSX } from '@solidjs/web'
import { Button, CodeEditor, useTranslate, type TabViewProps } from 'tabby-core'
import type { SFTPFileEditorTabComponent } from './sftpFileEditorTab.component'
import './sftpFileEditorTab.component.css'

/** View of {@link SFTPFileEditorTabComponent} */
export function SFTPFileEditorTabView (props: TabViewProps<SFTPFileEditorTabComponent>): JSX.Element {
    const t = useTranslate()
    const tab = props.tab // eslint-disable-line solid/reactivity -- a view keeps its tab
    return <div class='sftp-file-editor tw:flex tw:min-h-0 tw:flex-auto tw:flex-col tw:gap-2 tw:p-2'>
        <div class='tw:flex tw:items-center tw:gap-2'>
            <i class='nf nf-fa-file_pen tw:text-muted-foreground' />
            <span class='sftp-file-editor-path tw:min-w-0 tw:grow tw:truncate tw:font-mono tw:text-sm' title={tab.path}>{tab.path}</span>
            {/* A disabled button takes no pointer events, so the click lands here and explains why */}
            <span onClick={() => {
                if (!tab.dirty) {
                    void tab.save()
                }
            }}>
                <Button size='sm' data-testid='sftp-editor-save' disabled={!tab.dirty || tab.saving} onClick={() => void tab.save()}>
                    <i class='nf nf-fa-floppy_disk' />
                    <span>{t('Save')}</span>
                </Button>
            </span>
        </div>
        <CodeEditor
            class='tw:grow'
            data-testid='sftp-editor'
            filename={tab.filename}
            value={tab.content}
            onChange={value => { tab.content = value }}
            onSave={() => void tab.save()}
            autofocus
        />
    </div>
}
