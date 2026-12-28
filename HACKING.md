# Some background

Tabby is a [Tauri 2](https://tauri.app) app. The native side (windows, PTYs, SSH, serial,
config, keychain, plugin store) is Rust (`src-tauri/`, `crates/`); the UI is TypeScript with
[SolidJS 2](https://www.solidjs.com), built with [Vite](https://vite.dev).

# Getting started

Requirements:

- [Bun](https://bun.sh) 1.3 or newer (package manager and script runner)
- [Node.js](https://nodejs.org/en/download/) 22 or newer (runs the `node --test` unit tests and build scripts)
- Rust (stable, via [rustup](https://rustup.rs)) and the [Tauri system dependencies](https://tauri.app/start/prerequisites/) of your OS:
  - **Debian/Ubuntu:** `sudo apt install build-essential file libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libdbus-1-dev libfontconfig1-dev libsecret-1-dev libssl-dev xdg-utils`
    (plus `xvfb dbus` to run the headless checks below)
  - **Fedora:** `sudo dnf install webkit2gtk4.1-devel libappindicator-gtk3-devel librsvg2-devel dbus-devel fontconfig-devel libsecret-devel openssl-devel`
  - **macOS:** Xcode Command Line Tools (`xcode-select --install`)
  - **Windows:** Visual Studio 2022 (or Build Tools) with "Desktop development with C++" and the
    Windows SDK; WebView2 Runtime (preinstalled on Windows 11). Elevated tabs need nothing extra:
    the app runs itself as administrator (`tabby --uac-host`, see `crates/tabby-pty/src/elevated.rs`).

Install the JavaScript dependencies once, at the repository root (a Bun workspace covering
`frontend/` and every `tabby-*` package):

```
bun install
```

_⚠️Note: If you forked this repository, you may need to pull down the tags from this repository. `git pull --tags upstream master`_

| Command | What it does |
|---|---|
| `bun run dev` | Vite dev server on port 1420 plus the app (`tauri dev`) |
| `bun run dev:demo` | The desktop UI in a browser at http://localhost:1421 with fake data (see below) |
| `bun run build` | Frontend build, plugin typings, release binary (`tauri build --no-bundle`) |
| `bun run bundle` | Frontend build plus installers/packages (`tauri build`) |
| `bun run typecheck` | `tsc` over the frontend, all packages and the Node tests |
| `bun run lint` | ESLint (TypeScript + Solid rules) |
| `bun run test` | Vitest, the `node --test` unit tests, `cargo test --workspace` and the tests of `crates/tabby-ssh-web` |
| `bun run i18n:extract` | Regenerates the source catalogue `locale/en-US.json` from the sources |
| `bun run i18n:update` | Drops keys that left `en-US.json` from every `locale/*.json` and prints each language's coverage |
| `bun run build:typings` | Declaration files for plugin authors in `plugins/tabby-*/typings` |
| `bun run docs`, then `bun run docs:rust` | The [API docs site](https://silentspud.github.io/tabby/) in `docs/api`: typedoc of the plugin API (after `build:typings`), then rustdoc of the crates. Exported items need a doc comment, except fields and enum members; `-- --check` lists those without one |

`bun run tauri <args>` runs the Tauri CLI directly, e.g. `bun run tauri build --debug --bundles deb`.

## Demo mode

`bun run dev:demo` serves the desktop app to a plain browser, with hot reload, for previewing UI changes without
building the native side. It runs the real `tabby-tauri` platform; only the Tauri runtime underneath is replaced
(`frontend/src/demo/`). Every command is answered in the page: local shells and SSH servers are a pretend shell over
in-memory filesystems that SFTP shares, and the first run opens SSH tabs (one split, one through a jump host) with
port forwards, a Telnet switch, a serial device, the SFTP panel and file transfers in flight. Nothing reaches the
network, except the plugin manager's search (`http_request` goes through `fetch`).

- `?os=windows|macos|linux` picks the host OS (default: the browser's), `?reset` forgets the demo's config and tabs.
  The DEMO badge in the corner does both, and `drop` disconnects every SSH session.
- Config and tabs persist in `localStorage`; files changed in the demo are gone after a reload.
- `bun run build:demo` builds the same as a static site into `frontend/dist-demo/`. Production builds leave the demo
  out (`import.meta.env.MODE === 'demo'`).

# Packaging

`bun run bundle` (`tauri build`) writes the bundles of the current OS to `target/release/bundle/`:
`.deb`, `.rpm` and AppImage on Linux, `.app` and `.dmg` on macOS, the NSIS installer on Windows.
`bun run tauri build --bundles deb` builds just one kind. Bundle settings are in
`src-tauri/tauri.conf.json` and its per-OS overlays `tauri.{linux,macos,windows}.conf.json`; the
icons, Linux desktop file, macOS entitlements/Info.plist and NSIS installer hooks are in `build/`.

- **Version:** one source of truth, `[workspace.package] version` in `Cargo.toml`
  (`node scripts/version.mjs [--check|--set X|--from-git]`). CI sets it from `git describe --tags`.
- **Check a Linux bundle:** `scripts/probe-bundle.sh target/release/bundle/deb/*.deb` (or the
  AppImage) runs it headless with an empty home directory and checks the boot probe.
- **Flatpak:** `build/flatpak/` has the manifest, which packages `target/release/tabby`; its
  README covers building, the app id and the sandbox permissions.
- **Signing and updates** are switched on in CI by secrets; see
  `docs/migration/notes/w3-packaging.md` for the list. Locally, `scripts/tauri-ci-config.mjs`
  reads the same variables.

# Project layout
```
tabby
├─ src-tauri                         # The Tauri app crate (windows, commands, plugins)
├─ crates                            # Rust crates: streams, pty, ssh, net, serial, system, plugins
│  └─ tabby-ssh-web                   # The SSH client compiled to WebAssembly for tabby-web (own workspace)
├─ frontend                          # The Vite app: entry, boot, plugin loader, global styles
├─ scripts                           # Maintenance scripts (typings, docs, i18n)
├─ locale                            # UI translations (JSON); see docs/TRANSLATING.md
├─ tabby-core                        # Base UI, tab management, DI container, UI primitives
├─ tabby-tauri                       # Tauri platform services and Backend implementation
├─ tabby-terminal                    # Terminal tabs
├─ tabby-local                       # Local shells and profiles
├─ tabby-ssh, tabby-telnet, tabby-serial
├─ tabby-settings                    # The settings tab
├─ tabby-plugin-manager              # Installs other plugins
├─ tabby-sidebar                     # The profile sidebar
└─ tabby-community-color-schemes, tabby-linkifier, tabby-auto-sudo-password
```

# Plugin layout
```
tabby-pluginname
├─ src                                  # TypeScript code
|  ├─ components                        # Solid components (.tsx) and tab classes
|  ├─ services                          # Services (@Injectable classes)
|  ├─ api.ts                            # Publicly exported API
|  └─ index.ts                          # definePlugin() default export
├─ package.json
└─ tsconfig.json
```

# Plugins

Built-in plugins are bundled into the frontend (`frontend/src/builtins.ts`). Third-party plugins are
installed into the user's plugins directory (`Settings` > `Plugins`) and loaded at runtime as **ES
modules** from `tabby-plugin://<package>/<entry>`. The entry is `tabby.entry`, `exports`, `module`
or `main` from the plugin's `package.json`. Only packages named `tabby-*` with a `tabby2-plugin`
keyword are loaded (upstream's `tabby-plugin` keyword is still accepted for packages already installed).

A plugin ships pre-bundled: `solid-js`, `@solidjs/web`, `rxjs`, `tabby-core`, `tabby-terminal`,
`tabby-settings`, `tabby-ssh` and `tabby-local` are provided by the app through an import map and
must stay external (plugins must not bundle their own copy of Solid). Plugins cannot use Node.js
APIs; native functionality is available through the `Backend` service from `tabby-core`.

A plugin's default export is a `definePlugin()` definition. Plugins provide functionality by
registering singular or multi providers:

```typescript
import { definePlugin, Injectable, ToolbarButtonProvider, ToolbarButton } from 'tabby-core'

@Injectable()
export class MyButtonProvider extends ToolbarButtonProvider {
    provide (): ToolbarButton[] {
        return [{
            icon: 'star',
            title: 'Foobar',
            weight: 10,
            click: () => {
                alert('Woohoo!')
            },
        }]
    }
}

export default definePlugin({
    id: 'tabby-my-plugin',
    providers: [
        { provide: ToolbarButtonProvider, useClass: MyButtonProvider, multi: true },
    ],
})
```

UI is written as Solid 2 components; see `docs/migration/SOLID_PORTING.md` for the conventions
(views for tabs, modals, dropdowns, i18n). The published `tabby-*` packages contain type
declarations only: add them as dev dependencies to compile against the app's API.
`scripts/typings-check/plugin.tsx` is a minimal example that is compiled against them on every
`bun run build:typings`.

See `plugins/tabby-core/src/index.ts` (the full list of names exported by `tabby-core`), `plugins/tabby-core/src/api/index.ts`, `plugins/tabby-settings/src/api.ts`, `plugins/tabby-local/src/api.ts` and `plugins/tabby-terminal/src/api/` for the available extension points. Names marked `@deprecated` there are kept for older plugins.

A tab (`BaseTabComponent`) runs `onInit()` before its first render and `onDestroy()` when it is
closed; overrides call `super.onInit()` / `super.onDestroy()`. The Angular names `ngOnInit()` and
`ngOnDestroy()` still work, but are deprecated.

Declare the Solid version you built against as a peer dependency, e.g.
`"peerDependencies": { "solid-js": "^2.0.0", "@solidjs/web": "^2.0.0" }`: Tabby refuses to load a
plugin whose range for `solid-js` or `@solidjs/web` excludes the version it ships. Plugins without a
`definePlugin()` default export (the Angular-era format) are skipped. `solid-js/store` does not exist
in Solid 2 and is not provided.

Third-party modules are loaded through an import map (es-module-shims in shim mode) that is only set
up when third-party plugins are installed. `terminus-*` imports are mapped to the `tabby-*` packages.
If a third-party plugin breaks startup, Tabby restarts with built-in plugins only (safe mode).

Publish your plugin on NPM with a `tabby2-plugin` keyword to make it appear in the Plugin Manager.
This fork's plugin API is not upstream Tabby's, so the Plugin Manager does not search upstream's
`tabby-plugin` keyword; a plugin built for both can list both keywords.
