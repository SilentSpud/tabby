# Migration status

Orchestrated from the coordinator session on branch `migration/tauri-solid`. Workstreams run as
parallel local agents in separate git worktrees (rules: `WORKER_RULES.md`), each on
`migration/ws-<name>`, and the coordinator merges them into the integration branch. Contracts: `CONTRACTS.md`. Background: `PLAN.md`.

Each workstream records its decisions, deviations from the contracts and anything left undone in
`docs/migration/notes/<name>.md` on its branch.

## Wave 1: foundations (parallel)

| Workstream | Branch | Scope | State |
|---|---|---|---|
| rust-core | `migration/ws-rust-core` | Cargo workspace, `src-tauri` app shell (multi-window, single instance, deep link, CLI, global shortcut, tray, window state, vibrancy, docking, updater config), `tabby-stream`, `tabby-pty`, `tabby-system` (config, keychain, fonts, shells, OS info, fs, process, portable mode) | pending |
| rust-ssh | `migration/ws-rust-ssh` | `crates/tabby-ssh` on russh + Tauri commands, TS `russh` API shim in `tabby-tauri/src/russh/` | pending |
| rust-io | `migration/ws-rust-io` | `tabby-net` (TCP connect/listen), `tabby-serial`, `tabby-plugins` (registry, install, `tabby-plugin://` scheme), native drag-out | pending |
| ts-backend | `migration/ws-ts-backend` | `Backend` API in tabby-core, `tabby-tauri` platform services, async platform API, Buffer→Uint8Array, vault on WebCrypto, sessions (local/serial/telnet/ssh) on `BackendStream` | pending |
| solid-foundation | `migration/ws-solid-foundation` | DI container, `definePlugin`, Vite `frontend/`, Solid UI primitives (modal, dropdown, nav, tooltip, typeahead, toasts, i18n, drag and drop, directive refs), RxJS bridge, porting guide `docs/migration/SOLID_PORTING.md` | pending |

## Wave 2: Solid UI ports (after solid-foundation merges)

| Workstream | Scope |
|---|---|
| ui-core | tabby-core components: app root, tab bar and headers, split layout, selector, modals, welcome, transfers |
| ui-terminal | tabby-terminal components, xterm frontend, decorators, color scheme editor, search |
| ui-settings | tabby-settings, plugin manager |
| ui-connections | tabby-ssh, tabby-telnet, tabby-serial, tabby-local UIs |
| ui-sidebar | tabby-better-sidebar |
| ui-misc | linkifier, auto-sudo-password, community color schemes, tabby-web, tabby-web-demo |

## Wave 3: integration

Remove Electron, Angular and Webpack; wire built-ins into `frontend/`; Tauri bundling for
Windows/macOS/Linux; CI; full test pass; docs.

## Log

- 2026-12-08: Tauri build dependencies installed system-wide; Wave 1 launched as local agents.
- 2026-12-08: integration branch created from `feature/builtin-better-sidebar` (built-in sidebar, commit 1125513c).
