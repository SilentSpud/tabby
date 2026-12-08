# Some background

Tabby is a [Tauri 2](https://tauri.app) app. The native side (windows, PTYs, SSH, serial,
config, keychain, plugin store) is Rust (`src-tauri/`, `crates/`); the UI is TypeScript with
[SolidJS 2](https://www.solidjs.com), built with [Vite](https://vite.dev).

# Getting started

Requirements:

- [Node.js](https://nodejs.org/en/download/) 22 or newer
- Rust (stable) and the [Tauri system dependencies](https://tauri.app/start/prerequisites/) of your
  OS (on Debian/Ubuntu: `libwebkit2gtk-4.1-dev build-essential libssl-dev libayatana-appindicator3-dev librsvg2-dev`)

Install the JavaScript dependencies once, at the repository root (a Yarn 1 workspace covering
`frontend/` and every `tabby-*` package):

```
npx yarn@1.22.22 install
```

_⚠️Note: If you forked this repository, you may need to pull down the tags from this repository. `git pull --tags upstream master`_

| Command | What it does |
|---|---|
| `npm run dev` | Vite dev server on port 1420 plus the app (`tauri dev`) |
| `npm run build` | Frontend build, plugin typings, release binary (`tauri build --no-bundle`) |
| `npm run bundle` | Frontend build plus installers/packages (`tauri build`) |
| `npm run build:web` | The Tabby Web flavour into `frontend/dist-web` |
| `npm run build:demo` | The tabby.sh website demo into `frontend/dist-demo` |
| `npm run typecheck` | `tsc` over the frontend, all packages and the Node tests |
| `npm run lint` | ESLint (TypeScript + Solid rules) |
| `npm test` | Vitest, the `node --test` unit tests and `cargo test --workspace` |
| `npm run i18n:extract` | Regenerates `locale/app.pot` |
| `npm run build:typings` | Declaration files for plugin authors in `tabby-*/typings` |

`npm run tauri -- <args>` runs the Tauri CLI directly, e.g. `npm run tauri -- build --debug --bundles deb`.

# Project layout
```
tabby
├─ src-tauri                         # The Tauri app crate (windows, commands, plugins)
├─ crates                            # Rust crates: streams, pty, ssh, net, serial, system, plugins
├─ frontend                          # The Vite app: entry, boot, plugin loader, global styles
├─ scripts                           # Maintenance scripts (typings, docs, i18n)
├─ locale                            # Translations (.po)
├─ tabby-core                        # Base UI, tab management, DI container, UI primitives
├─ tabby-tauri                       # Tauri platform services and Backend implementation
├─ tabby-web                         # Browser platform (Tabby Web)
├─ tabby-terminal                    # Terminal tabs
├─ tabby-local                       # Local shells and profiles
├─ tabby-ssh, tabby-telnet, tabby-serial
├─ tabby-settings                    # The settings tab
├─ tabby-plugin-manager              # Installs other plugins
├─ tabby-better-sidebar              # The profile/SFTP sidebar
└─ tabby-community-color-schemes, tabby-linkifier, tabby-auto-sudo-password, tabby-web-demo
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
or `main` from the plugin's `package.json`. Only packages named `tabby-*` with a `tabby-plugin`
keyword are loaded.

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
`npm run build:typings`.

See `tabby-core/src/api/index.ts`, `tabby-settings/src/api.ts`, `tabby-local/src/api.ts` and `tabby-terminal/src/api/` for the available extension points.

Publish your plugin on NPM with a `tabby-plugin` keyword to make it appear in the Plugin Manager.
