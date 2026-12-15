import { For, Show, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { ConfigService, PartialProfile, Profile, ProfilesService, Toggle, useService, useTranslate } from 'tabby-core'
import { FormLine } from 'tabby-settings'
import { matchesAltScreen } from '../config'

/** Settings > Sudo passwords: per profile, whether prompts inside tmux or screen are offered the password */
export function SudoSettingsTab (): JSX.Element {
    const t = useTranslate()
    const config = useService(ConfigService)
    const profilesService = useService(ProfilesService)

    const [profiles, setProfiles] = createSignal<PartialProfile<Profile>[]>([])
    profilesService.getProfiles().then(list => setProfiles(list.filter(p => p.id && !p.isTemplate && (p.type === 'ssh' || p.type === 'local'))))
    const label = (p: PartialProfile<Profile>) => p.group ? `${profilesService.resolveProfileGroupName(p.group)} / ${p.name}` : p.name

    const set = (id: string, on: boolean) => {
        const list: string[] = config.store.autoSudoPassword.altScreenProfiles.filter((x: string) => x !== id)
        config.store.autoSudoPassword.altScreenProfiles = on ? [...list, id] : list
        config.save()
    }

    return <div class='content-box sudo-settings-tab'>
        <h3 class='tw:mb-2'>{t('Sudo passwords')}</h3>
        <h4 class='tw:mt-4'>{t('Also inside tmux/screen')}</h4>
        <p class='tw:text-muted-foreground tw:mb-4'>
            {t('Offer the saved password at sudo prompts in full-screen programs such as tmux and screen too. Tabby cannot see which host a pane runs on and assumes the profile\'s, so leave this off where you connect to other hosts from inside them.')}
        </p>
        <Show when={profiles().length} fallback={<p class='tw:text-muted-foreground'>{t('No SSH or local shell profiles')}</p>}>
            <For each={profiles()}>{profile =>
                <FormLine title={label(profile)}>
                    <Toggle
                        checked={matchesAltScreen(config.store, profile.id)}
                        aria-label={t('Also inside tmux/screen')}
                        onChange={v => set(profile.id!, v)}
                    />
                </FormLine>
            }</For>
        </Show>
    </div>
}
