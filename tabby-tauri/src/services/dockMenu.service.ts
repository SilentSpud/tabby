import { NgZone, Injectable } from '@angular/core'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { ConfigService, HostAppService, Platform, ProfilesService, TranslateService, PartialProfile, Profile } from 'tabby-core'

/** Emitted by the app shell when a dock menu item is clicked: `{ id: string }` */
export const DOCK_MENU_CLICK_EVENT = 'dock-menu-click'
const NEW_WINDOW_ID = 'new-window'

/**
 * macOS dock menu and Windows jump list. Neither has a JS API in Tauri 2, so they go through
 * the app shell's `app_set_dock_menu({items:[{id,label}]})` and
 * `app_set_jump_list({categories:[{name,items:[{title,args}]}]})` (see the ts-backend notes).
 */
@Injectable({ providedIn: 'root' })
export class TauriDockMenuService {
    private profiles = new Map<string, PartialProfile<Profile>>()

    private constructor (
        private configService: ConfigService,
        private hostApp: HostAppService,
        private zone: NgZone,
        private profilesService: ProfilesService,
        private translate: TranslateService,
    ) {
        this.configService.changed$.subscribe(() => this.update())
        if (this.hostApp.platform === Platform.macOS) {
            listen<{ id: string }>(DOCK_MENU_CLICK_EVENT, event => this.zone.run(() => {
                const id = event.payload.id
                if (id === NEW_WINDOW_ID) {
                    this.hostApp.newWindow()
                    return
                }
                const profile = this.profiles.get(id)
                if (profile) {
                    this.profilesService.openNewTabForProfile(profile)
                }
            })).catch(() => null)
        }
    }

    async update (): Promise<void> {
        let profiles = await this.profilesService.getProfiles()
        profiles = profiles.filter(x => x.id && !this.configService.store.profileBlacklist.includes(x.id))
        const allRecentProfiles = this.profilesService.getRecentProfiles()
        const recentProfiles = allRecentProfiles.filter(x => x.id && !this.configService.store.profileBlacklist.includes(x.id))

        try {
            if (this.hostApp.platform === Platform.Windows) {
                await invoke('app_set_jump_list', {
                    categories: [
                        {
                            name: this.translate.instant('Recent'),
                            items: recentProfiles.map(profile => ({
                                title: profile.name,
                                // `recent N` indexes the unfiltered list
                                args: `recent ${allRecentProfiles.indexOf(profile)}`,
                            })),
                        },
                        {
                            name: this.translate.instant('Profiles'),
                            items: profiles.map(profile => ({
                                title: profile.name,
                                args: `profile "${profile.name}"`,
                            })),
                        },
                    ],
                })
            }
            if (this.hostApp.platform === Platform.macOS) {
                this.profiles.clear()
                const items = [...recentProfiles, ...profiles].map((profile, index) => {
                    const id = `profile-${index}`
                    this.profiles.set(id, profile)
                    return { id, label: profile.name }
                })
                items.push({ id: NEW_WINDOW_ID, label: this.translate.instant('New Window') })
                await invoke('app_set_dock_menu', { items })
            }
        } catch (error) {
            console.debug('Dock menu unavailable:', error)
        }
    }
}
