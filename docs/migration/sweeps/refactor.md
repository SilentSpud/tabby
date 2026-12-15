# Sweep: refactor

Branch `migration/ws-sweep-refactor`. Scope: duplication between workstreams, consistency
(naming, error kinds, DI access, config writes, Solid 2 idioms, logging), structure (oversized
modules, package boundaries) and shared Rust patterns. Behaviour is unchanged except where a
row says so; public plugin-facing exports only grew (`FONT_AWESOME_ICONS`, `AutofocusOptions`).

## How the sweep was done

- Duplication: grep for helper names (`waitFor`, `sleep`, `bufferText`, `base64*`, `focus*`,
  `FormLine`, `toError`, `impl Serialize for`, `spawn_blocking`, `type StreamId`), `cmp` of
  data files, and a scan of every `../../tabby-*/src` import.
- Consistency: counts of `useService`/`inject`/`injector.get` in `.tsx`, config writes
  (`config.update` vs `store` mutation + `save()`), Solid 1 idioms (`onMount`, JSX `classList`,
  `.Provider`, `use:`, `on:`, `createResource`, `solid-js/web|store`), the vocabulary of Rust
  error kinds (`grep -o` over `Error::new("…")` and `kind()` arms), file-name suffixes.
- Structure: `wc -l` over all TS and Rust sources, outlines of the largest files.

## Findings

Confidence: H = verified by reading the code and tests, M = likely, L = judgement call.

| id | where | what | why it matters | conf. | decision |
|---|---|---|---|---|---|
| R1 | `crates/tabby-{net,serial,plugins,dragout}/src/lib.rs` (`impl Serialize for *Error`) | Four hand-written, identical `{kind, message}` `Serialize` impls | Four copies of the IPC error wire format | H | **fixed** 84ca4383: `tabby_stream::serialize_ipc_error` + `impl_ipc_error_serialize!` (doctest; new PluginError serialization test) |
| R2 | `crates/tabby-system/src/commands.rs:19`, `crates/tabby-pty/src/commands.rs:44` | Private `blocking()` helper in tabby-system, same `spawn_blocking` + JoinError mapping inline in tabby-pty | Copy-pasted IPC boilerplate | H | **fixed**: `tabby_stream::blocking` (test covers Ok, Err and panic) |
| R3 | `crates/tabby-serial/src/commands.rs:23`, `crates/tabby-plugins/src/commands.rs:27,41` | Same pattern with crate-specific error enums (JoinError → `io`) | Would need `From<tabby_stream::Error>` on PluginError, and the kind of a panic would change `io` → `other` | H | deferred: tiny gain, visible kind change |
| R4 | `crates/tabby-{net,serial}/src/lib.rs` | `pub type StreamId = u32` declared twice, tabby-stream used bare `u32` | The registry that issues ids should own the type | H | **fixed** ca42145e: `tabby_stream::StreamId`, re-exported by both crates |
| R5 | `crates/tabby-stream/src/error.rs:76`, `plugins/tabby-tauri/src/backend.ts:39` | Error kinds spelled two ways: io `TimedOut` → `"timedOut"` while net/ssh/http use `"timeout"` (CONTRACTS 2.2); `'invalid_data'` is the only snake_case kind | Callers matching on kinds would miss one spelling | H | **fixed** b3e21be2 (wire change of two kinds nothing matched on; test) |
| R6 | crate error types: `plugins/tabby-ssh/src/error.rs:6` (`kind: &'static str`), `NetError`, `SerialError`, `PluginError`, `DragOutError`, `tabby_stream::Error` (`kind: String`) | Six error types for one wire shape; ssh↔stream `From` impls remap kinds | Every new crate grows another enum; kind lists drift (R5) | M | deferred, sketch below (D2) |
| R7 | `frontend/src/{boot,connections,polish,settings,sidebar,terminal}Probe.ts` | 4 copies of `sleep`, 6 of `waitFor` (null-returning and throwing variants), 2 of `bufferText`, 5 env reads, repeated report writing; `entry.tsx` imported all five probe modules on every start | Copy-pasted probe plumbing; 5 IPC env reads and 5 chunk loads per app start for nothing | H | **fixed** 5f45fab7: `probeKit.ts` + `probes.ts` (reads env once, loads only enabled probes); per-probe timeouts kept; polish `h.*` helpers unchanged; vitest `probeKit.test.ts` |
| R8 | `plugins/tabby-ssh/src/session/{ssh,x11,forwards,socketChannel}.ts:1-5` | Four files reached into `../../../tabby-tauri/src/net` | Leaky boundary; `russh.ts` already showed the pattern | H | **fixed** 20e1cce8: `plugins/tabby-ssh/src/net.ts` is the one entry (mirrors `russh.ts`). The shims stay a separate TS project because tabby-tauri imports tabby-ssh (cycle); full extraction deferred (D1) |
| R9 | `frontend/src/entry.tsx:94` | `import('../../tabby-tauri/src/integrations')` | Frontend reaching into a package's src | H | **fixed** 3095beac: `tabby-tauri/integrations` alias (Vite + tsconfig paths), still its own chunk; stale "still on Angular" comments in `integrations*.ts`/`index.ts` rewritten |
| R10 | `plugins/tabby-better-sidebar/src/icons.json`, `plugins/tabby-settings/src/components/icons.ts:1` | Byte-identical 37 KB copy of tabby-core's `icons.json` in the sidebar (bundled twice); tabby-settings imported `../../../tabby-core/src/icons.json` | Duplicate data + leaky import | H | **fixed** cdb3f5b7: tabby-core exports `FONT_AWESOME_ICONS` (additive); both pickers use it; copy removed; test for the settings picker |
| R11 | `plugins/tabby-better-sidebar/src/components/modalFocus.ts` | `focusLater()` ref duplicating tabby-core `autofocus` (plus caret-at-end) | Two focus helpers; the sidebar one skipped `data-autofocus`, so the modal's initial focus could disagree | H | **fixed** 31e09a71: `autofocus({ caretAtEnd })` in tabby-core (test), sidebar modals use it |
| R12 | `plugins/tabby-terminal/src/components/settingsForm.tsx:9` | `FormLine` identical to tabby-settings' exported `FormLine` | Two copies of the settings row markup | H | **fixed** 629411d3: re-exported from tabby-settings |
| R13 | `plugins/tabby-terminal/src/components/settingsForm.tsx:20` (`RadioGroup`) vs `plugins/tabby-settings/src/components/settingsForm.tsx` (`RadioButtons`) | Two radio-group widgets | Duplication, but markup differs (label `<span>`, caller-supplied ids) | M | **fixed** on `update/settings-form`: one `settingsForm` in tabby-settings, `RadioGroup` replaced by `RadioButtons` |
| R14 | `plugins/tabby-better-sidebar/src/components/settingsTab.component.tsx:627` | Third `FormLine` | Different markup (hint icon, `.control` wrapper, `extra`) | H | not an issue |
| R15 | `plugins/tabby-tauri/src/{net/index.ts,russh/backend.ts,plugins/index.ts}` | Three hand-written parsers of `{kind, message}` rejections | Duplication at the IPC edge | H | **fixed** c3f7e603: `ipcErrorFields()` in `ipc.ts`; each shim keeps its own error class (NetError `.code`, russh plain `Error` + `.kind`, PluginsError) so callers see the same errors; test |
| R16 | `plugins/tabby-tauri/src/russh/encoding.ts:4` vs `plugins/tabby-core/src/bytes.ts` (`base64ToBytes`) | Second base64 codec | Duplication | M | deferred: the shims are a TS project without tabby-core (D1), and `atob` rejects input that `base64ToBytes` tolerates; moves with D1 |
| R17 | `plugins/tabby-better-sidebar/src/osClipboard.ts:84-110` | `parseFileName` re-implements `bytesToBinaryString`; `parseFileName*`/`parseShellIdListCount` parse Electron clipboard formats and look unused under Tauri (only the node test calls them) | Duplication / dead code | M | deferred to **deadcode** (likely removable rather than refactorable) |
| R18 | `plugins/tabby-better-sidebar/src/components/sidebarTree.component.ts` (5977 lines, class at :181) | One controller class holds tree, drag and drop, context menus, workspaces, tunnels, favorites, ping | Hardest file to change in the repo | H | deferred (D3): too large to split safely in this sweep without real-app coverage of every feature |
| R19 | `plugins/tabby-better-sidebar/src/components/sftpBrowser.component.ts` (3264 lines) | Same for the sidebar SFTP browser | As above | H | deferred (D3) |
| R20 | `plugins/tabby-ssh/src/components/sftpPanel*` vs `plugins/tabby-better-sidebar/src/components/sftp*` | Two SFTP UIs (and two tunnel UIs) | Duplicated features | H | not an issue now: the owner decided to keep both (memory/STATUS: "keep duplicate SFTP/tunnel UIs for now") |
| R21 | `plugins/tabby-tauri/src` | Platform plugin plus SSH config parsing, importers, shells, path quoting, context menus | "Grab-bag" | M | partly fixed by R9 (explicit integrations entry, accurate docs); file moves deferred (D1) |
| R22 | tests in tabby-better-sidebar, tabby-ssh, tabby-terminal, tabby-web | Import `../../tabby-core/src/ui/test-utils` | Test-only reach-in | H | not an issue (test helpers are not a public API; a `tabby-core/test-utils` alias is optional) |
| R23 | `plugins/tabby-linkifier/src/plugin.test.ts:7` | Test imports color-schemes `src/index` | Test-only | H | not an issue |
| R24 | `plugins/tabby-ssh/src/components/sftpPanel.view.tsx:4` | `import timesIcon from '../../../tabby-core/src/icons/times.svg?raw'` | Asset reach-in | M | deferred: needs an icon export policy for tabby-core (`transfersMenu` uses the same SVG) |
| R25 | `.tsx` without `.component`/`.view` suffix: `plugins/tabby-better-sidebar/src/components/profileIcon.tsx`, `plugins/tabby-ssh/src/components/sftpPanelHost.tsx`, `plugins/tabby-better-sidebar/src/mount.service.tsx`, two `settingsForm.tsx` | Naming outside CONTRACTS 3.4 | Minor inconsistency | L | deferred: rename churn would conflict with the parallel sweeps; `plugins/tabby-core/src/ui/*.tsx` primitives are fine as they are |
| R26 | all `.tsx` | Service access | `useService` 134×, `inject` only inside `di/` and `modal.tsx`, `useInjector` 8× for child injectors | H | not an issue (consistent) |
| R27 | all packages | Config writes | No `config.update()` exists; all writes are `store` mutation + `save()` (CONTRACTS 3.6); settings pages debounce via `createConfigSaver` | H | not an issue |
| R28 | all `.tsx` | Solid 1 idioms | 0 × `onMount`, JSX `classList`, `.Provider`, `use:`, `on:`, `createResource`, `solid-js/web`/`store` | H | not an issue |
| R29 | tabby-core 16, tabby-tauri 30, sidebar 14 `console.*` calls beside `LogService` loggers | Two logging styles | Console output is forwarded to the log file (`forwardConsoleToLog`), so nothing is lost | M | deferred: style only; convert when touching those files |
| R30 | `plugins/tabby-tauri/src/*.ts` | 5 command ids keep the `electron:` prefix | Ids are persisted keys (toolbar buttons, hotkeys) | H | not an issue (renaming would break user config) |
| R31 | workspace | `cargo fmt --check` is not clean (e.g. `crates/tabby-stream/src/commands.rs`) | Formatting drift between crates | H | deferred: a workspace-wide `cargo fmt` would conflict with the other sweeps; run once after they merge |
| R32 | `crates/tabby-system/src/shells.rs` (1058 lines), `crates/tabby-ssh/src/client.rs` (1131) | Large Rust files | Cohesive (shells: one detector per shell + 350 lines of tests) | M | not an issue |

Counts: 32 findings; 11 fixed (R1, R2, R4, R5, R7, R8, R9, R10, R11, R12, R15); 12 deferred
(R3, R6, R13, R16, R17 → deadcode, R18, R19, R21 partly, R24, R25, R29, R31); 9 not an issue
(R14, R20, R22, R23, R26, R27, R28, R30, R32).

## Deferred ideas, sketched

- **D1: a `tabby-ipc` workspace package.** Move `plugins/tabby-tauri/src/{ipc,streamClient}.ts`,
  `net/` and `russh/` into it (they already form their own TS project,
  `plugins/tabby-tauri/tsconfig.shims.json`). tabby-ssh and tabby-tauri then import `tabby-ipc/net` and
  `tabby-ipc/russh` through aliases instead of `../../tabby-tauri/src`, the cycle disappears, and
  the shims may import tabby-core's `bytes` (R16). Add it to the Vite aliases, tsconfig paths,
  `build-typings.mjs` and the shared-module import map only if third-party plugins need it.
  The rest of tabby-tauri's integration files (sshConfig, sshImporters, shells, pathQuote,
  context menus) move under `plugins/tabby-tauri/src/integrations/`.
- **D2: one Rust error type.** Make `tabby_stream::Error` the only IPC error: each crate keeps a
  small `kind` constants module and `From<CrateCause> for tabby_stream::Error` impls (russh,
  serialport, reqwest, tauri), and commands return `tabby_stream::Result`. tabby-ssh's
  `&'static str` kinds and the ssh↔stream kind remapping go away. Do it crate by crate; each
  crate's existing kind assertions are the safety net.
- **D3: split the sidebar controllers.** `SidebarPlusTreeComponent` → tree state + filtering,
  drag and drop (`onGroupDrop` and the live hit-testing, ~:2186), context menus/submenus
  (~:466-525 state, ~:4990 document click), workspaces, tunnels (`ActiveTunnel`,
  `RememberedTunnel`, grace timers), favorites, each a plain class the controller composes, so
  `ReactiveController` tracking still covers them through the controller's methods. Needs the
  sidebar probe extended to drag and drop, tunnels and workspaces first.

## Verification

On the branch after merging `origin/migration/tauri-solid` (aa07a032):

- `bun run typecheck` clean; `bun run lint` 0 errors (54 pre-existing warnings);
  `bun run test` green (vitest 227, unit 224, ssh-term 31, cargo workspace);
  `cargo clippy --workspace --all-targets -- -D warnings` clean; `bun run check:commands` ok;
  `bun run build` (release) ok; `bun run build:typings` ok (sample plugin compiles).
- Real-app probes against the release binary (the subset of `realAppProbes.sh` that covers the
  probe kit, the SSH net shim and the sidebar modals): boot, terminal, sidebar steps 1 and 2,
  connections (SSH/SFTP/telnet/serial), app-shell, polish harness (105/105): all PASS.
  Not re-run: bundle boot probes, tabby-web and demo e2e, `plugins/tabby-tauri/e2e/run.sh` (nothing they
  cover changed beyond what the boot probe exercises).
