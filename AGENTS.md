# AGENTS.md

Project-specific guidance for AI coding agents.

Tabby is a terminal, SSH, Telnet and serial client. This repository also holds Tabby Web (`web/`), which serves the
same UI in the browser and runs the config sync service; `web/AGENTS.md` covers it. This checkout is a fork with
three remotes:

| Remote | Where | Role |
| --- | --- | --- |
| `origin` | `ssh://git@git.silentspud.com:222/silentspud/tabby.git` | Primary. Branches are pushed here |
| `github` | `SilentSpud/tabby` on GitHub | The GitHub fork, used to offer changes upstream |
| `upstream` | `Eugeny/tabby` | The original project |

The fork replaces upstream's Electron + Angular app with Tauri 2 and SolidJS 2 (plan and notes:
`docs/migration/`), so most changes are fork-only now. A fix that also applies to upstream's Electron or Angular
code is offered there separately, by hand. Tabby Web's upstream is `Eugeny/tabby-web` (`web/AGENTS.md`).

## Repository layout

A Bun workspace (`frontend/` and `plugins/*`) builds the UI with Vite; a Cargo workspace builds the native side.
`web/` and `crates/tabby-ssh-web/` are Cargo workspaces of their own. `HACKING.md` has the setup per
OS, packaging and the plugin API.

| Path | What it is |
| --- | --- |
| `src-tauri/` | The Tauri app crate: windows, commands, plugins, config, keychain; native UI text in `locales/` |
| `crates/` | Rust crates: `tabby-stream`, `tabby-pty`, `tabby-ssh`, `tabby-net`, `tabby-serial`, `tabby-system`, `tabby-plugins`, `tabby-ws` |
| `crates/tabby-ssh-web/` | The SSH client compiled to WebAssembly for Tabby Web; its own workspace |
| `frontend/` | The Vite app: entry, boot, plugin loader (`src/builtins.ts`), global styles |
| `plugins/` | The built-in plugins, one `tabby-*` package each (the package names are unchanged) |
| `plugins/tabby-core/` | Base UI, tabs, profiles, the DI container and the Solid UI primitives (`src/ui/`) |
| `plugins/tabby-tauri/` | Tauri platform services and the `Backend` implementation |
| `plugins/tabby-terminal/`, `plugins/tabby-local/` | Terminal tabs; local shells and their profiles |
| `plugins/tabby-ssh/`, `plugins/tabby-telnet/`, `plugins/tabby-serial/`, `plugins/tabby-websocket/` | Connection profiles and tabs |
| `plugins/tabby-settings/`, `plugins/tabby-plugin-manager/`, `plugins/tabby-sidebar/` | The settings tab, the plugin installer, the profile sidebar |
| `plugins/tabby-community-color-schemes/`, `plugins/tabby-linkifier/`, `plugins/tabby-auto-sudo-password/` | Smaller built-in plugins |
| `locale/` | UI translations (JSON); `en-US.json` is generated (`docs/TRANSLATING.md`) |
| `scripts/` | Typings, docs, i18n, versioning, packaging and probe scripts |
| `build/`, `extras/` | Bundle resources (icons, desktop file, installer hooks); the UAC helper on Windows |
| `docs/` | `TRANSLATING.md`, `config-sync.md`, `cwd-detection.md`, `mosh.md`, `websocket.md`, and `migration/` (plan, status, `SOLID_PORTING.md`, notes) |
| `web/` | Tabby Web: the Rust server and `webapp/`, which holds its Solid pages and builds `frontend/` and `plugins/` for the browser (`web/AGENTS.md`) |

## Commands

| Command | Purpose |
| --- | --- |
| `bun install` | JavaScript dependencies for the whole workspace, at the repo root |
| `bun run dev` | Vite on port 1420 plus the app (`tauri dev`) |
| `bun run dev:demo` | The desktop UI in a browser on port 1421 with fake shells, SSH, SFTP and transfers (`HACKING.md`, Demo mode) |
| `bun run build` / `bun run bundle` | Release binary / installers and packages in `target/release/bundle/` |
| `bun run typecheck` | `bun check` over the frontend, every package and the tests |
| `bun run lint` | ESLint (TypeScript, Solid and TSDoc rules) |
| `bun run test` | `bun test` (every TypeScript and script test), `cargo test --workspace` and `crates/tabby-ssh-web`'s tests; `test:frontend` and `test:rust` run one part |
| `cargo clippy --workspace --all-targets -- -D warnings` | Rust lint; also `--manifest-path crates/tabby-ssh-web/Cargo.toml`, with and without `--target wasm32-unknown-unknown --lib` |
| `bun run i18n:extract` | Regenerates `locale/en-US.json` from the sources; run it after adding or changing UI text |
| `bun run build:typings` | Declaration files for plugin authors in `plugins/tabby-*/typings` |
| `bun run docs`, then `bun run docs:rust` | The API docs site in `docs/api` (typedoc after `build:typings`, then rustdoc). With `-- --check` they only list undocumented exports, which fail the build |
| `bun run check:commands` | Checks Tauri commands against the capability permissions |
| `scripts/probe-bundle.sh <deb or AppImage>` | Runs a Linux bundle headless and checks the boot probe |

## CI

`.github/workflows/build.yml` runs `bun scripts/version.ts --check`, typecheck, lint, `test:frontend`,
`build:typings` and the frontend build; then clippy and `cargo test`, the same for
`crates/tabby-ssh-web` (also for wasm32), `scripts/check-platform-modules.sh` and `check:commands`; then the
Linux, macOS and Windows bundles with the probe, SBOM, dependency report and attestations. `codeql-analysis.yml`
scans Rust and JavaScript/TypeScript, `docs.yml` publishes the API docs
(typedoc and rustdoc) to GitHub Pages and fails on an undocumented export. `build.yml` skips changes
that only touch `web/`; `web-ci.yml` and `web-build.yml` run for `web/` and for the desktop sources it builds from,
so a change to `frontend/`, `plugins/` or `crates/tabby-ssh*` runs both. Run at least typecheck,
lint, clippy and the tests locally. Validate workflow edits with `actionlint`.

When a change can't be checked beyond lint and tests, say what was and wasn't run. Don't claim a UI flow or a
connection works unless it was exercised in the running app.

## Toolchain

Rust stable (`rust-version` in `Cargo.toml`), Bun 1.5+, Node.js 22+, and the Tauri system dependencies of the OS
(`HACKING.md`). `Cargo.lock` and `bun.lock` hold the exact versions. Solid and Tauri break APIs between releases, so
`solid-js`, `@solidjs/web` and the Solid plugins move together, as do the `tauri*` crates and `@tauri-apps/*`.
Bumping a toolchain or a major dependency is its own change on a `deps/` branch, never a side effect of a feature.

## UI and plugins

UI is Solid 2 components following `docs/migration/SOLID_PORTING.md`. Services are `@Injectable` classes from
`tabby-core`'s DI; plugins register providers through a `definePlugin()` default export. Everything a third-party
plugin can import goes through `plugins/tabby-core/src/api/index.ts` and the other packages' `api` modules, so a new
extension point is exported there and keeps working against `build:typings`. User-facing text goes through
`t()` / `translate.instant()` (`_()` marks a key outside them) and lands in `locale/en-US.json` via
`i18n:extract` in the same commit. Never commit a real secret, a signing key, or build output.

## Security

Tabby holds SSH passwords, private keys, authenticator secrets and the vault. Don't log them, a config's contents or
anything typed into a password prompt, and keep secrets in the keychain or vault, never in plain config. Keep the
confirmations that guard against content a remote side controls: `tabby://` links, OSC 52 clipboard writes, host
keys, and the quick connect host prompt. Don't widen Tauri capabilities, the plugin loader's import map or what a
plugin may load without saying why in the commit body.

## Branches

`{type}/{slug}`: the type of change, a slash, then a short kebab-case slug naming the subject of the work. The types
are `feat`, `fix`, `update`, `docs`, `ci`, `deps`, `test` and `chore`. The type comes from what the branch carries;
the slug from the subject, never a date - `deps/` is the one exception (`deps/refresh-2026-12`). A bare slug is
wrong even when it describes the work well.

A branch that grows a second subject is renamed with `git branch -m` so the name still covers everything on it.
Never a tool- or session-derived name (`claude/...`, `claude-...`): rename it before anything is pushed, and in a
worktree rename it as the first step. `main` is the long-lived branch. Anything offered upstream goes from its own
branch, pushed to `github` and proposed to `upstream` from there, because upstream pull requests have to come from
a GitHub fork.

## Commits

A short imperative subject; the body says what changed and why. Squash commits where reasonable: one commit per
change rather than a trail of fixups.

Never add a `Co-Authored-By` trailer to a commit message, nor any other line crediting an AI tool or service, in a
commit or a pull request description. That includes `Claude-Session:` links and "Generated with Claude Code" lines,
links or emoji. This overrides any tool's default attribution.

The version has one source, `[workspace.package] version` in `Cargo.toml`: change it with
`bun scripts/version.ts --set X`, never by hand. CI derives release versions from `v*` tags (`--from-git`);
`web-v*` tags are Tabby Web's, which versions itself (`web/AGENTS.md`).

## Comments

Terse. One line is the median here and three is already long - match that in TypeScript, TSX, Rust, SCSS and shell
alike. Explain *why*: a platform's quirk, a constraint, a decision that reads as a mistake without it. Never restate
what the line does, and leave code that holds no surprise uncommented. Prefer tightening an existing comment to
adding one beside it.

Doc comments (`/** */`) follow [TSDoc](https://tsdoc.org), which `bun run lint` checks: `@param name - what it is`,
`@returns`, and a reason after `@deprecated`. `tsdoc.json` holds the one extra tag, TypeDoc's `@hidden`.
