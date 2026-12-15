import { For, Show, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Dropdown, PartialProfile, Profile, ProfilesService, buttonVariants, cn, useService, useTranslate } from 'tabby-core'

export interface ProfileMultiSelectProps {
    /** Profile IDs; empty means all profiles */
    selected: string[]
    onChange: (selected: string[]) => void
    /** An icon button instead of one labelled with the count */
    compact?: boolean
    placement?: 'bottom-start'|'bottom-end'
}

/** Picks profiles out of the user's (non-template) ones, or all of them */
export function ProfileMultiSelect (props: ProfileMultiSelectProps): JSX.Element {
    const t = useTranslate()
    const profilesService = useService(ProfilesService)

    // Loaded on open, so a long list of rules doesn't query every provider per row
    const [profiles, setProfiles] = createSignal<PartialProfile<Profile>[]>([])
    const load = () => profilesService.getProfiles().then(list => setProfiles(list.filter(p => !p.isTemplate)))
    const label = (p: PartialProfile<Profile>) => p.group ? `${profilesService.resolveProfileGroupName(p.group)} / ${p.name}` : p.name
    const has = (id: string) => props.selected.includes(id)
    const toggle = (id: string) => props.onChange(has(id) ? props.selected.filter(x => x !== id) : [...props.selected, id])

    return <Dropdown placement={props.placement ?? (props.compact ? 'bottom-end' : 'bottom-start')} onOpenChange={open => { if (open) { load() } }}>
        <Show when={props.compact} fallback={
            <Dropdown.Toggle class={buttonVariants({ variant: 'secondary' })}>
                <i class='nf nf-fa-filter' />
                <span>{props.selected.length ? t('{count, plural, one {# profile} other {# profiles}}', { count: props.selected.length }) : t('All profiles')}</span>
            </Dropdown.Toggle>
        }>
            <Dropdown.Toggle
                class={cn(buttonVariants({ variant: 'ghost', size: 'icon-sm' }), !!props.selected.length && 'tw:text-info')}
                title={props.selected.length ? t('Only some profiles') : t('All profiles')}
                aria-label={t('Profiles')}
            >
                <i class='nf nf-fw nf-fa-filter' />
            </Dropdown.Toggle>
        </Show>
        <Dropdown.Menu class='profile-multi-select'>
            <Dropdown.Item active={!props.selected.length} onSelect={() => props.onChange([])}>
                <i class={['nf', 'nf-fw', { 'nf-fa-check': !props.selected.length }]} />
                <span>{t('All profiles')}</span>
            </Dropdown.Item>
            <For each={profiles()}>{profile =>
                <Dropdown.Item active={has(profile.id!)} keepOpen onSelect={() => toggle(profile.id!)}>
                    <i class={['nf', 'nf-fw', { 'nf-fa-check': has(profile.id!) }]} />
                    <span>{label(profile)}</span>
                </Dropdown.Item>
            }</For>
        </Dropdown.Menu>
    </Dropdown>
}
