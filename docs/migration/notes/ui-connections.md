# ui-connections notes

Branch `migration/ws-ui-connections`. Scope: tabby-ssh, tabby-telnet, tabby-serial on Solid + the
tabby-core DI. Status: done; the real-app probe passes, but needs the two Rust fixes listed below.

## Public exports of tabby-ssh (for ui-sidebar and other dependants)

Names are kept; shapes changed as follows.

| Export | Was | Now |
|---|---|---|
| `SSHTabComponent` | Angular component | Tab class (CONTRACTS 3.6), `static view = SSHTabView`, `hostTag = 'ssh-tab'`. Same fields: `sshSession`, `session` (`SSHShellSession`), `profile`, `openSFTP()`, `reconnect()`, `showPortForwarding()`. `sftpPanelVisible` / `sftpPath` / `activeKIPrompt` are reactive getters/setters. |
| `SFTPPanelComponent` | Angular component | **Plain class** (still subclassable, `instanceof` works, `SFTPPanelComponent['sftp']` is still `SFTPSession`). `@Injectable()`, constructor `(modals: ModalService, notifications, platform, commands)`. Inputs are fields set before `ngOnInit()`: `session`, `path`, `cwdDetectionAvailable`. Outputs are RxJS `EventEmitter`s: `closed`, `pathChange`. `static view = SFTPPanelView`. Reactive getters: `sftp`, `path`, `fileList`, `filteredFileList`, `pathSegments`, `editingPath`, `showFilter`, `filterText`, `shouldShowCWDTip`. Methods unchanged: `navigate`, `open`, `goUp`, `upload`, `uploadFolder`, `uploadOne`, `uploadOneFolder`, `download`, `downloadItem`, `downloadFolder`, `openCreateDirectoryModal`, `buildContextMenu`, `showContextMenu`, `getIcon`, `getModeString`, `clearFilter`, `close`, ... `updateFilteredList` and the version counter `changed` are `protected` (was private) so subclasses can extend the list logic. |
| `SFTPPanelView` (new) | – | Solid view `(props: { panel: SFTPPanelComponent, class?: string })`, from `plugins/tabby-ssh/src/components/sftpPanel.view.tsx`. |
| `SFTPPanel` (new) | `sftp-panel` element | Solid component that mounts a panel: `{ session?, path?, cwdDetectionAvailable?, onPathChange?, onClosed?, panel?: SFTPPanelComponent, panelType?: Type<SFTPPanelComponent>, class? }`. Pass `panelType` to instantiate a subclass (its `static view` renders it) or `panel` for an instance you made yourself (then you set inputs and call `ngOnInit()`). |
| `SFTPFile`, `SFTPSession` | | unchanged (`session/sftp.ts`) |
| `SSHSession`, `KeyboardInteractivePrompt` | | unchanged; `SSHSession` now opens modals with `ModalService` |
| `KeyboardInteractiveAuthComponent` | Angular component | Alias of the Solid component `KeyboardInteractiveAuthPanel` `{ profile, prompt, step?, onDone?, class? }`. |
| `PasswordStorageService`, `SSHMultiplexerService`, `SSHProfileImporter`, `AutoPrivateKeyLocator`, `SFTPContextMenuItemProvider`, `ForwardedPortConfig`, `PortForwardType`, `SSHProfile`, ... | | unchanged (DI decorators from tabby-core) |
| default export | `SSHModule` (NgModule) | `definePlugin({ id: 'tabby-ssh', ... })` |

Modals (Solid, open with `ModalService.open(C, props)`): `HostKeyPromptModal {selector, digest}` →
`boolean`; `SFTPCreateDirectoryModal` → `string`; `SFTPDeleteModal {sftp, item}`;
`SSHPortForwardingModal {session}`. Profile editor: `SSHProfileSettings`
(`ProfileSettingsProps<SSHProfile>`). Settings tab: `SSHSettingsTab`.

`CommandContext.sftpPanel` is still the `SFTPPanelComponent` instance.

## Status: done and verified

- No `@angular/*`, `@ng-bootstrap/*`, `ngx-*`, `.pug`, `NgZone`, `setImmediate` or `nodeRequire` left
  in tabby-ssh, tabby-telnet or tabby-serial (Angular peer dependencies removed from their package.json).
- Each package's default export is `definePlugin()`, registered in `frontend/src/builtins.ts`.
  `tabby-ssh` is also a shared module in `entry.tsx`.
- Registered at ui-misc's request: tabby-auto-sudo-password (its plugin now has
  `imports: [corePlugin, terminalPlugin, sshPlugin]`). tabby-tauri's `tauriIntegrationsPlugin` (SSH importers,
  private key locator, SFTP "edit locally") replaces `tauriLocalIntegrationsPlugin` in `entry.tsx`'s
  platform extras; it imports the local plugin. In the app, all 16 plugins load (checked in the probe log).
- Ported: the SSH, telnet and serial tab classes and Solid views (toolbar, SFTP panel slide, KI panel);
  host key, create-directory, delete and port forwarding modals; KI auth panel; SFTP panel; SSH settings
  tab; SSH, telnet and serial profile editors (with the serial port and baud typeaheads). The SSH session
  now uses `ModalService` for its username, password and passphrase prompts.
- Tests:
  - `plugins/tabby-ssh/src/components/components.test.tsx` has 11 vitest cases.
  - `plugins/tabby-ssh/test/*.test.ts` (node) passes; the multiplexer test now stubs `tabby-core`.
  - frontend `tsc`, `vitest` and `vite build` are green.
  - `npm run test:unit` passes all 212 tests.
- **Real app (`frontend/scripts/connectionsProbe.sh [screenshot-dir]`, report `ok: true`):**
  - **SSH:**
    - Connects to a non-root sshd on a random port with an ed25519 key and shows the host key modal.
    - Runs a command (`ui-conn says 42`).
    - Toolbar status icon; opens SFTP, lists a directory and navigates by editing the path.
    - Uploads via "Upload files"; downloads via the context menu (Create directory / Download / Delete).
    - Creates a directory through the modal, then closes the panel.
  - **Telnet** against a Python server: greeting and echo, toolbar host:port.
  - **Serial** via a socat pty (`exec:cat`): echo, toolbar path and baud, tab title.
  - Screenshots are in `docs/migration/screenshots/ui-connections/`.

## Needed from other workstreams (found by the probe)

1. **stream-unify / rust-ssh:** `ssh_channel_activate` is a sync `#[tauri::command]`. It runs on the
   main thread, where `SshChannel::spawn` calls `tokio::spawn` and panics ("no reactor running"),
   crashing the app when a shell opens. Fix: make it `pub async fn`.
2. **rust-io / stream-unify:** `fs_read_file` ignores the `offset` and `length` that `backend.ts`
   sends. `TauriFileUpload.read()` therefore gets the whole file on every chunk and an SFTP upload
   never ends.
3. **ui-core / ui-terminal (cosmetic):** `appRoot.component.scss` styles every descendant `.content`
   with `flex-direction: column-reverse`, which leaks into `.terminal-toolbar > .content` (Angular's
   encapsulation used to prevent this). The toolbar items stack vertically, as the telnet screenshot
   shows. Fix: scope the appRoot rule to `> .content`, or set `flex-direction: row` in
   `terminalToolbar.component.scss`.

Items 1 and 2 are in `notes/ui-connections-rust-fixes.patch`. They are not committed here because I
don't own those crates. The probe passes only with that patch applied: `git apply` it, then rebuild with
`cargo build -j 6 -p tabby-app --features custom-protocol`.

## Deviations

- `SFTPPanelComponent` is a class with a separate view so subclasses keep working (see above).
- `@HostListener('click')` on the SSH tab is now a native listener on `hostElement`. It ignores clicks
  inside `.sftp-panel-container`, because Solid delegates `onClick`, so `stopPropagation()` there
  comes too late.
- Tab classes declare `static view: TabView`, so a subclass view's props type-check against the
  base's static side.

## Left

- Port forwards and X11 or agent forwarding transport belong to stream-unify; the UI for them is
  ported but not exercised in the probe.
- Password and keyboard-interactive auth are tested only with vitest. The probe uses key auth.

## Shared files I touched

- `frontend/tsconfig.json` and `frontend/vite.config.ts`: aliases for tabby-ssh, tabby-telnet,
  tabby-serial and tabby-auto-sudo-password. The test alias for addon-ligatures is upstream's.
- `frontend/src/builtins.ts`: four plugins, plus the comment.
- `frontend/src/entry.tsx`: the tabby-ssh shared module, the connections probe hook, and
  `tauriIntegrationsPlugin` in extras.
- `plugins/tabby-auto-sudo-password/src/index.ts`: `imports` (ui-misc asked for this).
- New: `frontend/src/connectionsProbe.ts` and `frontend/scripts/connectionsProbe.sh`.
