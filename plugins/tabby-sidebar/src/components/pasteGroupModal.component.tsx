/* eslint-disable solid/no-innerhtml -- the only HTML is a translated sentence around an escaped group name */
import { Show } from 'solid-js'
import { Button, ModalBody, ModalCloseButton, ModalFooter, ModalHeader, ModalTitle, autofocus, useActiveModal, useTranslate } from 'tabby-core'

import './pasteGroupModal.component.scss'

/** What the user chose to do about a folder of the same name already there. */
export type PasteResolution = 'suffix' | 'merge'

export interface PasteGroupModalProps {
    /** The colliding folder's name, as it reads in the tree. */
    groupName?: string
    /** What the payload holds, already counted. */
    folders?: number
    profiles?: number
    /** The name a suffixing paste would use — shown so the choice is not blind. */
    suffixedName?: string
    /** What the purge took out, as a sentence, or empty. */
    purged?: string
}

/** Escapes a user-typed name before it is spliced into translated markup. */
function escapeHtml (text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * Asked when "Paste the folder" lands on a folder that already exists by that
 * name. Closes with a `PasteResolution`, dismisses on Cancel.
 *
 * The outcomes are offered every time rather than fixed once in the settings,
 * because the right answer depends on the payload and not on a preference.
 */
export function PasteGroupModal (props: PasteGroupModalProps) {
    const modal = useActiveModal<PasteResolution>()
    const t = useTranslate()
    const choose = (resolution: PasteResolution) => modal.close(resolution)
    const cancel = () => modal.dismiss()

    // The name is escaped BEFORE the ICU substitution: the parameter is a
    // folder name the user typed, bound through innerHTML for the bold markup.
    const collisionSentence = () => t('A folder named <strong>{name}</strong> already exists at the root.', { name: escapeHtml(props.groupName ?? '') })

    return <>
        <ModalHeader>
            <ModalTitle class='no-wrap'>{t('Paste the folder: {name}', { name: props.groupName ?? '' })}</ModalTitle>
            <ModalCloseButton onClick={cancel} />
        </ModalHeader>
        <ModalBody class='paste-group-modal'>
            <p class='tw:mt-0 tw:mb-4' innerHTML={collisionSentence()} />
            <p class='paste-group-count tw:mt-0 tw:mb-4'>{t('To paste: {folders, plural, one {# folder} other {# folders}}, {profiles, plural, one {# profile} other {# profiles}}.', { folders: props.folders ?? 0, profiles: props.profiles ?? 0 })}</p>
            <Show when={props.purged}>
                <div class='paste-group-purge'>
                    <div class='nf nf-fw nf-fa-shield_halved tw:me-2' />
                    <span>{t('Removed from the export: {info}. Re-enter after pasting.', { info: props.purged })}</span>
                </div>
            </Show>
            <div class='paste-group-choice'>
                {/* Suffixing cannot lose anything, so it is where Enter lands. */}
                <Button class='tw:w-full tw:gap-0' ref={autofocus} onClick={() => choose('suffix')}>
                    <div class='nf nf-fw nf-fa-plus tw:me-2' />
                    {t('Paste alongside')}
                </Button>
                <div class='paste-group-hint'>{t('A new folder "{name}". Nothing existing is touched.', { name: props.suffixedName ?? '' })}</div>
            </div>
            <div class='paste-group-choice'>
                <Button variant='secondary' class='tw:w-full tw:gap-0' onClick={() => choose('merge')}>
                    <div class='nf nf-fw nf-fa-code_merge tw:me-2' />
                    {t('Merge into the existing folder')}
                </Button>
                <div class='paste-group-hint'>{t('Profiles and subfolders added to "{name}". Duplicates are not detected.', { name: props.groupName ?? '' })}</div>
            </div>
        </ModalBody>
        <ModalFooter>
            <Button variant='secondary' onClick={cancel}>{t('Cancel')}</Button>
        </ModalFooter>
    </>
}
