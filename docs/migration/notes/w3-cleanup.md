# w3-cleanup

Branch `migration/ws-w3-cleanup`. Electron, Angular, webpack, Pug and the old `web/` entry are gone.
There is one yarn workspace with a single TypeScript (5.9), ESLint 10 with Solid support, and a
typings build for plugin authors.

**Deviation (contracts / package layout):** packages no longer have `main`/`dist`. Their
`package.json` points `types` at `typings/index.d.ts` and publishes only `typings/`. The app is
built from sources by Vite, and third-party plugins get the `tabby-*` modules from the host
import map at runtime (CONTRACTS plugin loading is unchanged). `@angular/*` peers are gone.

## Done and verified

- **Deleted:**
  - `app/`, `web/`, `tabby-electron/`
  - `webpack*.mjs` and every per-package `webpack.config.mjs` / `tsconfig.typings.json` /
    `yarn.lock`
  - `electron-builder.yml` and its `app-builder-lib` patch
  - `.pug-lintrc.js`, `.eslintrc.yml`, `typedoc.mjs`, `.vscode/launch.json`
  - `scripts/build-{linux,macos,windows,modules,native}.mjs`, `install-deps.mjs`,
    `prepackage-plugins.mjs`, `sentry-upload.mjs`
  - the tabby-terminal `patches/` (the zmodem.js patch moved to the root `patches/`; the
    ansi-color patch was unused)
  - `plugins/tabby-tauri/tsconfig.{russh,test}.json`, `plugins/tabby-tauri/e2e/webpack.config.cjs` (replaced by
    `e2e/vite.config.mjs`)

  No `@angular`, `webpack`, `.pug` or `electron` imports remain, apart from the dead
  `load('electron')` path listed at the end. Only comments that describe what something replaced
  are left.
- **One install (yarn 1 workspaces).** The root `package.json` (`tabby-monorepo`, private) lists
  `frontend` and the 15 `tabby-*` packages. Why yarn 1:
  - The repository already had yarn 1 lockfiles everywhere, and WORKER_RULES prescribes
    `npx yarn@1.22.22`.
  - Merging the per-package locks into one root `yarn.lock` kept every resolved version (no
    surprise upgrades).
  - npm workspaces would have meant regenerating every resolution.

  `postinstall` is `patch-package` only. The published package names are unchanged. Runtime
  libraries moved from devDependencies to `dependencies` of the package that imports them.
- **Root scripts:**

  | Script | What it does |
  | --- | --- |
  | `dev` | `tauri dev` with `scripts/tauri.dev.conf.json`, which starts `dev:frontend` on :1420 |
  | `build` | frontend + typings + `tauri build --no-bundle` |
  | `bundle` | frontend + `tauri build` |
  | `build:web` | Vite `--mode web` → `frontend/dist-web` |
  | `build:demo` | Vite `--mode demo` → `frontend/dist-demo` |
  | `build:typings` | the typings build (see below) |
  | `typecheck` | `tsc -p tsconfig.json && tsc -p tsconfig.node.json` |
  | `lint` | `eslint .` |
  | `test` | vitest + node unit tests + the tabby-ssh terminal tests + `cargo test --workspace` |
  | `i18n:extract` | extracts strings into `locale/app.pot` |
  | `docs` | TypeDoc per package |
  | `check:commands` | from app-shell |

  `@tauri-apps/cli` ^2.13 is a root devDependency.
- **TypeScript layout:**
  - `tsconfig.base.json` holds the shared options. Its `paths` map `tabby-*` to `<pkg>/src`.
  - Root `tsconfig.json` covers browser code (no `@types/node`). `tsconfig.node.json` covers the
    Vite config, node tests and e2e pages.
  - Each package has a composite `tsconfig.json` that emits declarations to `typings/`.
    `tsconfig.typings.json` runs `tsc -b` over them.
  - `plugins/tabby-tauri/tsconfig.shims.json` is a separate project for the russh/net shims that
    tabby-ssh compiles, which avoids a project cycle.
  - TS 4.9 is gone.
- **Typings build** (`scripts/build-typings.mjs`): it runs `tsc -b`, then rewrites the emitted
  imports so a consumer resolves only published typings:
  - `../../tabby-x/src/...` becomes `tabby-x/typings/...`
  - `.ts`/`.tsx` imports become `.js`

  It then compiles `scripts/typings-check/plugin.tsx`, a sample plugin using `definePlugin`,
  providers, a Solid component and `SSHProfile`, with no `paths`. It is wired into `build`,
  `publish-plugins.mjs` and CI.
- **ESLint 10 flat config** (`eslint.config.mjs`):
  - typescript-eslint 8, type-aware with an explicit `project` list
  - `@stylistic` with the old formatting rules
  - `eslint-plugin-solid` 0.20 `v2` preset, which supports Solid 2, on `frontend/src` and
    `plugins/tabby-*/src`

  Result: 0 errors and 54 warnings, all warn-level in the Solid v2 preset (46 `solid/reactivity`,
  7 `prefer-structured-class`, 1 `components-return-once`). They are left as a review backlog for
  w3-polish, because "fixing" reactivity warnings blindly changes behaviour. Every rule that is
  turned off has a comment giving the reason (mostly `no-unsafe-*` on legacy `any` code). Local
  disables carry reasons. `supportedAlgorithms.ts` is exempt from quote rules because a Rust test
  parses it as JSON.
- **Node globals:** no `setImmediate`, `nodeRequire`, `process.*`, `__dirname` or `Buffer` remain
  in `frontend/src` or `plugins/tabby-*/src`. Other changes:
  - `shellIcons.ts` uses `import.meta.glob` instead of webpack `require`
  - filesize 11 is used through its named export
  - FORCE_ENABLE / builtin lists name tabby-tauri, not tabby-electron
- **Bug fixed on the way:** tabby-terminal `recentInputs` appended a `Uint8Array` to a string, so
  the "exit/quit" checks never matched. It now decodes with `bytesToString`.
- **tabby-web-demo is kept.** It builds with `npm run build:demo` and opens its tab through its
  profile (it had no profile before, so `configure()` threw). New e2e:
  `tabby-web-demo/test/e2e/run.sh`. The v86 VM boots to `/root%`.
- **Scripts:**
  - `vars.mjs` is trimmed (no Electron or keygen code)
  - `build-docs.mjs` runs TypeDoc 0.28 per package
  - `i18n-extract.mjs` extracts from TS/TSX only; `locale/app.pot` was regenerated (883 msgids)
  - `HACKING.md` was rewritten for Tauri, Solid and Vite
- **CI** (`.github/workflows/build.yml`): the macOS-Build, Linux-Build and Windows-Build jobs were
  removed. They were Electron packaging, and Windows also built and signed `tabby-uac` UAC.exe.
  The Lint job now installs once and runs typecheck, lint, tests, typings and both builds.
  `docs.yml` uses yarn and `npm run docs`. Tauri bundling in CI is left to the packaging
  workstream.
- **Merged `origin/migration/tauri-solid` (app-shell):**
  - Conflicts were only in package.json files and imports.
  - The unused Tauri JS plugin dependencies were dropped, as app-shell did.
  - `check-commands.mjs` no longer excludes the deleted tabby-electron.

### Verification (on this branch, after the merge)

- **Checks:** `npm run typecheck` is clean. `npm run lint` reports 0 errors. `npm test` exits 0:
  vitest 212/212, node unit 219/219, ssh-term 31/31, and all cargo workspace tests.
  - One vitest run under heavy load had a single timing failure that didn't reproduce in 3
    reruns.
- **Builds:**
  - `build:frontend`, `build:web`, `build:demo` and `build:typings` (plus the sample plugin)
    pass, and `npm run docs` works.
  - The e2e runs pass: `tabby-web/test/e2e/run.sh`, `tabby-web-demo/test/e2e/run.sh`,
    `plugins/tabby-tauri/e2e/run.sh` and `plugins/tabby-tauri/e2e/app-shell.sh`.
- **Real app** (`target/debug/tabby`, custom-protocol, `xvfb-run -a dbus-run-session`, temp XDG
  dirs): `TABBY_BOOT_PROBE`, `TABBY_TERMINAL_PROBE`, `TABBY_SIDEBAR_PROBE` (step 1, then step 2
  after a restart) and `frontend/scripts/connectionsProbe.sh` (ssh, sftp, telnet, serial) all
  report `ok: true`.
- `npm run build` (release `tauri build --no-bundle`) produces `target/release/tabby`, and
  `npx tauri build --debug --bundles deb` produces `Tabby_1.0.0-alpha.1_amd64.deb`.
- A fresh clone of the pushed branch passes a single `install --frozen-lockfile`, then
  typecheck, lint, vitest, the unit tests and the frontend, typings and web builds, and leaves
  the git tree clean.

## Shared files touched

- **Configs:** root `package.json` and `yarn.lock`; `tsconfig*.json`; `eslint.config.mjs`;
  `frontend/vite.config.ts` (demo mode and the `tabby-web-demo` alias); `.gitignore`;
  `.editorconfig`.
- **Frontend:** `frontend/src/entry.tsx` (demo flavour).
- **Packages:** every `plugins/tabby-*/package.json`, plus mechanical lint fixes across packages: merged
  duplicate imports, quotes, `cause` on rethrown errors, curly braces.
- **e2e:** `tabby-web/test/e2e/run.sh` sets `NO_AT_BRIDGE=1`, because AT-SPI on a live session
  bus crashes python-gi WebKit at startup.
- **`src-tauri/`:** zero edits.

## How to test

```sh
npx yarn@1.22.22 install --frozen-lockfile
npm run typecheck && npm run lint && npm test && npm run build
npm run build:web && tabby-web/test/e2e/run.sh
npm run build:demo && tabby-web-demo/test/e2e/run.sh
npx tauri build --debug --bundles deb
```

The real-app probes are run as described in the core-api, ui-terminal, ui-sidebar and
ui-connections notes.

## Left as is / what's left

- **`crates/tabby-plugins` `HOST_PROVIDED`** still lists `@angular/*` and similar on purpose,
  so legacy plugins don't download Angular.
- **Packaging assets:**
  - `build/` and `snap/` are kept for the packaging workstream. `snap/` references deleted build
    scripts.
  - `.mergify.yml` still names the removed build checks.
- **Electron leftovers kept on purpose:**
  - `plugins/tabby-better-sidebar/src/osClipboard.ts` keeps its dead `load('electron')` path (feature
    dropped, covered by a test).
  - Context-menu ids `electron:*` in tabby-tauri are unchanged (stable ids).
  - The `electronFlags` config key is still used by src-tauri on Windows.
  - Historical comments mention Electron/webpack/Pug ("was X.pug"), and so does
    `plugins/tabby-better-sidebar/UPSTREAM.md`.
- **Demo e2e caveat:** xterm's WebGL renderer segfaults python-gi WebKit under xvfb, so the demo
  e2e seeds `terminal.frontend: xterm` (the DOM renderer). The real browser demo uses WebGL.
- **Lint backlog:** the 54 Solid-lint warnings are left for w3-polish.
