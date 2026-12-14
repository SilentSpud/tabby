<div align="center">

# 📁 The sidebar

**Tabby's built-in connection sidebar** (`tabby-better-sidebar`) — pinned
favourites, live connection status, drag & drop, workspaces and SSH tunnels.

**English** · [Français](README.fr.md)

[![License: MIT](https://img.shields.io/github/license/TooMuhtsh/tabby-better-sidebar?color=0d9488)](LICENSE)

</div>

---

Originally the third-party Better Sidebar plugin, now the only sidebar Tabby
ships. It has pinned favourites, live connection status, drag & drop across
folders, named workspaces, SSH tunnel
management, snippets, notes and a transfer manager. Browsing files is left to
the SFTP panel of the SSH tab.

**Every block is independent, and each one can be switched off** in
**Settings → Sidebar** — if you never use SSH tunnels or workspaces, turn those
two off and the sidebar gets that much lighter. Nothing is deleted when you do:
your favourites, workspaces and snippets stay exactly where they are, they just
stop being displayed.

## ✨ The profile tree

- **Pinned favourites**, for both profiles and folders
- **Live connection status** per profile, with an optional latency indicator —
  a timed SFTP round trip on the session's own channel, not an ICMP ping, so it
  measures the delay you actually feel when typing
- **Active sessions** section under the tree, one row per pane rather than per tab,
  with uptime and a click to focus
- **Recent profiles** — the five most recently launched, all types together
  (off by default)
- **Drag & drop** reordering — profiles and folders, including moving a profile
  between folders and re-parenting a folder
- **Move or copy folders without dragging**: right-click a folder, then
  *Manage*, **Move folder...** or **Copy folder...**, pick a destination and
  confirm. Subfolders and profiles are included, and a copy keeps the local
  connection settings, notes, tags and snippet attachments
- **Workspaces**: hide profiles and folders per workspace (personal / work /
  project), each with its own favourites, its own sibling order, its own icon
  and an optional contextual colour; a tabs-or-dropdown selector, and one-click
  JSON export/import
- **"Active" tab**: narrows the list to the profiles with an open tab
  (disconnected ones included), within the selected workspace — on "All" or
  with the workspaces off, every open session
- **Multiple selection**, for acting on several profiles at once
- **SSH tunnels**: a panel of what Tabby is currently forwarding, badges on the
  profiles that declare tunnels, and a modal to add, edit or remove them —
  including a memory of tunnels a dropped session failed to bring back
- **Quick filter bar**, searching name, description, host and username,
  including inside what a workspace currently hides. Exact text by default,
  name matches listed first; approximate search is a setting
- **Collapse all / expand all** in one click, from the button next to the
  filter field or the right click on the tree's empty space: every folder at
  every depth, plus the active sessions, recent profiles and tunnels blocks
- **Right-click menus**, grouped into `Manage` and `More` submenus so they stay
  short: create and delete folders and profiles, clone a profile, rename, pick
  an icon, attach snippets and notes, share a folder, hide it in the current
  workspace

## 🎨 Icons

The icon picker searches three sources at once, entirely offline — no network
call is ever made:

- **Font Awesome**, the set Tabby itself uses
- **[Iconify](https://iconify.design)** Material Design Icons and Tabler, for
  generic glyphs
- **[dashboard-icons](https://github.com/homarr-labs/dashboard-icons)** —
  around 2 400 logos of self-hosted services (Proxmox, Pi-hole, Nextcloud and
  the like), far more telling than a generic glyph for naming a real estate of
  machines. Icons that ship several palettes offer them as small dots on their
  tile, so a dark logo can be swapped for its light variant on a dark theme.

Recently used icons stay at hand, any icon can be pinned as a favourite with a
right click, and custom SVGs can be imported (sanitised with
[DOMPurify](https://github.com/cure53/DOMPurify)).

The two large icon collections are loaded **on the first search only**, in a
separate bundle, so they cost nothing at startup.

## 📊 Transfers

- **Transfer manager** at the bottom of the sidebar — progress, speed, ETA and
  elapsed time for every transfer of the SSH tabs' SFTP panel, cancel
  confirmation, hidden when empty

## 📝 Snippets, notes and sharing

- **Snippets** — a command written once, attached to a profile, a folder, or
  everything, and reusable wherever it is attached. Supports `{{name}}`
  placeholders (required) and `{{name=default}}` (pre-filled), inherits down
  the folder tree, and can be set to write into the terminal, write and press
  Enter, or launch the session first
- **Notes** — a free-form memo per profile or folder, with a badge in the tree
- **Share a folder** through the clipboard, as JSON, at two levels: *with*
  connection details for your own machines, or *without credentials* for
  someone else. Passwords, login scripts, proxy commands and vault key
  references never travel, at either level; what was removed is stated in the
  notice, and the JSON is re-checked field by field when pasted back. Tags
  travel with their profiles at both levels, and notes only *with* connection
  details, each while its feature is switched on

## 🌍 Languages

The interface follows Tabby's language — English, plus French, Spanish,
German and Simplified Chinese, covering the whole plugin: profile tree, context
menus, active sessions and tunnels, dialogs, transfers and the
settings tab. Any other locale falls back to English.

## Elsewhere

- <kbd>Ctrl</kbd>+<kbd>Enter</kbd> inserts a line break in the terminal instead
  of submitting
- In the search field, the arrows move through the results and
  <kbd>Enter</kbd> opens the highlighted one in a new tab;
  <kbd>Shift</kbd>+<kbd>Enter</kbd> opens it in a split of the active tab
- <kbd>Alt</kbd>+<kbd>B</kbd> hides the sidebar and brings it back, without
  closing anything — the filter and the selection are still there. The binding can be changed in **Settings → Hotkeys**
- A **Sidebar** tab in Tabby's settings

## 📦 Installation

**Requires Tabby 1.0.231 or newer.** Developed and tested against **Tabby
1.0.238**, the current stable release.

In Tabby, open **Settings → Plugins**, search for `better-sidebar` and install
it, then restart Tabby completely.

<details>
<summary>With npm directly</summary>

```bash
# In Tabby's plugin directory: %APPDATA%\tabby\plugins on Windows,
# ~/.config/tabby/plugins on macOS/Linux
npm install tabby-better-sidebar
```

Then restart Tabby completely.

</details>

## ⚙️ Configuration

Everything lives in **Settings → Sidebar**, split into *General*,
*Features* and *Snippets*. On disk, the settings sit under `sidebarPlus` in
Tabby's own `config.yaml`.

<details>
<summary>Every setting, with its default</summary>

**Blocks** — each one switches on independently:

| Setting | Default | Effect |
|---|---|---|
| `enabled` | `true` | Shows the sidebar. Off, it disappears without uninstalling anything; this settings page stays reachable |
| `showActiveSessions` | `true` | Open SSH connections, at the top of the sidebar |
| `showRecentProfiles` | `false` | The five most recently launched profiles |
| `showTunnels` | `true` | Port forwarding panel and badges on the profiles |
| `showWorkspaces` | `true` | Workspace bar above the list |
| `showFilter` | `true` | Search field and its shortcut |
| `searchSplitSide` | `r` | Side of the split opened by Shift+Enter from the search: `r`, `b`, `l` or `t` |
| `searchClearOnLaunch` | `false` | Clear the search after a result is opened from the keyboard |
| `searchFuzzy` | `false` | Approximate search, which also finds the letters in order even far apart. Off, the exact text whatever the case |
| `showActiveToggle` | `true` | "Active" tab: only the profiles with an open tab |
| `wrapNames` | `false` | Long names on up to two lines instead of one cut-off line |
| `wrapNamesUnlimited` | `false` | With `wrapNames` on, no line limit. The whole name shows, however long |
| `compactRows` | `false` | Shorter profile and folder rows with a narrower indent. Icons and `wrapNames` keep working |
| `showTransfers` | `true` | Transfer manager at the bottom of the sidebar |
| `showSnippets` | `true` | The *Snippets* entry of the right click and its tab |
| `showNotes` | `true` | The *note* entry of the right click and its badge |
| `showTags` | `false` | Tags on profiles. The *tags* entry of the right click, colored pills after the name, and the search in tags. Off, the tags are kept |

Turning a block off also stops its background work — no tab scanning, no
latency probe, no transfer tracking for a panel nobody is looking at.

**Behaviour:**

| Setting | Default | Effect |
|---|---|---|
| `hideNativeTransfersMenu` | `true` | Hides Tabby's own transfers menu, which shows the same transfers |
| `hideImportedSsh` | `false` | Hides the folder Tabby imports from `~/.ssh/config` from the tree and the search. Its servers stay in the recent profiles, the active sessions and Pinned |
| `workspaceSelectorMode` | `tabs` | Workspace bar as tabs, or as a dropdown list |
| `pingIntervalSeconds` | `0` | Latency probe interval; `0` disables it |

Your favourites, workspaces, snippets, notes, custom icons and orderings are
stored under the same key. They are data, not settings, and nothing here
deletes them.

</details>

## ⚠️ Known limitations

- **Remote editing has no locking.** The plugin checks that the remote file has
  not changed before sending your edit back, and refuses to overwrite if it
  has — but two people editing the same file at the same time is still last
  one wins.
- **Dragging out to a target that does not understand a deferred file offer**
  (Windows Terminal, MobaXterm) does nothing at all, silently. The source
  cannot detect it.
- **A profile shared through the clipboard keeps its host and port.** That is
  deliberate — it is what makes the folder useful — but it means the JSON
  describes your network. Use *Copy without credentials* when that matters.
- **Local shell profiles are never shared**: their options are a command to
  execute, which is precisely what should not arrive through a clipboard.

## 🛠️ Development

```bash
git clone https://github.com/TooMuhtsh/tabby-better-sidebar
cd tabby-better-sidebar
npm install --ignore-scripts   # avoids postinstall steps that build native code needlessly here
npm run watch
```

Then, with Tabby closed, link the folder into Tabby's plugin directory. Do not
use the `TABBY_PLUGINS` environment variable — it is broken on Windows:

```powershell
New-Item -ItemType Junction -Path "$env:APPDATA\tabby\plugins\node_modules\tabby-better-sidebar" -Target "<path-to-this-folder>"
```

Restart Tabby completely after any rebuild — reloading the window is not enough,
since Tabby's plugin loader state is global to the process.

## Related

[**AI governance docs**](https://toomuhtsh.github.io/tabby-better-sidebar/.AIRules/README.html) —
this plugin is developed with an AI assistant under a written governance
charter, and the full working dossier is public: invariants and numbered
pitfalls, development journal, roadmap and a register of everything delivered,
browsable as a small static site.

## Credits

- [Tabby](https://github.com/SilentSpud/tabby) by Eugeny — the terminal this plugin
  extends; its native profile sidebar is the starting point of this one
  (MIT, see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md))
- [miller806](https://github.com/miller806/tabby-better-sidebar-miller), for the
  MIT fork several features were adapted from: lighter event handling, transfer
  progress and session badge, active sessions at the bottom, hiding the imported
  ~/.ssh/config folder, compact rows and server tags. Thank you!
- [dashboard-icons](https://github.com/homarr-labs/dashboard-icons) — the
  service logo collection (Apache-2.0)
- [Iconify](https://iconify.design) Material Design Icons and Tabler, and
  [DOMPurify](https://github.com/cure53/DOMPurify)

## License

MIT — see [LICENSE](LICENSE).
