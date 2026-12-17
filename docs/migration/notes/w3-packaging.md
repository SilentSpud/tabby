# w3-packaging notes

Branch `migration/ws-w3-packaging`. It merges `migration/tauri-solid`, which already includes
w3-cleanup. Scope: bundles for Windows, macOS and Linux; identity and data-path continuity;
UAC.exe; the updater and the Electron → Tauri bridge; CI; docs.

## Decisions and deviations (read first)

### Version

- **There is one source of truth:** `[workspace.package] version` in `Cargo.toml`.
  - `tauri.conf.json` has no `version`, so the bundle version, `CARGO_PKG_VERSION`,
    `tabby --version` and `app_info().version` all agree.
  - `scripts/version.mjs --check` fails if `tauri.conf.json` sets a version, or if the root
    `package.json` has a different one. The root `package.json` has no version today.
  - CI runs `--from-git`, which applies the old `vars.mjs` rule. A tag `v1.2.3` gives `1.2.3`. A
    commit after a tag gives `1.2.4-nightly.$REV`, where `REV` is the run number.
- **The committed `1.0.0-alpha.1` is only a placeholder.** The first Tauri release must be higher
  than the last Electron release (`v1.0.238`), or neither updater will offer it.

### Windows installer

- **NSIS only, `installMode: "both"`,** with `build/windows/multiuser.nsh` in place of NSIS's
  MultiUser.nsh, which requests the highest level and so gave every admin a UAC prompt even for a
  per-user install. The installer runs as the invoking user:
  - "for me" (the default, also for admins and `/S`) installs into
    `%LOCALAPPDATA%\Programs\SilentSpud.Tabby` (`FOLDERID_UserProgramFiles`) with no prompt;
  - "for all users" relaunches it elevated (`runas`, with `/AllUsers /TABBYELEVATED`) into
    `%ProgramFiles%\SilentSpud.Tabby`. The elevated copy skips the pages already seen; the first
    waits and exits with its code. `/S /AllUsers` and updates of a per-machine install, which the
    updater starts unelevated, elevate at startup;
  - the uninstaller finds its install by folder and elevates only for a per-machine one.
  - `build/windows/installer.nsi` is a copy of Tauri's template that includes it, apart from the
    Electron app's `Tabby` folder.
- **No MSI.** electron-builder shipped NSIS. WiX also rejects non-numeric prerelease versions
  such as `-nightly.N`.
- **The VC++ runtime is linked statically** (Tauri's default, `staticVCRuntime`). The old
  `vc_redist` step is gone.
- **`build/windows/installer-hooks.nsh`** replaces `build/installer.nsh`:
  - **Taking over an Electron install (PREINSTALL).**
    - It finds electron-builder's install in the same scope. The registry keys are
      `Software\71445fac-d6ef-5436-9da7-5a323762d7f5`, the UUIDv5 of `org.tabby` in
      electron-builder's namespace, computed with electron-builder's own `UUID.v5`.
    - It installs into that folder unless `/D=` was given.
    - It runs the old uninstaller with `/S /currentuser|/allusers --updated --keep-shortcuts _?=dir`.
      This keeps `%APPDATA%\tabby`, the Explorer integration, the shortcuts and the jump list.
    - It renames the "Tabby Terminal" start menu and desktop shortcuts to "Tabby", so Tauri
      updates them instead of adding a second set.
    - It deletes the old uninstaller and runs the Squirrel-era `Update.exe --uninstall`.
  - **Restart (POSTINSTALL).** With `/S --force-run` (how electron-updater runs installers), it
    starts Tabby again.
  - **Uninstall (POSTUNINSTALL).** The old `customUnInstall` logic, ported: it removes the Explorer
    integration only if it points at this install, and not during updates.
- **A per-machine Electron install** is only taken over when the Tauri installer also runs
  per-machine (`/AllUsers`, or that choice on the install-mode page). If not, the Electron
  install stays, and the new per-user install sits next to it.

### Identity and paths

- **The identifier is still `org.tabby`.**
  - The NSIS shortcuts carry the AppUserModelID `org.tabby`. Tauri's template sets the bundle
    id.
  - **src-tauri edit:** release builds call `SetCurrentProcessExplicitAppUserModelID("org.tabby")`
    before any window exists. This is the port of commit 63522d63. Dev builds keep the default, as
    in Electron. The code is in `platform::windows::set_app_user_model_id`, called from `lib.rs`
    `run()`.
  - The macOS bundle id is `org.tabby`, unchanged. The signing identity comes from the same
    `CSC_LINK` certificate.
- **Portable mode:**
  - rust-core detects a `data` folder next to the executable, as Electron did. No `.portable`
    marker ever existed.
  - **src-tauri edit:** in portable mode the webview's data directory is `data/webview`
    (`windows.rs`, `data_directory`). Without it, WebView2 would write to
    `%LOCALAPPDATA%\org.tabby`.
  - The portable zip (CI) holds `Tabby/tabby.exe`, `extras/UAC.exe` and `extras/clink`. As before,
    it has no `data` folder: the user creates it.
- **UAC.exe** is a Windows resource at `extras/UAC.exe` (`tauri.windows.conf.json`). It is
  installed as `$INSTDIR\extras\UAC.exe`, which is the first entry of `uac_helper_candidates`
  (`resource_dir/extras/UAC.exe`). No Rust change was needed. CI builds it from `tabby-uac/`
  before `tauri build`, and signs it for tags.

### Linux

- **Bundles:** deb, rpm and AppImage for x64 and arm64.
  - armv7 is dropped: there was a WebKitGTK cross sysroot, and there is no arm runner.
  - pacman and tar.gz are dropped: Tauri has no tar.gz target, and pacman wasn't requested.
- **Package name:** still `tabby`, so apt and dnf upgrade the Electron package in place. The
  package `Replaces`/`Obsoletes` `terminus-terminal`, as before.
- **Paths:**
  - The binary moves from `/opt/Tabby` to `/usr/bin/tabby`.
  - The old postinst wrote a `/usr/bin/tabby` wrapper that no package owns. dpkg overwrites it.
    The old postrm only calls `update-alternatives --remove`, which leaves the file alone.
- **Dependencies:**
  - Tauri adds `libwebkit2gtk-4.1-0` and `libgtk-3-0` itself.
  - The config adds `libsecret-1-0` and `libdbus-1-3` (keychain).
  - `Recommends` lists `gnome-keyring` and `libayatana-appindicator3-1` (tray).
  - `gnome-keyring` was a hard dependency before.
- **Desktop file:** `build/linux/tabby.desktop`. It keeps the old categories
  (`System;TerminalEmulator;Utility;`), sets `StartupWMClass=tabby`, and adds `MimeType` for
  `tabby://`.
- **Removed:** the `--no-sandbox` wrapper and `after-install.tpl`, which were Electron-only.
- **Snap:** `snap/` is deleted. It was devmode, CI never built it, and it called a script that
  no longer exists.

### Icons and CI

- **Icons come from `build/`:** `build/icons/*.png`, `build/mac/icon.icns` and
  `build/windows/icon.ico`. The copies in `src-tauri/icons` were removed. Only the tray icons
  stay there.
- **CI secrets keep the Electron names.** The macOS secrets are mapped to the variables the
  Tauri CLI reads (see "CI" below).

## Identity and data paths: evidence

All runs used the real `.deb` (unpacked with `dpkg-deb -x`) or the AppImage under `xvfb-run` +
`dbus-run-session`, with an empty `HOME` and no `XDG_*` variables.

| Check | Result |
|---|---|
| Config location | `~/.config/tabby/config.yaml` (Electron `userData`). Created with `logs/`, `plugins/` and `log.txt` |
| Existing Electron config | `~/.config/tabby/config.yaml` seeded with `appearance.tabsLocation: bottom`. The boot probe reports `configTabsLocation: "bottom"` |
| Portable | Binary next to an empty `data/`. `configPath` is `…/data/config.yaml`, and `data/webview/` holds the webview storage |
| Window state (`tauri-plugin-window-state`) | `~/.config/org.tabby/.window-state.json`: a stray folder, see below |
| Webview storage (WebKitGTK) | `~/.local/share/org.tabby/{localstorage,storage,…}`: a stray folder |
| Deep-link registration (release build) | `~/.local/share/applications/tabby-handler.desktop` (Tauri deep-link `register_all`) |

The `org.tabby` folders come from Tauri: `app_config_dir`, and the webview's default data
directory. They can't be avoided without changing code outside packaging:

- The window-state plugin calls `create_dir_all(app_config_dir)` even when the file name is
  absolute.
- Moving the webview data dir for every install would need a `data_directory` for all windows,
  not only in portable mode.

The folders are documented for users in `RELEASE_NOTES.md`. Electron's `localStorage` (recent
profiles, tab recovery, collapsed groups, sidebar layout) lived in Chromium's LevelDB inside
`~/.config/tabby` and is **not migrated**. Users start with these empty once.

## Updates

- **Base config** (`tauri.conf.json`):
  - The updater `pubkey` is `REPLACE_WITH_THE_TAURI_UPDATER_PUBLIC_KEY`.
  - The endpoint is `https://github.com/SilentSpud/tabby/releases/latest/download/latest.json`:
    the release job uploads `latest.json` to every release, and GitHub serves the newest
    published (not draft or pre-release) one at that URL.
  - `createUpdaterArtifacts` is `false`.
- **CI overlay** (`scripts/tauri-ci-config.mjs`, passed as `tauri build --config <file>`):
  - Secret `TAURI_SIGNING_PRIVATE_KEY` (and `_PASSWORD`) turns on updater artifacts.
  - Repository variable `TAURI_UPDATER_PUBKEY` sets the public key. A key committed to
    `tauri.conf.json` instead works too. One of them is required whenever the private key is set.
  - Repository variable `TAURI_UPDATER_ENDPOINT` overrides the manifest URL or URLs (comma
    separated). Not needed for GitHub releases of this repository.
  - **On a `v*` tag it fails the build** while the public key is the placeholder or the private
    key is missing, so no release ships an updater that can't verify. The build steps call it on
    a line of its own: a failing `$(...)` inside the build command's arguments wouldn't stop
    the step.
- **Manifest:** `scripts/updater-manifest.mjs` builds `latest.json` in the release job, which
  fails without signed bundles.
  - It writes only installer-specific keys: `windows-*-nsis`, `darwin-*-app` and
    `linux-*-appimage`.
  - It leaves out generic `{os}-{arch}` keys on purpose. Without them, a .deb or .rpm install
    finds no entry instead of replacing itself with an AppImage. Those users update through
    packagecloud.
- **Key generation:** `bun run tauri signer generate -w tabby-updater.key`. Store the private key
  and password as secrets and the `.pub` content as `TAURI_UPDATER_PUBKEY`.

### AppImage update information (Eugeny/tabby#12030)

- Release builds embed `gh-releases-zsync|<owner>|<repo>|latest|tabby-*-linux-<arch>.AppImage.zsync`
  for AppImageUpdate and AppImage managers (AppManager, Gear Lever).
  - Tauri's bundler runs linuxdeploy with the job's environment, and linuxdeploy-plugin-appimage
    passes `LDAI_UPDATE_INFORMATION` to appimagetool as `-u`. No separate appimagetool run.
  - The plugin treats an empty variable as set, so the build step exports it only on `v*` tags.
    Branch builds carry no update information and don't offer to "update" to the last release.
  - A tag build checks the result with `<AppImage> --appimage-updateinformation`.
- `zsyncmake` writes `tabby-<v>-linux-<arch>.AppImage.zsync` after `collect-artifacts.mjs`
  renames the AppImage, since the .zsync names the file and its URL relative to itself.
  appimagetool's own .zsync, under Tauri's file name, is not collected. The .zsync is made on
  every build, so the step is exercised before a release, and published with the release.
- **Both updaters stay on for the AppImage.** They install the same file from the same release:
  the in-app Tauri updater (`latest.json`, signature-checked) for users without an AppImage
  manager, and zsync for managers, which download only the changed blocks. Whichever runs first
  brings the version up to date, and the other then finds nothing newer. Turning off the Tauri
  updater for AppImages would leave users without a manager with no updates.
- **Not done:** the `X-AppImage-*` desktop entry keys the issue also suggests. The AppImage
  takes its desktop file from the .deb's template, and managers read the embedded update
  information instead.

## Electron → Tauri bridge

electron-updater can't install a Tauri bundle in general, but it can install these, because they
are what each platform's Electron updater already runs:

- **Windows:** `NsisUpdater` downloads the setup .exe that `latest.yml` names and checks its
  Authenticode publisher against the old one (same DigiCert certificate). It then runs
  `setup.exe --updated /S --force-run`. The Tauri installer handles that:
  - `/S` installs silently.
  - The PREINSTALL hook takes over the folder, shortcuts and pin, and removes the old install.
  - The POSTINSTALL hook restarts Tabby for `--force-run`.
- **macOS:** Squirrel.Mac installs a .zip of an `.app` if its signature meets the old app's
  designated requirement (same team, bundle id `org.tabby`). CI builds that zip with
  `ditto -c -k --keepParent`, named `tabby-<v>-macos-<arch>.zip`.
- **Linux:** deb and rpm update through packagecloud: the package name is the same and the version
  is higher. AppImage users can use an electron-updater `latest-linux.yml` that points at the
  Tauri AppImage.

What the handover release needs:

1. Build the first Tauri release with a version higher than every Electron release, signed with
   the same certificates.
2. Publish electron-updater update-info files for it on the feed the Electron app reads. That
   feed is **keygen** (account and products in the old `scripts/vars.mjs`, channel `stable`),
   plus GitHub as a secondary channel `latest-<arch>`.
   - `scripts/electron-bridge-feed.mjs --file <bundle> --out <name>.yml` writes them, with the
     sha512 and size electron-updater checks.
   - Uploading to keygen isn't automated. Use keygen's release API or dashboard with
     `KEYGEN_TOKEN`. The upload was electron-builder's job, and electron-builder is gone.
3. Optionally, ship one last Electron release first, cut from `master`. It would show users a
   notice about the move. Its feed would then point at the Tauri bundle from step 2. No code in
   the Electron app is required for the handover itself.

Checked here (see "Verified"): the installer takeover under Wine, and the feed format, which
parses back into electron-updater's fields with js-yaml. **Not checked:** a real electron-updater
run on Windows or macOS.

## CI (`.github/workflows/build.yml`)

**Jobs:**

- **Lint:** install, `version --check`, `typecheck`, `lint`, `test:frontend`, `test:unit`,
  `test:ssh-term`, packaging script tests, `build:typings`, `build:frontend` and `build:web`.
- **Rust:** clippy with `-D warnings`, `cargo test --workspace`, `check-platform-modules.sh` and
  `check:commands`.
- **Linux (x64, arm64):**
  - Builds `deb,rpm,appimage` and gives the artifacts the old names (`collect-artifacts.mjs`).
  - Boot-probes the `.deb` and the AppImage (`scripts/probe-bundle.sh`).
  - On tags, uploads to packagecloud.
- **macOS (x86_64, arm64):**
  - Builds on `macos-15`; x86_64 is cross-built with `--target`.
  - Produces the dmg, the `.app.tar.gz` updater bundle and the Squirrel zip.
  - Signs on protected branches and tags, as before.
- **Windows (x64, arm64):**
  - Builds UAC.exe (msbuild, x64; it runs emulated on arm64), then the NSIS installer and the
    portable zip.
  - Signs with DigiCert KeyLocker on tags: UAC.exe through `scripts/sign-windows.mjs`, and every
    binary and installer through Tauri's `signCommand`.
- **Release (on `v*` tags):** downloads every artifact, writes `latest.json` if
  `TAURI_UPDATER_PUBKEY` is set, and creates or updates the draft GitHub release. This replaces
  `release.yml`.

**Secrets and variables (old names kept where they existed):**

- **macOS:** `CSC_LINK` becomes `APPLE_CERTIFICATE` and `CSC_KEY_PASSWORD` becomes
  `APPLE_CERTIFICATE_PASSWORD`. `APPLE_TEAM_ID` stays. `APPSTORE_USERNAME` becomes `APPLE_ID` and
  `APPSTORE_PASSWORD` becomes `APPLE_PASSWORD`.
- **Windows:** `SM_CLIENT_CERT_FILE_B64`, `SM_API_KEY` and `SM_CLIENT_CERT_PASSWORD` (secrets);
  `SM_HOST`, `SM_KEYPAIR_ALIAS` and `SM_CODE_SIGNING_CERT_SHA1_HASH` (vars).
- **Other secrets:** `PACKAGECLOUD_TOKEN`.
- **New:** `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, and the variables
  `TAURI_UPDATER_PUBKEY` and `TAURI_UPDATER_ENDPOINT`.
- **No longer used:** `KEYGEN_TOKEN` (see the bridge), and `SENTRY_*`: the Rust `sentry` feature
  stays off, and symbol upload isn't ported.

**Other files:**

- `codeql-analysis.yml` moves to v3 and scans JS/TS, Rust and Actions.
- `dependabot.yml` covers the root npm workspace, cargo and actions.
- `.mergify.yml` names the new job checks.
- `docs.yml` keeps w3-cleanup's version.

## Verified (on this Linux machine)

- **`actionlint`** (with shellcheck) is clean for all workflows.
- **CI job commands run locally:**
  - Lint job: every step passes (typecheck, lint, frontend, unit, ssh-term, script tests,
    typings, frontend and web builds).
  - Rust job: clippy `-D warnings`, `cargo test --workspace`, `check-platform-modules.sh` and
    `check:commands` all pass.
- **Linux job, as CI runs it:**
  - `version --from-git` gives `1.0.239-nightly.7`.
  - `npm run tauri -- build --bundles deb,rpm,appimage --config $(tauri-ci-config)` builds all
    three bundles.
  - `collect-artifacts` gives them the old names.
  - **`scripts/probe-bundle.sh` passes for both the .deb and the AppImage**: boot probe ok,
    17 plugins, PTY output, config in `~/.config/tabby`.
- **Updater, end to end:**
  - An AppImage built with a generated key, the CI overlay and a local HTTP endpoint fetches
    `latest.json` (from `updater-manifest.mjs`), logs `Update available: 9.9.9` and downloads the
    bundle.
  - It rejects the download because the signature is for `1.0.0-alpha.1`, not `9.9.9`. So
    signature verification is active. The 9.9.9 manifest was faked for the test.
- **Windows, cross-built on Linux:** `tauri build --runner cargo-xwin --target
  x86_64-pc-windows-msvc --bundles nsis` builds the whole app crate, including the AppUserModelID
  code, and the NSIS installer with the hooks. The UAC.exe used was a placeholder file. Under
  Wine:
  - **Takeover:** given a fake electron-builder install (registry keys, a fake
    `Uninstall Tabby.exe`, and a "Tabby Terminal" start-menu link), `setup.exe --updated /S`
    does the following:
    - installs into `%LOCALAPPDATA%\Programs\Tabby`, with `extras\UAC.exe` and `extras\clink`;
    - calls the old uninstaller with
      `/S /currentuser --updated --keep-shortcuts _?=C:\users\…\Programs\Tabby`;
    - removes the Electron registry keys;
    - renames the shortcut to `Tabby.lnk`;
    - writes the uninstall key `…\Uninstall\Tabby`, version and location included.
  - **Uninstall:** `uninstall.exe /S` removes an Explorer entry that points at the install and
    keeps one that points elsewhere.
- **NSIS hooks compile:** the hooks file and the `build/test` fixture compile with
  `makensis -WX`.
- **Platform modules:** `check-platform-modules.sh` passes clippy for macOS and Windows,
  including the new AppUserModelID function.
- **Script tests:** `node --test scripts/test/*.test.mjs` passes 10 tests (version, CI overlay,
  artifact names, updater manifest, bridge feed).

## Configured but not verified (needs macOS, Windows or secrets)

- **macOS:** the .app/.dmg build, entitlements, the Info.plist merge, signing, notarization,
  the Squirrel zip and the x86_64 cross build.
- **Windows on real Windows:**
  - the installer UI (install-mode page, UAC prompt);
  - a real electron-builder uninstaller;
  - the taskbar pin and jump list staying put;
  - WebView2 bootstrapping;
  - the arm64 build;
  - signing through `smctl` as the `signCommand`;
  - the portable zip.
- **Linux arm64:** the `ubuntu-24.04-arm` runner.
- **Release job:** `gh release` upload, the packagecloud upload, and the updater manifest from
  real CI artifacts.
- **Bridge:** electron-updater actually installing the Tauri bundles.

## How to test

```sh
npx yarn@1.22.22 install --frozen-lockfile
npm run tauri -- build --bundles deb,appimage
scripts/probe-bundle.sh target/release/bundle/deb/*.deb
scripts/probe-bundle.sh target/release/bundle/appimage/*.AppImage
node --test scripts/test/*.test.mjs
~/go/bin/actionlint                      # go install github.com/rhysd/actionlint/cmd/actionlint@latest
# Windows installer from Linux (needs nsis, lld, llvm and cargo-xwin; put any file at extras/UAC.exe):
npm run tauri -- build --runner cargo-xwin --target x86_64-pc-windows-msvc --bundles nsis
```

## Shared files touched

- **`src-tauri/src`:**
  - `lib.rs`: the AppUserModelID call.
  - `platform/windows.rs`: `set_app_user_model_id`.
  - `windows.rs`: the portable webview data directory.
- **Root `package.json`:** `build` and `bundle` no longer run `build:frontend` first, because
  `tauri build` now runs it through `beforeBuildCommand`.
- **`src-tauri/tauri.conf.json`:**
  - `beforeBuildCommand` is `npm run build:frontend`.
  - `beforeDevCommand` is `npm run dev:frontend`. w3-cleanup's `scripts/tauri.dev.conf.json` sets
    the same thing, so it is now redundant.
- **Deleted:**
  - `src-tauri/icons/{32x32,128x128,128x128@2x,icon}.png`, `icon.icns` and `icon.ico`;
  - `build/installer.nsh` and `build/linux/after-install.tpl`;
  - `snap/`;
  - `.github/workflows/release.yml`.
- **README.md:** downloads and requirements, portable, the plugin compatibility note, and
  "Building from source".
- **HACKING.md:** system libraries per OS, the UAC helper, the packaging section, plugin peer
  ranges and the import map.

## Left

- **Before release:**
  - Pick the update host and generate the updater key.
  - Set the version above `1.0.238`.
  - Publish the bridge feed on keygen.
- **Stray `org.tabby` folders:**
  - Window state could live in `userData` with a small custom store instead of
    `tauri-plugin-window-state`.
  - The webview data dir could move for all installs.
- **Updater UI:** the GitHub fallback in `TauriUpdaterService` reports "update available"
  whenever the versions differ (seen in a run: `1.0.0-alpha.1` vs `v1.0.238`). That is fine once
  real versions are higher.
- **Sentry:** symbol upload and builds with `--features sentry` aren't in CI.
- **Translated READMEs** still describe `Tabby.exe` for portable mode.
