import type { PartialProfile, Profile, ProfileProvider } from 'tabby-core'
import type { SidebarWorkspace } from '../../configProvider'
import { field } from './state'
import type { TreeGroup } from './types'

/** The menu itself, or the form popup or confirmation one of its items opened */
export type MenuMode =
    'menu'|'createGroup'|'createProfile'|'confirmDeleteProfile'|'rename'|
    'workspaceMenu'|'createWorkspace'|'renameWorkspace'|'confirmDeleteWorkspace'|'workspaceColor'

export interface ProfileTemplate {
    provider: ProfileProvider<Profile>
    template: PartialProfile<Profile>
}

/** The menus, form popups and confirmations whose clicks must not close them */
export const POPUP_SELECTOR = '.tabby-context-menu, .tabby-dropdown-menu, .sidebar-plus-popup, .tabby-alert-dialog, .tabby-alert-dialog-backdrop'

/**
 * The context menu's target and position, and the popup it led to. At most
 * one of `group`, `profile` and `workspace` is set; `root` is the empty
 * space's menu. Every popup opens where the menu was.
 */
export class ContextMenuModel {
    readonly mode = field<MenuMode>('menu')
    readonly group = field<TreeGroup|null>(null)
    readonly profile = field<PartialProfile<Profile>|null>(null)
    readonly workspace = field<SidebarWorkspace|null>(null)
    readonly root = field(false)
    readonly x = field(0)
    readonly y = field(0)
    /** The text field of the open form popup */
    readonly input = field('')
    readonly templates = field<ProfileTemplate[]>([])
    /** The Built-in folder's profiles, offered beside the templates under "Local session" */
    readonly builtinTemplates = field<ProfileTemplate[]>([])
    readonly builtinTemplatesExpanded = field(false)
    /** The workspace switcher of 'dropdown' mode */
    readonly switcherOpen = field(false)

    is (mode: MenuMode): boolean {
        return this.mode() === mode
    }

    openOn (target: { group?: TreeGroup, profile?: PartialProfile<Profile>, workspace?: SidebarWorkspace, root?: boolean }, at: { x: number, y: number }, mode: MenuMode = 'menu'): void {
        this.group.set(target.group ?? null)
        this.profile.set(target.profile ?? null)
        this.workspace.set(target.workspace ?? null)
        this.root.set(!!target.root)
        this.mode.set(mode)
        this.x.set(at.x)
        this.y.set(at.y)
    }

    /** A form popup in place of the menu, its field holding `input` */
    prompt (mode: MenuMode, input = ''): void {
        this.input.set(input)
        this.mode.set(mode)
    }

    close (): void {
        this.group.set(null)
        this.profile.set(null)
        this.root.set(false)
        this.workspace.set(null)
        this.mode.set('menu')
    }
}

/** The click point, the event stopped */
export function pointOf (event: MouseEvent): { x: number, y: number } {
    event.preventDefault()
    event.stopPropagation()
    return { x: event.clientX, y: event.clientY }
}
