; Hooks for Tauri's NSIS installer (`bundle.windows.nsis.installerHooks` in
; src-tauri/tauri.windows.conf.json). See docs/migration/notes/w3-packaging.md.
;
; 1. Take over an Electron-based Tabby install (electron-builder NSIS): run its
;    uninstaller in update mode (keeps shortcuts, shell integration and
;    %APPDATA%\tabby), install into the same folder so taskbar pins that point
;    at <dir>\Tabby.exe keep working, and rename its "Tabby Terminal" shortcuts
;    so Tauri updates them instead of adding a second set.
; 2. On uninstall, remove the Explorer integration Tabby wrote (Settings >
;    Shell integration) if it still points at this installation. This is the
;    old build/installer.nsh `customUnInstall` macro.
;
; Hooks can use the Tauri template's variables ($CmdLineInstallDir,
; $UpdateMode) and defines (${MAINBINARYNAME}, ${PRODUCTNAME}).

!include LogicLib.nsh

; installMode "both": preselect "only for me" like electron-builder's assisted
; installer did, also for administrators and silent installs (electron-updater
; runs the handover installer with /S). /AllUsers on the command line or the
; install mode page still choose a per-machine install. This file is included
; before MultiUser.nsh, so the define reaches it. With it, the default folders
; are electron-builder's: %LOCALAPPDATA%\Programs\Tabby (FOLDERID_UserProgramFiles)
; per user and %ProgramFiles%\Tabby per machine.
!define MULTIUSER_INSTALLMODE_DEFAULT_CURRENTUSER

; electron-builder's registry keys: UUID v5 of the appId `org.tabby` in
; electron-builder's namespace 50e065bc-3134-11e6-9bab-38c9862bdaf3.
!define TABBY_ELECTRON_GUID "71445fac-d6ef-5436-9da7-5a323762d7f5"
!define TABBY_ELECTRON_INSTALL_KEY "Software\${TABBY_ELECTRON_GUID}"
!define TABBY_ELECTRON_UNINSTALLER "Uninstall Tabby.exe"
; electron-builder's `nsis.shortcutName`
!define TABBY_ELECTRON_SHORTCUT "Tabby Terminal"

!macro TabbyRenameShortcut FROM TO
  ${If} ${FileExists} "${FROM}"
    ${IfNot} ${FileExists} "${TO}"
      Rename "${FROM}" "${TO}"
    ${Else}
      Delete "${FROM}"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  ; Squirrel-based Tabby (before electron-builder NSIS)
  ${If} ${FileExists} "$LOCALAPPDATA\tabby\Update.exe"
    nsExec::Exec '"$LOCALAPPDATA\tabby\Update.exe" --uninstall -s'
  ${EndIf}

  Push $R0
  Push $R1
  Push $R2
  ; Only an Electron install in the scope we install to (per user or per machine)
  ReadRegStr $R0 SHCTX "${TABBY_ELECTRON_INSTALL_KEY}" "InstallLocation"
  ${If} $R0 != ""
  ${AndIf} ${FileExists} "$R0\${TABBY_ELECTRON_UNINSTALLER}"
    DetailPrint "Replacing the Electron-based Tabby in $R0"
    ReadRegStr $R2 HKLM "${TABBY_ELECTRON_INSTALL_KEY}" "InstallLocation"
    ${If} $R2 == $R0
      StrCpy $R2 "/allusers"
    ${Else}
      StrCpy $R2 "/currentuser"
    ${EndIf}

    ; Install where Electron was unless /D= says otherwise.
    ${If} $CmdLineInstallDir == ""
    ${AndIf} $INSTDIR != $R0
      SetOutPath $TEMP
      ; Only removes the folder if `SetOutPath $INSTDIR` just created it empty
      RMDir $INSTDIR
      StrCpy $INSTDIR $R0
    ${EndIf}

    ; Like electron-builder's own upgrade path: copy the uninstaller out of the
    ; folder it deletes and wait for it. `--updated` keeps %APPDATA%\tabby and the
    ; Explorer integration, `--keep-shortcuts` keeps shortcuts and the jump list.
    InitPluginsDir
    CopyFiles /SILENT "$R0\${TABBY_ELECTRON_UNINSTALLER}" "$PLUGINSDIR\tabby-electron-uninstall.exe"
    ExecWait '"$PLUGINSDIR\tabby-electron-uninstall.exe" /S $R2 --updated --keep-shortcuts _?=$R0' $R1
    DetailPrint "Electron uninstaller exit code: $R1"
    Delete "$PLUGINSDIR\tabby-electron-uninstall.exe"
    ; With `_?=` an uninstaller can't delete itself
    Delete "$R0\${TABBY_ELECTRON_UNINSTALLER}"

    !insertmacro TabbyRenameShortcut "$SMPROGRAMS\${TABBY_ELECTRON_SHORTCUT}.lnk" "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    !insertmacro TabbyRenameShortcut "$DESKTOP\${TABBY_ELECTRON_SHORTCUT}.lnk" "$DESKTOP\${PRODUCTNAME}.lnk"

    SetOutPath $INSTDIR
  ${EndIf}
  Pop $R2
  Pop $R1
  Pop $R0
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; electron-updater runs the handover installer as `setup.exe --updated /S --force-run`
  ; and expects it to start the app again; Tauri's installer only knows `/R`.
  ${If} ${Silent}
    Push $R0
    ClearErrors
    ${GetOptions} $CMDLINE "--force-run" $R0
    ${IfNot} ${Errors}
      !ifdef TABBY_HOOKS_TEST
        DetailPrint "would start $INSTDIR\${MAINBINARYNAME}.exe"
      !else
        nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" ""
      !endif
    ${EndIf}
    Pop $R0
  ${EndIf}
!macroend

!macro removeOwnedTabbyRegistration KEY COMMAND_KEY ARGUMENTS
  ReadRegStr $R0 HKCU "Software\Classes\${KEY}\${COMMAND_KEY}" ""
  ${If} $R0 == '$INSTDIR\${MAINBINARYNAME}.exe ${ARGUMENTS}'
  ${OrIf} $R0 == '"$INSTDIR\${MAINBINARYNAME}.exe" ${ARGUMENTS}'
    DeleteRegKey HKCU "Software\Classes\${KEY}"
  ${EndIf}
!macroend

!macro TabbyRemoveShellIntegration
  Push $R0
  !insertmacro removeOwnedTabbyRegistration "*\shell\Tabby" "command" 'paste "%V"'
  !insertmacro removeOwnedTabbyRegistration "Directory\shell\Tabby" "command" 'open "%V"'
  !insertmacro removeOwnedTabbyRegistration "Directory\Background\shell\Tabby" "command" 'open "%V"'
  !insertmacro removeOwnedTabbyRegistration "tabby" "shell\open\command" '"%1"'
  Pop $R0
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Keep the handlers during updates, which replace the executable at the same path.
  ${If} $UpdateMode <> 1
    !insertmacro TabbyRemoveShellIntegration
  ${EndIf}
!macroend
