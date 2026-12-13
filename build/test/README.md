This fixture runs the production `NSIS_HOOK_POSTUNINSTALL` hook (`build/windows/installer-hooks.nsh`) in a real NSIS
uninstaller without packaging all of Tabby.

Compile from this directory:

```sh
makensis uninstallRegistration.nsi
```

Run in a disposable Windows test account:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\uninstallRegistration.ps1 -Fixture .\uninstallRegistration.exe
```

The runner requires all registry exports to succeed before changing registrations
and restores them in `finally`. If restoration fails, it retains the backup
directory and reports its path. It tests quoted and unquoted commands with spaces in the installation
path, missing keys, another installation's registrations, customized commands,
and the upgrade flag. It also checks that the macro preserves `$R0`.

`pathEntry.nsi` runs the PATH helper of the same hooks file against
`HKCU\Software\TabbyPathTest` instead of the real `Environment` key, so it is safe in any account:

```powershell
makensis pathEntry.nsi
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\pathEntry.ps1 -Fixture .\pathEntry.exe
```

It adds and removes an install folder with spaces in values that are missing, empty, end in `;`, are
longer than NSIS's 1024-character strings, hold `%VARS%` (`REG_EXPAND_SZ`, which must stay unexpanded),
already list the folder in another case or with a trailing `\`, list it twice, or list only a folder
whose name starts with it. It also checks that the value type and `$R0` are preserved.
