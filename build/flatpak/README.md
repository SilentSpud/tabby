# Flatpak

`io.github.silentspud.Tabby.yml` packages a release binary into a Flatpak on the GNOME runtime,
which ships WebKitGTK 4.1. CI builds it in the `Flatpak` job of `.github/workflows/build.yml`
and uploads `tabby-<version>-linux-x64.flatpak`.

## Installing

```sh
flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
flatpak install --user tabby-<version>-linux-x64.flatpak
flatpak run io.github.silentspud.Tabby
```

The bundle names Flathub as its runtime source, so the install fetches `org.gnome.Platform` if it
is missing. The bundle is built without the updater key: update by installing the next one.

## Building

```sh
bun install
bun run tauri build --no-bundle      # target/release/tabby
flatpak-builder --user --install-deps-from=flathub --force-clean \
  --repo=flatpak-repo flatpak-build build/flatpak/io.github.silentspud.Tabby.yml
flatpak build-bundle --runtime-repo=https://dl.flathub.org/repo/flathub.flatpakrepo \
  flatpak-repo tabby.flatpak io.github.silentspud.Tabby
scripts/probe-bundle.sh tabby.flatpak   # headless boot probe, pty included
```

## App id

Flatpak wants a reverse-DNS id under a domain the publisher controls, which `org.tabby` (the
Tauri `identifier`) is not. The id is `io.github.silentspud.Tabby` for the Flatpak only: changing
the Tauri identifier would move the web view's storage and the D-Bus and Windows app ids of every
other build. Inside the sandbox those are separate anyway (`~/.var/app/io.github.silentspud.Tabby`).

## Sandbox permissions

| Permission | Why |
| --- | --- |
| `--talk-name=org.freedesktop.Flatpak` | Local shells run on the host through `flatpak-spawn --host`. This is a sandbox escape by design: a terminal is no use without the host's shells |
| `--device=all` | Serial ports (`/dev/ttyUSB*`, `/dev/ttyACM*`, `/dev/ttyS*`); Flatpak has no narrower permission for them. Your user still needs to be allowed to open them (`dialout` or `uucp` group) |
| `--socket=ssh-auth` | The host's SSH agent: Flatpak forwards `$SSH_AUTH_SOCK` into the sandbox |
| `--filesystem=home` | `~/.ssh` keys and config, SFTP uploads and downloads, files dropped on a terminal |
| `--share=network` | SSH, Telnet, plugins, the config sync |
| `--talk-name=org.freedesktop.secrets` | The keychain (Secret Service) for saved passwords and the vault |
| `--talk-name=org.freedesktop.Notifications`, `org.kde.StatusNotifierWatcher` | Notifications and the tray |
| `--own-name=org.tabby.SingleInstance` | Opening a second window or a `tabby://` link reaches the running instance |
| `--socket=wayland`, `--socket=fallback-x11`, `--device=dri`, `--share=ipc` | Display and GPU |

Remove what you don't need with `flatpak override --user --nodevice=all io.github.silentspud.Tabby`
and the like.

## How local shells work

Tabby detects the sandbox from `/.flatpak-info` and reads the shell list from the host
(`/etc/shells` and your `/etc/passwd` entry, through `flatpak-spawn --host`). A terminal is
started as `flatpak-spawn --host --watch-bus --directory=<cwd> --env=... <shell>`: the pty is the
sandbox's, the shell is the host's. Only the variables Tabby or the profile set (`TERM`,
`COLORTERM`, a profile's own) are passed; the rest is the host session's environment, so the
host's `PATH` applies. Commands under `/app/` and profiles that call `flatpak-spawn` themselves run
in the sandbox as given.

Limits, from the host shell's pid being outside the sandbox's pid namespace:

- New tabs don't open in the current tab's working directory unless the shell reports it through
  an escape sequence (`docs/cwd-detection.md`).
- Closing a tab doesn't warn about a running program.
- The tray needs libayatana-appindicator, which the GNOME runtime lacks, so there is no tray icon.
