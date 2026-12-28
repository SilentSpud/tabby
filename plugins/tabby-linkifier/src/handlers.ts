import { Backend, Injectable, NotificationsService, Optional, PlatformService, hostPath } from 'tabby-core'
import type { BaseTerminalTabComponent } from 'tabby-terminal'

import { LinkHandler } from './api'

/** A UNC (`\\server\share`, `//server/share`) or device (`\\?\`, `\\.\`) path */
export function isNetworkPath (p: string): boolean {
    return /^["']?[\\/]{2}/.test(p)
}

/** Opens URLs with the system's default handler */
@Injectable()
export class URLHandler extends LinkHandler {
    // From https://urlregex.com/
    // with "-" added to last group (https://github.com/Eugeny/tabby/issues/5611)
    regex = /((([A-Za-z]{3,9}:(?:\/\/)?)(?:[\-;:&=\+\$,\w]+@)?[A-Za-z0-9\.\-]+|(?:www\.|[\-;:&=\+\$,\w]+@)[A-Za-z0-9\.\-]+)((:((6553[0-5])|(655[0-2][0-9])|(65[0-4][0-9]{2})|(6[0-4][0-9]{3})|([1-5][0-9]{4})|([0-5]{1,5})|([0-9]{1,4})))?(?:\/[\+~%\/\.\w\-_]*)?\??(?:[\-\+=&;%@\.\w_]*)#?(?:[\.\!\/\\\w-]*))?)(?<!;)/

    priority = 5

    constructor (private platform: PlatformService) {
        super()
    }

    handle (uri: string): void {
        this.platform.openExternal(uri)
    }
}

/** Opens bare IPv4 addresses as `http://` URLs */
@Injectable()
export class IPHandler extends LinkHandler {
    regex = /\b((2[0-4]\d|25[0-5]|[01]?\d\d?)\.){3}(2[0-4]\d|25[0-5]|[01]?\d\d?)/

    priority = 4

    constructor (private platform: PlatformService) {
        super()
    }

    handle (uri: string): void {
        this.platform.openExternal(`http://${uri}`)
    }
}

/** Shared behaviour of the file path handlers: resolves the path and opens it if it exists */
export class BaseFileHandler extends LinkHandler {
    private homedir: Promise<string|null>|null = null

    constructor (
        protected notifications: NotificationsService,
        protected platform: PlatformService,
        protected backend?: Backend,
    ) {
        super()
    }

    /** Opens the file with the system's default application, showing a notification on failure */
    async handle (uri: string): Promise<void> {
        try {
            await this.platform.openExternal('file://' + uri)
        } catch (err) {
            this.notifications.error(err.toString())
        }
    }

    /** Accepts paths that exist locally; network paths are refused without being checked */
    async verify (uri: string): Promise<boolean> {
        // Even checking that a UNC path exists connects to the server, and Windows sends it the
        // user's NTLM credentials; the terminal's output chose that server
        if (!this.backend || isNetworkPath(uri)) {
            return false
        }
        try {
            return await this.backend.fs.exists(uri)
        } catch {
            return false
        }
    }

    /** Expands `~` and resolves a relative path against the tab's working directory */
    async convert (uri: string, tab?: BaseTerminalTabComponent<any>): Promise<string> {
        let p = await this.untildify(uri)
        if (!hostPath.isAbsolute(p) && tab) {
            const cwd = await tab.session?.getWorkingDirectory()
            if (cwd) {
                p = hostPath.resolve(cwd, p)
            }
        }
        return p
    }

    /** Expands a leading `~` like the `untildify` package */
    private async untildify (p: string): Promise<string> {
        if (!/^~(?=$|[\\/])/.test(p) || !this.backend) {
            return p
        }
        this.homedir ??= this.backend.system.osInfo().then(info => info.homedir, () => null)
        const homedir = await this.homedir
        return homedir ? homedir + p.substring(1) : p
    }
}

/** Links absolute and `~` paths in Unix form */
@Injectable()
export class UnixFileHandler extends BaseFileHandler {
    // Only absolute and home paths
    regex = /[~]?(\/[\w\d.~-]{1,100})+/

    constructor (
        protected notifications: NotificationsService,
        protected platform: PlatformService,
        @Optional() protected backend?: Backend,
    ) {
        super(notifications, platform, backend)
    }
}


/** Links Windows paths, bare or double-quoted */
@Injectable()
export class WindowsFileHandler extends BaseFileHandler {
    regex = /(([a-zA-Z]:|\\|~)[\\/][\w\-()\\/.]{1,1024}|"([a-zA-Z]:|\\)[\\/][\w\s\-()\\/.]{1,1024}")/

    constructor (
        protected notifications: NotificationsService,
        protected platform: PlatformService,
        @Optional() protected backend?: Backend,
    ) {
        super(notifications, platform, backend)
    }

    /** Strips the quotes before resolving the path */
    convert (uri: string, tab?: BaseTerminalTabComponent<any>): Promise<string> {
        const sanitizedUri = uri.replace(/"/g, '')
        return super.convert(sanitizedUri, tab)
    }
}
