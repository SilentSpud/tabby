# The newer ConPTY (Windows)

Local terminals on Windows run on ConPTY, the pseudoconsole built into Windows. Windows Terminal ships a newer one
(`conpty.dll` with its console host, `OpenConsole.exe`) that, among other fixes, passes VT mouse tracking through to
full-screen programs. **Settings → Terminal → Windows → Use the downloaded ConPTY** runs new terminals on it.

## Why it is a download

Tabby does not ship the files: most people never need them, and they are about 1.2 MB per architecture. Turning the
setting on asks first, naming the size and the source, then downloads Microsoft's NuGet package, checks it and
installs the two files. If that fails or is declined, the setting stays off. Turning the setting off offers to
delete them. Nothing is downloaded while the setting is off.

The download runs in Tabby's native side (`conpty_install` in `crates/tabby-pty/src/conpty.rs`), over HTTPS only:

1. The `.nupkg` is streamed to `conpty/<version>/<arch>.nupkg.partial` and its SHA-256 compared with the one pinned
   in the source. A package that doesn't match is deleted.
2. Exactly two entries are read from it by their full names and written under fixed names. Each is checked against
   its own pinned SHA-256. Nothing else in the archive, and no path from it, reaches the disk.
3. They go to `<arch>.partial`, which is then renamed to `<arch>`, so a half-written install is never used.

## Where it is stored

Per user, in the local app data folder, so it works for a non-administrator on an all-users install:

```
%LOCALAPPDATA%\com.silentspud.tabby\conpty\<version>\<arch>\conpty.dll
%LOCALAPPDATA%\com.silentspud.tabby\conpty\<version>\<arch>\OpenConsole.exe
```

`<arch>` is `x64` or `arm64`, matching Tabby's own build, since the DLL loads into Tabby's process. `conpty.dll`
starts the `OpenConsole.exe` next to it. Nothing is written under Program Files.

## How a terminal uses it

`pty_spawn` with `useConptyDll` opens both files without write or delete sharing, checks them against the pinned
hashes through those handles and keeps them open until the terminal has started, so they can't be swapped between the
check and their use. It loads `conpty.dll` by its full path with `LoadLibraryExW` (its own imports from its folder
and System32 only) and creates the pseudoconsole with that DLL's `CreatePseudoConsole`. portable-pty 0.9 can only
sideload a `conpty.dll` found by bare name in the exe folder or on the DLL search path, once per process, so Tabby
implements portable-pty's `PtySystem` for it (`crates/tabby-pty/src/conpty_sys.rs`); portable-pty itself is not patched.

If the files are missing or don't verify, or the DLL fails to load, the terminal uses the system ConPTY and the
first fallback is logged. `pty_spawn` returns the one it used (`conpty: "bundled"` or `"system"`), which sets xterm's
`windowsPty`: xterm reflows wrapped lines only on the bundled one. If creating the terminal fails on the downloaded ConPTY, the local shell and mosh retry
with the system one. Terminals run as administrator always use the system ConPTY, and so does every terminal when
Tabby itself runs as administrator: an elevated process must not load a DLL from a folder the unelevated user can write
to.

## Updates

Each Tabby release pins one version. When a release pins a newer one, the next start downloads it if the setting is
on and an older version was downloaded before (that earlier download being the user's consent); the old version is
deleted once the new one is in. Until then terminals use the system ConPTY. If the setting is on but nothing was ever
downloaded (an imported config, say), it is turned off instead. Removing the files while a terminal uses them
finishes on the next start.

## Pinned package

| | |
| --- | --- |
| Package | [`Microsoft.Windows.Console.ConPTY`](https://www.nuget.org/packages/Microsoft.Windows.Console.ConPTY) 1.25.261109001 |
| URL | `https://api.nuget.org/v3-flatcontainer/microsoft.windows.console.conpty/1.25.261109001/microsoft.windows.console.conpty.1.25.261109001.nupkg` |
| Size | 1,763,943 bytes |
| SHA-256 | `3d77f535df848e44225c2a8912ac844fecb23f3057732b639f3034b587496f09` |
| License | MIT (`<license type="expression">MIT</license>` in the package's `.nuspec`), © Microsoft Corporation, from [microsoft/terminal](https://github.com/microsoft/terminal) |

The files taken from it:

| Entry | SHA-256 |
| --- | --- |
| `runtimes/win-x64/native/conpty.dll` | `e971856f89748dc3b458125e9afdd79b5e9574a7c937676116d3cbbd3b71f492` |
| `build/native/runtimes/x64/OpenConsole.exe` | `b17e48b07ef153b420f0a6e178bacd31fb4c3390e21ae746586213fc0719a775` |
| `runtimes/win-arm64/native/conpty.dll` | `3608cef830a1c4fbbf3981594ad3f64ebe2df6db98fe43a48a4ca7d2875d8959` |
| `build/native/runtimes/arm64/OpenConsole.exe` | `c04334f450b5731930b63a28ac4da8a058367242dbcf2fb9b323ea25e5a23252` |

The package also holds x86 files, import libraries and `inc/conpty.h`, which Tabby leaves alone. Its `conpty.dll`
exports both the documented names (`CreatePseudoConsole`, `ResizePseudoConsole`, `ClosePseudoConsole`) and
`Conpty*` aliases; Tabby uses the former, with the same flags portable-pty passes to the system ConPTY.

## Bumping the version

1. Pick a stable version from `https://api.nuget.org/v3-flatcontainer/microsoft.windows.console.conpty/index.json`.
2. Download the `.nupkg`, check its SHA-512 against `packageHash` in the version's nuget.org catalog entry, and
   compute its SHA-256 and those of the four entries above. Check that the layout and the license are unchanged.
3. Update `PINNED` in `crates/tabby-pty/src/conpty.rs` and the tables here.
4. Run `cargo test -p tabby-pty -- --ignored downloads_installs` on Windows: it downloads the package, installs it
   and runs PowerShell on it, checking that its `OpenConsole.exe` hosts the shell.
