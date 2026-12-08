# ui-connections notes

Branch `migration/ws-ui-connections`. Scope: tabby-ssh, tabby-telnet, tabby-serial on Solid + the
tabby-core DI. Work in progress: this file is updated as pieces land.

## Public exports of tabby-ssh (for ui-sidebar and other dependants)

Names are kept; shapes changed as follows.

| Export | Was | Now |
|---|---|---|
| `SSHTabComponent` | Angular component | Tab class (CONTRACTS 3.6), `static view = SSHTabView`, `hostTag = 'ssh-tab'`. Same fields: `sshSession`, `session` (`SSHShellSession`), `profile`, `openSFTP()`, `reconnect()`, `showPortForwarding()`. `sftpPanelVisible` / `sftpPath` / `activeKIPrompt` are reactive getters/setters. |
| `SFTPPanelComponent` | Angular component | **Plain class** (still subclassable, `instanceof` works, `SFTPPanelComponent['sftp']` is still `SFTPSession`). `@Injectable()`, constructor `(modals: ModalService, notifications, platform, commands)`. Inputs are fields set before `ngOnInit()`: `session`, `path`, `cwdDetectionAvailable`. Outputs are RxJS `EventEmitter`s: `closed`, `pathChange`. `static view = SFTPPanelView`. Reactive getters: `sftp`, `path`, `fileList`, `filteredFileList`, `pathSegments`, `editingPath`, `showFilter`, `filterText`, `shouldShowCWDTip`. Methods unchanged: `navigate`, `open`, `goUp`, `upload`, `uploadFolder`, `uploadOne`, `uploadOneFolder`, `download`, `downloadItem`, `downloadFolder`, `openCreateDirectoryModal`, `buildContextMenu`, `showContextMenu`, `getIcon`, `getModeString`, `clearFilter`, `close`, ... `updateFilteredList` and the version counter `changed` are `protected` (was private) so subclasses can extend the list logic. |
| `SFTPPanelView` (new) | – | Solid view `(props: { panel: SFTPPanelComponent, class?: string })`, from `tabby-ssh/src/components/sftpPanel.view.tsx`. |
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

## Status

- Done (tests in `tabby-ssh/src/components/components.test.tsx`): DI swap of all services and
  providers; host key, create-directory, delete, port forwarding config + modal, KI auth panel, SFTP
  panel (class + view + host), SSH settings tab, SSH / telnet / serial profile settings.
- Waiting for ui-terminal (base tab classes and `ColorSchemeSelector`, `LoginScriptsSettings`,
  `InputProcessingSettings` Solid components) and ui-settings (`SettingsTabProvider`): tab classes
  and views, `definePlugin` modules, builtins registration.
