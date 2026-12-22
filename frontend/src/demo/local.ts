/**
 * This computer as the demo shows it: the app shell's commands (`app_*`, `os_info`, config,
 * keychain, `fs_*`, PTYs, TCP, serial) and the Tauri plugins tabby-tauri calls (window,
 * dialog, clipboard, opener, updater).
 */
import { demoConfig } from './config'
import { RouterConsole, SerialDevice } from './devices'
import { localHost, wslHost, type DemoOS, type Host } from './hosts'
import { FakeShell, type ShellFlavor } from './shell'
import { bytesOf, openStream, type DemoStream } from './streams'
import { CommandError, header, sendToChannel, type CommandHandler } from './tauri'
import { messageBox, pathPrompt } from './ui'
import { VFSError } from './vfs'

export const CONFIG_KEY = 'tabby.demo.config.yaml'
const CONFIG_FILES_KEY = 'tabby.demo.config-files'
// In memory only: a password typed into the demo must not land in localStorage in clear text
const keychain = new Map<string, string>()

function fsError (error: unknown): never {
    if (error instanceof VFSError) {
        throw new CommandError(error.kind, error.message)
    }
    throw error
}

function shellsFor (os: DemoOS) {
    if (os === 'windows') {
        const pwsh = { id: 'powershell-core', name: 'PowerShell 7', command: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', args: ['-nologo'], icon: 'powershell-core', shellType: 'powershell' }
        return [
            { ...pwsh, id: 'default', name: 'OS default (PowerShell 7)', hidden: true },
            pwsh,
            { id: 'powershell', name: 'Windows PowerShell', command: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', args: ['-nologo'], icon: 'powershell', shellType: 'powershell' },
            { id: 'cmd', name: 'CMD', command: 'C:\\Windows\\System32\\cmd.exe', args: [], icon: 'cmd', shellType: 'cmd' },
            { id: 'git-bash', name: 'Git-Bash', command: 'C:\\Program Files\\Git\\bin\\bash.exe', args: ['--login', '-i'], icon: 'git-bash', shellType: 'unix' },
            { id: 'wsl-ubuntu', name: 'WSL / Ubuntu', command: 'wsl.exe', args: ['-d', 'Ubuntu'], icon: 'wsl:Ubuntu', shellType: 'unix' },
        ]
    }
    const userDefault = os === 'macos'
        ? { id: 'default', name: 'OS default', command: '/bin/zsh', args: ['--login'], hidden: true, shellType: 'unix' }
        : { id: 'default', name: 'User default', command: '/bin/bash', args: ['--login'], hidden: true, shellType: 'unix' }
    return [
        userDefault,
        { id: 'binbash', name: 'Bash', command: '/bin/bash', args: ['--login'], shellType: 'unix' },
        { id: 'binzsh', name: 'Zsh', command: '/bin/zsh', args: ['--login'], shellType: 'unix' },
        { id: 'usrbinfish', name: 'Fish', command: '/usr/bin/fish', args: ['--login'], shellType: 'unix' },
    ]
}

function flavorOf (command: string): ShellFlavor {
    const name = command.replace(/\\/g, '/').split('/').pop()!.toLowerCase()
    if (name.startsWith('pwsh') || name.startsWith('powershell')) {
        return 'pwsh'
    }
    if (name.startsWith('cmd')) {
        return 'cmd'
    }
    if (name.includes('zsh')) {
        return 'zsh'
    }
    if (name.includes('fish')) {
        return 'fish'
    }
    return 'bash'
}


export function localCommands (os: DemoOS): { commands: Record<string, CommandHandler>, host: Host } {
    const host = localHost(os)
    const wsl = os === 'windows' ? wslHost() : null
    const fs = host.fs
    const ptys = new Map<number, { cwd: string, pid: number }>()
    let nextPid = 4200
    let nextRid = 1
    let clipboard = ''
    const listeners = new Map<number, unknown>()
    const serialPorts = os === 'windows'
        ? [{ path: 'COM3', manufacturer: 'Silicon Labs', description: 'CP210x USB to UART Bridge', vendorId: '10c4', productId: 'ea60' }, { path: 'COM4', manufacturer: 'Arduino LLC', description: 'Arduino Uno', vendorId: '2341', productId: '0043' }]
        : os === 'macos'
            ? [{ path: '/dev/cu.usbserial-0001', manufacturer: 'Silicon Labs', description: 'CP2102 USB to UART Bridge Controller', vendorId: '10c4', productId: 'ea60' }]
            : [{ path: '/dev/ttyUSB0', manufacturer: 'Silicon Labs', description: 'CP2102 USB to UART Bridge Controller', vendorId: '10c4', productId: 'ea60' }, { path: '/dev/ttyACM0', manufacturer: 'Arduino', description: 'Arduino Uno', vendorId: '2341', productId: '0043' }]
    const configDir = os === 'windows' ? 'C:\\Users\\demo\\AppData\\Roaming\\tabby-rs' : os === 'macos' ? '/Users/demo/Library/Application Support/tabby-rs' : '/home/demo/.config/tabby-rs'
    const tempDir = os === 'windows' ? 'C:\\Users\\demo\\AppData\\Local\\Temp' : '/tmp'
    const downloads = fs.join(host.home, 'Downloads')
    // YAML files kept beside config.yaml (highlighting.yaml) outlive a reload, like the config; logs don't
    const configFiles: Record<string, string> = JSON.parse(localStorage.getItem(CONFIG_FILES_KEY) ?? '{}')
    fs.mkdir(configDir, true)
    for (const [path, text] of Object.entries(configFiles)) {
        fs.write(path, new TextEncoder().encode(text))
    }
    const persistConfigFile = (path: string) => {
        if (!path.startsWith(configDir) || !/\.ya?ml$/.test(path)) {
            return
        }
        if (fs.exists(path)) {
            configFiles[path] = new TextDecoder().decode(fs.read(path))
        } else {
            delete configFiles[path]
        }
        localStorage.setItem(CONFIG_FILES_KEY, JSON.stringify(configFiles))
    }

    const commands: Record<string, CommandHandler> = {
        app_ready: () => ({
            executable: os === 'windows' ? 'C:\\Program Files\\Tabby\\tabby.exe' : '/usr/bin/tabby',
            windowID: 'main',
            isMainWindow: true,
            userPluginsPath: fs.join(configDir, 'plugins'),
            cli: null,
        }),
        app_info: () => ({
            version: 'demo',
            portable: false,
            configDir,
            userPluginsDir: fs.join(configDir, 'plugins'),
            executable: os === 'windows' ? 'C:\\Program Files\\Tabby\\tabby.exe' : '/usr/bin/tabby',
            resourcesDir: os === 'windows' ? 'C:\\Program Files\\Tabby\\resources' : '/usr/lib/tabby',
            dataDir: configDir,
            dev: true,
        }),
        os_info: () => ({
            platform: os,
            arch: host.arch,
            release: host.kernel,
            version: host.pretty,
            hostname: host.hostname,
            homedir: host.home,
        }),
        env_vars: () => ({
            HOME: host.home,
            USER: host.user,
            USERNAME: host.user,
            LANG: 'en_US.UTF-8',
            PATH: os === 'windows' ? 'C:\\Windows\\System32;C:\\Program Files\\PowerShell\\7' : '/usr/local/bin:/usr/bin:/bin',
            SHELL: os === 'macos' ? '/bin/zsh' : '/bin/bash',
        }),
        fonts_list: () => ['Cascadia Code', 'Fira Code', 'JetBrains Mono', 'Source Code Pro', 'Consolas', 'Menlo', 'monospace'],
        shells_detect: () => shellsFor(os),
        uac_available: () => os === 'windows',
        cli_command_status: () => os === 'windows' ? null : { link: '/usr/local/bin/tabby', target: '/usr/bin/tabby', installed: false, conflict: false, onPath: true },
        registry_get_key: () => null,
        app_new_window: () => {
            window.open(location.href, '_blank')
        },
        app_relaunch: () => location.reload(),
        app_quit: () => undefined,
        // The specs that failed to register
        app_register_global_hotkey: () => [],
        app_set_dock_menu: () => null,
        app_set_jump_list: () => null,
        window_bring_to_front: () => null,
        window_hide_to_tray: () => false,
        window_native_dialog: () => null,
        tab_transfer_windows: () => [],
        tab_transfer_window_at: () => null,
        tab_transfer_take: () => [],

        config_path: () => fs.join(configDir, 'config.yaml'),
        config_dir: () => configDir,
        config_read: () => {
            let config = localStorage.getItem(CONFIG_KEY)
            if (!config) {
                config = demoConfig(os)
                localStorage.setItem(CONFIG_KEY, config)
            }
            return config
        },
        // Set this key to an Electron config's YAML to try the import dialog
        config_read_electron: () => localStorage.getItem('tabby.demo.electron-config'),
        config_write: ({ content }) => {
            localStorage.setItem(CONFIG_KEY, content)
        },
        keychain_get: ({ service, account }) => keychain.get(`${service}/${account}`) ?? null,
        keychain_set: ({ service, account, password }) => {
            keychain.set(`${service}/${account}`, password)
        },
        keychain_delete: ({ service, account }) => keychain.delete(`${service}/${account}`),
        vault_biometric_status: () => ({ method: null, enrolled: false }),

        fs_stat: ({ path }) => {
            try {
                const node = fs.get(path)
                return { isFile: node.type === 'file', isDirectory: node.type === 'dir', isSymlink: false, size: fs.sizeOf(node), mode: node.mode, mtimeMs: node.mtime }
            } catch (e) {
                fsError(e)
            }
        },
        fs_read_dir: ({ path }) => {
            try {
                return fs.list(path).map(([name, node]) => ({ name, isFile: node.type === 'file', isDirectory: node.type === 'dir', isSymlink: node.type === 'symlink' }))
            } catch (e) {
                fsError(e)
            }
        },
        fs_read_file: ({ path, offset, length }) => {
            try {
                return fs.read(path, offset ?? 0, length ?? undefined)
            } catch (e) {
                fsError(e)
            }
        },
        fs_write_file: (body, options) => {
            const path = decodeURIComponent(header(options, 'x-path') ?? '')
            const mode = header(options, 'x-mode')
            try {
                fs.write(path, bytesOf(body), { append: header(options, 'x-append') === '1', mode: mode ? parseInt(mode, 8) : undefined })
                persistConfigFile(path)
            } catch (e) {
                fsError(e)
            }
        },
        fs_mkdir: ({ path, recursive }) => {
            try {
                fs.mkdir(path, recursive || fs.exists(path))
            } catch (e) {
                fsError(e)
            }
        },
        fs_remove: ({ path, recursive }) => {
            try {
                fs.remove(path, recursive)
                persistConfigFile(path)
            } catch (e) {
                fsError(e)
            }
        },
        fs_exists: ({ path }) => fs.exists(path),
        temp_dir: () => tempDir,
        open_path: () => null,
        process_spawn_detached: () => null,

        plugins_list_installed: () => [],
        plugins_search: () => [],
        plugin_install: () => {
            throw new CommandError('unsupported', 'Installing plugins is not part of the demo')
        },
        http_request: async ({ request }) => {
            try {
                const response = await fetch(request.url, { method: request.method, headers: request.headers, body: request.body ?? undefined })
                const headers: Record<string, string> = {}
                response.headers.forEach((value, key) => { headers[key.toLowerCase()] = value })
                return { status: response.status, statusText: response.statusText, headers, body: await response.text() }
            } catch (error) {
                throw new CommandError('network', String(error))
            }
        },

        pty_spawn: (args) => {
            const pid = nextPid++
            const flavor = flavorOf(args.command)
            const isWsl = /wsl(\.exe)?$/i.test(args.command)
            const shellHost = isWsl && wsl ? wsl : host
            const stream: DemoStream = openStream(args, sink => new FakeShell(sink, {
                host: shellHost,
                flavor: isWsl ? 'bash' : flavor,
                cwd: isWsl ? undefined : args.cwd ?? undefined,
                cols: args.cols,
                rows: args.rows,
                banner: flavor === 'pwsh' ? 'PowerShell 7.4.6\n' : flavor === 'cmd' ? 'Microsoft Windows [Version 10.0.26200.7462]\n(c) Microsoft Corporation. All rights reserved.\n\n' : undefined,
                onCwd: path => {
                    ptys.set(stream.id, { cwd: path, pid })
                    sink.event('cwd', { path })
                },
            }))
            ptys.set(stream.id, { cwd: args.cwd ?? host.home, pid })
            return { id: stream.id, pid }
        },
        pty_get_pid: ({ id }) => ptys.get(id)?.pid ?? null,
        pty_get_cwd: ({ id }) => ptys.get(id)?.cwd ?? null,
        pty_has_children: () => false,
        pty_get_children: () => [],

        tcp_connect: async (args) => {
            if (args.path) {
                throw new CommandError('connectionRefused', 'No such socket')
            }
            await new Promise(resolve => setTimeout(resolve, 200))
            const stream = openStream(args, sink => new RouterConsole(sink, String(args.host).split('.')[0] || 'switch'))
            return { id: stream.id, remoteAddress: '192.168.1.2', remotePort: args.port }
        },
        tcp_listen: ({ host: bindHost, port, onConnection }) => {
            const listenerId = nextRid++
            listeners.set(listenerId, onConnection)
            return { listenerId, host: bindHost, port: port || 40000 + Math.floor(Math.random() * 20000) }
        },
        tcp_unlisten: ({ listenerId }) => {
            sendToChannel(listeners.get(listenerId), { event: 'closed' })
            listeners.delete(listenerId)
        },
        tcp_reject: () => null,
        tcp_accept: () => {
            throw new CommandError('notFound', 'No pending connection')
        },
        serial_list: () => serialPorts,
        serial_open: (args) => {
            const stream = openStream(args, sink => new SerialDevice(sink, args.path, args.baudRate))
            return { id: stream.id }
        },

        // Tauri plugins
        'plugin:window|is_visible': () => true,
        'plugin:window|is_focused': () => document.hasFocus(),
        'plugin:window|is_maximized': () => true,
        'plugin:window|is_minimized': () => false,
        'plugin:window|is_fullscreen': () => !!document.fullscreenElement,
        'plugin:window|is_decorated': () => false,
        'plugin:window|is_resizable': () => true,
        'plugin:window|available_monitors': () => [],
        'plugin:window|primary_monitor': () => null,
        'plugin:window|current_monitor': () => null,
        'plugin:window|scale_factor': () => window.devicePixelRatio,
        'plugin:window|inner_size': () => ({ width: window.innerWidth, height: window.innerHeight }),
        'plugin:window|outer_size': () => ({ width: window.innerWidth, height: window.innerHeight }),
        'plugin:window|inner_position': () => ({ x: 0, y: 0 }),
        'plugin:window|outer_position': () => ({ x: 0, y: 0 }),
        'plugin:window|cursor_position': () => ({ x: 0, y: 0 }),
        'plugin:window|title': () => document.title,
        'plugin:window|set_title': ({ value }) => {
            document.title = `${value} - Tabby demo`
        },
        'plugin:window|set_fullscreen': ({ value }) => value ? document.documentElement.requestFullscreen().catch(() => null) : document.exitFullscreen().catch(() => null),

        'plugin:dialog|message': ({ message, title, buttons }) => {
            const labels: string[] = typeof buttons === 'object' && buttons
                ? Object.values(buttons as Record<string, string|string[]>).flat()
                : buttons === 'OkCancel' ? ['Ok', 'Cancel'] : buttons === 'YesNo' ? ['Yes', 'No'] : ['Ok']
            return messageBox(title ?? 'Tabby', message ?? '', labels)
        },
        'plugin:dialog|save': ({ options }) => pathPrompt('Save as', fs.join(downloads, options?.defaultPath ?? 'download'), 'A path in the demo\'s in-memory filesystem.'),
        'plugin:dialog|open': async ({ options }) => {
            const initial = options?.defaultPath || (options?.directory ? fs.join(host.home, 'Documents') : fs.join(downloads, 'site-assets.zip'))
            const result = await pathPrompt(options?.directory ? 'Choose a folder' : 'Open', initial, `Try a file under ${downloads} or ${fs.join(host.home, 'Documents')}.`)
            if (!result) {
                return null
            }
            return options?.multiple ? [result] : result
        },
        'plugin:clipboard-manager|read_text': () => navigator.clipboard?.readText().catch(() => clipboard) ?? clipboard,
        'plugin:clipboard-manager|write_text': ({ text }) => {
            clipboard = text
            navigator.clipboard?.writeText(text).catch(() => null)
        },
        'plugin:clipboard-manager|write_html': ({ altText, html }) => {
            clipboard = altText ?? html
            navigator.clipboard?.writeText(clipboard).catch(() => null)
        },
        'plugin:opener|open_url': ({ url }) => {
            if (/^https?:|^mailto:/.test(url)) {
                window.open(url, '_blank', 'noopener')
            }
        },
        'plugin:opener|reveal_item_in_dir': () => null,
        'plugin:updater|check': () => null,
        'plugin:log|log': () => null,
    }
    return { commands, host }
}
