import {
    AppService, ConfigService, HostAppService, HostWindowService, HotkeysService, Inject, Injectable, Injector, ModalService, NotificationsService,
    Optional, PlatformService, Profile, ProfileProvider, ProfilesService, SETTINGS_TAB, TabsService, TranslateService,
} from 'tabby-core'
import type { TranslatableMessage } from '../../i18nMessage'
import { SidebarPlusNoticesService } from '../../notices.service'
import { SidebarPlusPingService } from '../../ping.service'
import { SidebarPlusSnippetsService } from '../../snippets.service'
import { SidebarPlusVisibilityService } from '../../visibility.service'
import type { ActiveSessionsModel } from './activeSessions'
import type { Annotations } from './annotations'
import type { ContextMenuModel } from './contextMenu'
import type { Launcher } from './launcher'
import type { SelectionModel } from './selection'
import type { SidebarSettings } from './settings'
import type { TreeDrop } from './treeDrop'
import type { TreeIds } from './treeIds'
import type { TreeModel } from './treeModel'
import type { WorkspacesModel } from './workspaces'

/** The services the sidebar's models and actions use, injected once */
@Injectable()
export class TreeServices {
    constructor (
        readonly config: ConfigService,
        readonly profiles: ProfilesService,
        readonly app: AppService,
        readonly tabs: TabsService,
        readonly notifications: NotificationsService,
        readonly modals: ModalService,
        readonly platform: PlatformService,
        readonly hostApp: HostAppService,
        readonly hostWindow: HostWindowService,
        readonly hotkeys: HotkeysService,
        readonly ping: SidebarPlusPingService,
        readonly visibility: SidebarPlusVisibilityService,
        readonly snippets: SidebarPlusSnippetsService,
        // Tabby's `notice()` times out after a second: anything the user has to read goes here
        readonly notices: SidebarPlusNoticesService,
        @Inject(ProfileProvider) readonly profileProviders: ProfileProvider<Profile>[],
        readonly injector: Injector,
        readonly translate: TranslateService,
        @Optional() @Inject(SETTINGS_TAB) readonly settingsTab: any,
    ) { }

    /** A `{ message, params }` from a module without injector access, translated where it is shown */
    tMsg (msg: TranslatableMessage): string {
        return this.translate.instant(msg.message, msg.params)
    }
}

/** What the context-menu actions work on */
export interface TreeContext {
    readonly services: TreeServices
    readonly settings: SidebarSettings
    readonly annotations: Annotations
    readonly ids: TreeIds
    readonly tree: TreeModel
    readonly workspaces: WorkspacesModel
    readonly drop: TreeDrop
    readonly launcher: Launcher
    readonly sessions: ActiveSessionsModel
    readonly selection: SelectionModel
    readonly menu: ContextMenuModel
}
