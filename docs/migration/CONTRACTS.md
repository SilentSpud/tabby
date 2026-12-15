# Migration contracts

Binding interfaces between the parallel workstreams of the Tauri v2 + SolidJS 2 migration.
Read `PLAN.md` for background and `STATUS.md` for who owns what. If a contract here is wrong or
missing something, do not silently diverge: implement the closest compatible version, and
describe the change at the top of your branch's `docs/migration/notes/<workstream>.md`.

## 0. Ground rules

- Integration branch: `migration/tauri-solid`. Each workstream works on its own branch
  `migration/ws-<name>` created from it, commits often, pushes, and opens **no** pull request.
- Target: Tauri 2.13 (`tauri`, `@tauri-apps/api` 2.x, official plugins 2.x), `solid-js` 2.0.5,
  `@solidjs/web` 2.0.5, `@solidjs/vite-plugin` 3.x, `@kobalte/core` 2.1, `solid-sonner`,
  `@solid-primitives/i18n`, `@xterm/xterm` 6, TypeScript 5.x or newer, Vite.
- Electron, Angular, zone.js, ng-bootstrap, ngx-*, Pug and Webpack are removed by the end.
  Until the final integration wave, leave existing Angular code compiling where you don't own it.
- No Node built-ins in frontend code. Binary data is `Uint8Array`; text uses `TextEncoder`/`TextDecoder`.
- Keep user data compatible: same config file location and format, same vault format, keychain
  entries readable from what `keytar` wrote, `sidebarPlus.*` keys untouched.
- Every workstream adds tests for what it builds (Rust: `cargo test`; TS: `node --test` or Vitest).

## 1. Repository layout (target)

```
Cargo.toml                 # workspace: src-tauri, crates/*
src-tauri/                 # Tauri app crate `tabby-app` (tauri.conf.json, capabilities/, icons/)
crates/tabby-stream/       # stream registry, Channel transport, backpressure
crates/tabby-pty/          # portable-pty sessions, cwd + child process info
crates/tabby-ssh/          # russh client, channels, auth, forwards, X11, agent, SFTP
crates/tabby-net/          # TCP connect/listen streams (telnet, forwards, proxies)
crates/tabby-serial/       # serial ports
crates/tabby-system/       # config IO, keychain, fonts, shells, OS info, UAC helper, portable mode
crates/tabby-plugins/      # npm registry search/install/uninstall, tabby-plugin:// scheme
frontend/                  # Vite app: index.html, entry, plugin loader, import map, global styles
plugins/tabby-tauri/               # TS package: platform services + Backend implementation on @tauri-apps/api
plugins/tabby-*/                   # existing packages, ported to Solid in place (src/**/*.tsx)
```

## 2. Rust ↔ frontend protocol

All commands are `#[tauri::command]`, snake_case names, arguments camelCase on the JS side.
Errors are returned as `{ kind: string, message: string }` (serde) and surface in TS as `BackendError`.

### 2.1 Streams (shared by pty, ssh channels, ssh agent, tcp, serial)

Every byte stream is registered in the one `tabby-stream` `StreamRegistry` (backends implement
`StreamBackend`; AsyncRead/AsyncWrite backends use `tabby_stream::io::spawn_io`) and identified by
`id: u32`. Every command, the `stream_*` ones included, is an unprefixed app command (no
`plugin:x|` prefix; the crates contribute `CommandSet`s to the app's `CommandRouter`).
The TS client of this protocol is `plugins/tabby-tauri/src/streamClient.ts`, used by `TauriBackend`, the
`net` shim and the russh shim.

- Opening commands take two channels and return `{ id: number, ...extra }`:
  - `onData: Channel<Raw bytes>`: output, sent as `InvokeResponseBody::Raw` (TS receives `ArrayBuffer`).
    Coalesce output to at most ~64 KiB or ~16 ms per message.
  - `onEvent: Channel<StreamEvent>` JSON `{ event, data?, position }`:
    `{event:"exit", data:{code?:number, signal?:string}}`, `{event:"error", data:{kind, message}}`,
    `{event:"end"}` (the remote side half-closed: TCP FIN, serial EOF, SSH EOF; the stream stays
    writable), `{event:"closed"}` (always last), plus kind-specific events (e.g.
    `{event:"cwd", data:{path}}`, ssh `extendedData`).
  - **Ordering:** the two channels are not ordered relative to each other. `position` is the number
    of output bytes sent on the data channel (to the current sink) before the event. The client
    holds an event back until it has received `position` bytes, and keeps later events behind it.
    `stream_attach` starts a new sink, so `position` restarts at 0.
- `stream_write(id, data)` (async; resolves once the backend accepted the bytes): `data` is sent as
  raw bytes (`Uint8Array`; Rust reads `tauri::ipc::Request` raw body with the id in a header
  `x-stream-id`), or as `number[]` fallback. Clients serialize writes and `stream_end` per stream.
- `stream_end(id)`: half-close the write side after queued writes (TCP shutdown, SSH EOF).
  Streams that cannot half-close (pty) reject with kind `unsupported`.
- `stream_ack(id, bytes)`: credit-based backpressure. The producer pauses once more than
  `MAX_UNACKED = 4 MiB` (configurable) is unacknowledged, and resumes below `LOW_WATER = 1 MiB`.
  Port the semantics of `app/lib/pty.ts` (`ack`, `pause`, `resume`).
  **SSH channels and agent streams have flow control off** (acks are accepted and ignored): russh
  adjusts the SSH window on arrival, and one unread channel must not stall the connection.
- `stream_resize(id, cols, rows)` (pty and ssh shell channels; no-op otherwise). On SSH it is
  ordered with the writes around it.
- `stream_close(id)`; `stream_kill(id, signal?)` for processes; `stream_exists(id)`,
  `stream_attach({id,onData,onEvent})` for re-attaching (pty restore).

### 2.2 Command groups (names are binding; payload details are owned by the workstream)

| Group | Commands |
|---|---|
| pty | `pty_spawn({command,args,cwd,env,cols,rows,onData,onEvent}) -> {id,pid}`, `pty_get_cwd(id)`, `pty_has_children(id)`, `pty_get_pid(id)` |
| net | `tcp_connect({host,port,timeoutMs?,onData,onEvent} \| {path,...}) -> {id,remoteAddress,remotePort,localAddress,localPort}`, `tcp_listen({host,port,protocol?:'tcp'\|'socks5',onConnection}) -> {listenerId,host,port}`, `tcp_unlisten(listenerId)`, `tcp_accept({pendingId,onData,onEvent}) -> {id}`, `tcp_reject(pendingId)` |
| serial | `serial_list()`, `serial_open({path,baudRate,dataBits,stopBits,parity,rtscts,xon,xoff,xany,onData,onEvent}) -> {id}`, `serial_update(id, baudRate)` |
| ssh | `ssh_*` (see 2.3), `sftp_*` |
| config | `config_path()`, `config_read() -> string`, `config_write(content)` (atomic), `config_dir()` |
| keychain | `keychain_get(service,account)`, `keychain_set(service,account,password)`, `keychain_delete(service,account)`: keytar-compatible entry naming on all OSes |
| system | `os_info() -> {platform,arch,release,version,hostname,homedir}`, `fonts_list() -> string[]` (monospace first), `shells_detect() -> Shell[]`, `env_vars()`, `app_info() -> {version,portable,configDir,userPluginsDir}` |
| fs | `fs_stat`, `fs_read_dir`, `fs_read_file`, `fs_write_file`, `fs_mkdir` (`private: true`: 0700, must be owned by the user; for temp copies), `fs_remove`, `fs_exists`, `temp_dir()`: used by SFTP transfers, linkifier, drag-out, editor launcher |
| process | `process_spawn_detached({command,args,cwd})` (external editor), `open_path`, `uac_spawn({command,args,cwd})` (Windows, detached; elevated tabs run `app_info().uacHelperPath` through `pty_spawn` instead) |
| http | `http_request({request:{method,url,headers,body?,timeoutMs?}}) -> {status,statusText,headers,body}` (tabby-system; text bodies; error statuses resolve, network failures reject with kind `network`/`timeout`/`invalidArgument`). Sent from Rust, so not subject to the web view's CORS rules: config sync, release notes |
| dragout | `drag_out_start({paths})`: native drag of local files to the OS |
| plugins | `plugins_list_installed()`, `plugins_search(query)`, `plugin_install(name,version)`, `plugin_uninstall(name)`; scheme `tabby-plugin://<package>/<path>` |
| window | Use `@tauri-apps/api/window` from TS wherever possible; Rust adds `window_set_vibrancy`, `window_set_progress`, `window_flash`, `docking_*` only where JS APIs are missing; app shell: `window_set_opacity({opacity})`, `window_set_traffic_light_position({x,y})` (macOS), `app_set_dock_menu({items})` (macOS, clicks as event `dock-menu-click {id}`), `app_set_jump_list({categories})` (Windows), `plugin:caption-buttons|set_buttons({buttons})` (Windows: the drawn window buttons act as the system's, state as event `caption-buttons://state`), `app_new_window`, `app_relaunch`, `app_quit`; no-ops succeed on other OSes |

### 2.3 SSH

`crates/tabby-ssh` plus `plugins/tabby-tauri/src/russh/` (TS) re-create the API of the `russh` npm package
that `plugins/tabby-ssh/src/session/*` and `tabby-better-sidebar` use today, with the same class and method
names so that session orchestration code keeps working with minimal edits:
`SSHClient.connect`, `AuthenticatedSSHClient` (`authenticateWithPassword`, `authenticateWithKeyPair`,
`authenticateWithAgent`, `authenticateWithAgentIdentity`, `authenticateNone`,
`startKeyboardInteractiveAuthentication`, `continueKeyboardInteractiveAuthentication`,
`openSessionChannel`, `activateChannel`, `openTCPForwardChannel`, `forwardTCPPort`,
`stopForwardingTCPPort`, `tcpChannelOpen`, `x11ChannelOpen`, `agentChannelOpen`, `activateSFTP`,
`disconnect`, `banner`), `Channel`, `NewChannel`, `SFTP`, `SFTPFile`, `SFTPDirectoryEntry`,
`SFTPFileType`, `KeyPair`, `SshPublicKey`, `parsePublicKey`, `SshTransport`, `SSHAgentStream`,
`AgentConnectionSpec`, `isPageantRunning`, `getSupported*`. Rust commands are prefixed `ssh_` / `sftp_`.
Channels are streams (2.1): `ssh_channel_activate` and `ssh_agent_connect` return the registry
stream id, which the `ssh_channel_request_*` commands also take; I/O uses the generic `stream_*`
commands (there are no `ssh_stream_*` commands). Server callbacks (host key check, keyboard-interactive prompts, banner,
incoming forwarded connections) arrive as events on a per-client `onEvent` channel and are answered
with `ssh_reply(clientId, requestId, payload)`.

## 3. Frontend contracts

### 3.1 Backend (plugins/tabby-core/src/api/backend.ts)

```ts
export abstract class Backend {
  abstract streams: StreamsAPI      // openPty/openTcp/openSerial return BackendStream
  abstract config: ConfigAPI
  abstract keychain: KeychainAPI
  abstract system: SystemAPI
  abstract fs: FsAPI
  abstract process: ProcessAPI
  abstract plugins: PluginsAPI
  http: HttpAPI = fetchHttpAPI       // request({method,url,headers,body,timeoutMs}) -> {status,statusText,headers,body}
}
export interface BackendStream {
  readonly id: number
  readonly output$: Observable<Uint8Array>
  readonly events$: Observable<StreamEvent>
  write (data: Uint8Array): Promise<void>
  resize (cols: number, rows: number): Promise<void>
  ack (bytes: number): void
  close (): Promise<void>
  kill (signal?: string): Promise<void>
}
```
`tabby-tauri` implements it over `invoke` + `Channel` (`http` over `http_request`). `tabby-web` may implement it over WebSocket; it keeps the `fetch`-based default `http`, so CORS applies there.

### 3.2 Async platform API

These become async (`Promise`-returning) everywhere, callers updated:
`PlatformService.readClipboard`, `HostWindowService.isMaximized` (also exposed as a cached
`maximized` field kept current from window events), `PlatformService.getOSRelease` and
`getAppVersion` (cached at boot by `tabby-tauri`, so they may stay sync), PTY spawn/exists/pid.

### 3.3 Dependency injection (plugins/tabby-core/src/di)

Angular DI is replaced by a small container with the same shapes, so services port mechanically:
- `@Injectable({ providedIn?: 'root' })`, `@Inject(token)`, `@Optional()` decorators exported from
  `tabby-core` (constructor injection via `emitDecoratorMetadata` / `design:paramtypes`).
- Providers: `{ provide, useClass | useValue | useFactory | useExisting, multi?, deps? }`.
- Tokens: classes (existing abstract classes such as `ConfigProvider` keep working) or
  `new InjectionToken<T>(name)`.
- `Injector` with `get(token)`, `getAll(token)` for multi, child injectors (per tab/component).
- Solid access: `<InjectorProvider value={injector}>` and `inject(token)` / `useService(token)` hooks.
- Plugins export `default definePlugin({ id, providers, imports?, bootstrap? })` instead of an NgModule.

### 3.4 UI conventions

- Components are `.tsx` beside their old `.ts`, same base name; delete the `.pug` and Angular class when ported.
- Existing SCSS is reused (Bootstrap 5 classes stay); `styleUrls` become plain imports, scoped by a root class.
- Modals: `NgbModal.open(Component)` becomes `modals.open(Component, props) -> { result: Promise }`
  from tabby-core (Kobalte Dialog underneath). Dropdowns/tooltips/tabs/typeahead from tabby-core `ui/` wrappers.
- Toasts: `NotificationsService` keeps its API, backed by solid-sonner.
- i18n: `TranslateService.instant(key, params)` keeps its API; templates use `t('...')`. `.po` files stay.
- RxJS → UI: `useObservable(obs$, initial)` built on Solid 2 `from()`.
- Solid 2 rules: split `createEffect(compute, effect)`, `onSettled` not `onMount`, draft store setters,
  no `use:`/`on:`/`classList`, context components instead of `.Provider`, `flush()` only at imperative edges.

### 3.5 Build

- `frontend/` is the Vite app; built-in plugins are imported statically (`frontend/src/builtins.ts`).
- Third-party plugins: ESM bundles loaded at runtime from `tabby-plugin://`, sharing singletons via an
  import map generated at boot (`solid-js`, `@solidjs/web`, `rxjs`, `tabby-core`, `tabby-terminal`, `tabby-settings`, `tabby-ssh`, `tabby-local`).
- Root `package.json` scripts at the end: `dev` (`tauri dev`), `build` (`tauri build`), `test`, `lint`.

### 3.6 Views and tabs (core-api)

Tabs keep their model classes; Angular templates become Solid *views* linked to them.

**Files.** `x.component.ts` holds the tab class: state, logic, lifecycle, no DOM framework.
`x.view.tsx` holds its Solid view. The class names the view and the host element tag:

```ts
// myTab.component.ts
@Injectable()                                     // required: emits design:paramtypes
export class MyTabComponent extends BaseTabComponent {
    static view = MyTabView                       // TabView<MyTabComponent>
    static hostTag = 'my-tab'                     // was the Angular selector; keep it for CSS
    output = ''
    private outputVersion = new Version('my-tab.output')

    constructor (injector: Injector, private platform: PlatformService) {
        super(injector)
        this.setTitle('My tab')
    }

    onInit () { /* before the first render; inputs are assigned */ }
    ngAfterViewInit () { /* host element is in its container (in the document under TabBody) */ }

    get text (): string { this.outputVersion.track(); return this.output }
    append (s: string) { this.output += s; this.outputVersion.bump() }
}

// myTab.view.tsx
export function MyTabView (props: TabViewProps<MyTabComponent>) {
    const platform = useService(PlatformService)  // the root injector is provided to every view
    return <div class='my-tab'>
        <h1>{props.tab.title}</h1>                 {/* BaseTabComponent getters are reactive */}
        <pre>{props.tab.text}</pre>
    </div>
}
```

**Rules.**
- Tabs are created only by `TabsService.create({ type, inputs })` (or `AppService.openNewTab*`),
  which calls `injector.instantiate(type)` and then assigns `inputs`. Constructors take the
  `Injector` first when they extend `BaseTabComponent`, which has a protected constructor, so
  subclasses declare their own public one.
- A tab owns one host element (`static hostTag`, class `tab-view`). Its view is mounted once, in
  its own Solid root with the root injector, on the first `insertIntoContainer(container)`. Later
  calls move the same element. This replaces `hostView`/`ViewContainerRef.insert/detach`, so
  terminals keep their DOM when moved between panes. `removeFromContainer()` detaches it.
  The view is rendered with `insert`, not `render`: its DOM appears in the running flush (or the
  next one), so code that needs the view's DOM belongs in the view (`ref`, `onSettled`), not in
  `ngAfterViewInit`.
- Lifecycle: `onInit()` runs before the first render, and `ngAfterViewInit()` after the host is
  first inserted. On `destroy()` the tab emits `destroyed$`, and `onDestroy()` disposes the
  view root and removes the element. The deprecated `ngOnInit()`/`ngOnDestroy()` are the entry
  points the host calls and forward to these, so overrides of either name run.
- The app shows tabs with `<TabBody tab active />` (tabby-core), which inserts the tab in
  `onSettled`. Split tabs insert child tabs into their own host
  (`split-tab > .child`). The split view (`SplitTabView`) renders one overlay root element next
  to them and must not replace the host's children.
- Reactive state on plain classes uses `Version` (`track()` in getters, `bump()` after writes)
  from tabby-core. `BaseTabComponent` already does this for `title`, `customTitle`, `color`,
  `icon`, `hasActivity`, `hasFocus`, `pinned` and `parent`. RxJS subjects (`titleChange$`,
  `progress$`, `destroyed$`, ...) are unchanged.
- `AppService.tabs` and `activeTab` are reactive. The array is replaced, never mutated, on every
  change. `SplitTabComponent.layoutVersion` bumps on every layout change.
- `ConfigService.store` keeps mutation-style access (`config.store.a.b = x; config.save()`). Reads
  inside computations are reactive per key, and `changed$`/`ready$`/`save()` keep their meaning.

**Providers that referred to Angular components** now refer to Solid components (`Component<P>`,
optionally `lazy()`), or to tab classes:

| API | Value |
| --- | --- |
| `ProfileProvider.settingsComponent` | `Component<ProfileSettingsProps<P>>`, props `{ profile, update(fn), onSave(hook) }` |
| `SettingsTabProvider.getComponentType()` (tabby-settings) | a Solid component with no props |
| `SETTINGS_TAB` token (tabby-core) | the settings tab class, replaces `nodeRequire('tabby-settings')` |
| `TabRecoveryProvider.recover()` | `NewTabParameters` with a tab class, as before |
| Modals | `ModalService.open(Component, props)`; `RenameTabModal`, `UnlockVaultModal`, `SelectorModal`, `PromptModal` in tabby-core |
| Root UI | `{ provide: ROOT_COMPONENT, useValue: AppRoot }` (tabby-core's `coreUIPlugin` provides the placeholder) |

`ViewComponent<P>` (tabby-core) is the type to use for such fields in new provider APIs.

**Plugins.** `tabby-core` exports `corePlugin` (default export) and `coreUIPlugin`. Platform
plugins (`tauriPlugin` from tabby-tauri, `browserPlatformPlugin` in `frontend/src/platform`)
import `corePlugin` and provide `Backend`, `PlatformService`, `HostWindowService`, `HostAppService`,
`LogService`, `UpdaterService` and `DockingService`. Work that used to be in an NgModule constructor
goes into `bootstrap(injector)`, usually as `injector.instantiate(SomeController)`. Host work that must
finish before any service exists (`app_ready`) is the frontend's `boot({ prepare })`.
