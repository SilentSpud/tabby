import type { JSX } from '@solidjs/web'
import { Button, IconPickerModal, Input, ModalService, ProfileIcon, tooltip, useService, useTranslate } from 'tabby-core'

export interface IconFieldProps {
    value?: string|null
    color?: string|null
    onChange: (value: string) => void
}

/** Icon input of the profile and group editors: the preview opens the icon picker, the text takes any class or SVG */
export function IconField (props: IconFieldProps): JSX.Element {
    const t = useTranslate()
    const modals = useService(ModalService)

    const browse = () => {
        modals.open<{ value?: string|null, color?: string|null }, string>(IconPickerModal, {
            value: props.value,
            color: props.color,
        }, { size: 'lg' }).result.then(value => props.onChange(value), () => null)
    }

    return <div class='icon-field tw:flex tw:gap-2'>
        <Button variant='secondary' class='icon-field-preview' data-testid='icon-field-browse'
            ref={tooltip(() => t('Browse icons'))} onClick={browse}>
            <ProfileIcon icon={props.value} color={props.color} />
        </Button>
        <Input placeholder='nf nf-md-server'
            value={props.value ?? ''} onInput={e => props.onChange(e.currentTarget.value)} />
        <Button variant='secondary' onClick={browse}>{t('Browse')}</Button>
    </div>
}
