import slugify from 'slugify'
import { BaseTabComponent } from '../components/baseTab.component'
import { MenuItemOptions } from './menu'
import { ToolbarButton } from './toolbarButtonProvider'

/** The menus and toolbars a command appears in. */
export enum CommandLocation {
    LeftToolbar = 'left-toolbar',
    RightToolbar = 'right-toolbar',
    StartPage = 'start-page',
    TabHeaderMenu = 'tab-header-menu',
    TabBodyMenu = 'tab-body-menu',
    SFTPItemMenu = 'sftp-item-menu',
}

/** An action offered in menus, toolbars and the command palette. `id` should be stable and unique. */
export class Command {
    id: string
    label: string
    fullLabel?: string
    locations: CommandLocation[]
    /** Performs the command; a command without it is shown disabled. */
    run?: () => Promise<any>

    /**
     * Hotkey ID (see HotkeyProvider) that runs this command when pressed
     * with the command's context active
     */
    hotkey?: string

    /**
     * Raw SVG icon code
     */
    icon?: string

    weight?: number

    parent?: string

    group?: string

    /**
     * Shown beside the command in the command palette, e.g. "Settings" or the plugin's name.
     * Every command with a `run` is in the palette, whatever its `locations`.
     */
    category?: string

    /** Extra terms the command palette's search matches, not shown */
    keywords?: string[]

    /**
     * Set (true or false) to render as a checkbox, leave undefined for a plain item
     */
    checked?: boolean

    // slugify() drops everything outside Latin script, which would leave every CJK-labelled item with the same ID
    private static legacyID (label: string): string {
        return slugify(label).toLowerCase() || label
    }

    /** Adapts a {@link ToolbarButtonProvider} button. A positive weight puts it on the right toolbar, otherwise the left. */
    static fromToolbarButton (button: ToolbarButton): Command {
        const command = new Command()
        command.id = `legacy:${Command.legacyID(button.title)}`
        command.label = button.title
        command.run = async () => button.click?.()
        command.icon = button.icon
        command.locations = [CommandLocation.StartPage]
        if ((button.weight ?? 0) <= 0) {
            command.locations.push(CommandLocation.LeftToolbar)
        }
        if ((button.weight ?? 0) > 0) {
            command.locations.push(CommandLocation.RightToolbar)
        }
        command.weight = button.weight
        return command
    }

    /** Adapts a context menu item and its submenu into a flat list linked by `parent`; separators are dropped. */
    static fromMenuItem (item: MenuItemOptions): Command[] {
        if (item.type === 'separator') {
            return []
        }
        const commands: Command[] = [{
            id: `legacy:${Command.legacyID(item.commandLabel ?? item.label)}`,
            label: item.commandLabel ?? item.label,
            // No run = rendered disabled and kept out of the command palette
            run: (item.enabled ?? true) ? async () => item.click?.() : undefined,
            locations: [CommandLocation.TabBodyMenu, CommandLocation.TabHeaderMenu],
            // ponytail: radio items become checkboxes, add a Command.type if exclusivity matters
            checked: item.type === 'checkbox' || item.type === 'radio' ? !!item.checked : item.checked,
        }]
        for (const submenu of item.submenu ?? []) {
            commands.push(...Command.fromMenuItem(submenu).map(x => ({
                ...x,
                id: `${commands[0].id}:${Command.legacyID(x.label)}`,
                parent: commands[0].id,
            })))
        }
        return commands
    }
}

/**
 * Plugins can add fields via module augmentation (see tabby-ssh)
 */
export interface CommandContext {
    tab?: BaseTabComponent,
}

/**
 * Extend to add commands
 */
export abstract class CommandProvider {
    /** Return the commands that apply in `context`. Called each time the commands are collected. */
    abstract provide (context: CommandContext): Promise<Command[]>
}
