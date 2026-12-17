; Hooks for Tauri's NSIS installer (`bundle.windows.nsis.installerHooks` in
; src-tauri/tauri.windows.conf.json). See docs/migration/notes/w3-packaging.md.
;
; 1. Off by default (a prompt that defaults to No, or /REPLACEELECTRON): take
;    over an Electron-based Tabby install (electron-builder NSIS): run its
;    uninstaller in update mode (keeps shortcuts, shell integration and
;    %APPDATA%\tabby), install into the same folder so taskbar pins that point
;    at <dir>\Tabby.exe keep working, and rename its "Tabby Terminal" shortcuts
;    so Tauri updates them instead of adding a second set.
; 2. On uninstall, remove the Explorer integration Tabby wrote (Settings >
;    Shell integration) if it still points at this installation. This is the
;    old build/installer.nsh `customUnInstall` macro.
; 3. Put the install folder on PATH so `tabby` works in a terminal: the user
;    PATH for a per-user install, the system PATH for a per-machine one. A
;    finish page checkbox or `/NOPATH` opts out; updates keep that choice, and
;    uninstall removes the entry again.
;
; Hooks can use the Tauri template's variables ($CmdLineInstallDir,
; $UpdateMode) and defines (${MAINBINARYNAME}, ${PRODUCTNAME}).

!include LogicLib.nsh

; installMode "both" runs build/windows/multiuser.nsh: "for me" by default, into
; %LOCALAPPDATA%\Programs\SilentSpud.Tabby, with no UAC prompt; "for all users" (or
; /AllUsers) relaunches the installer elevated and installs into %ProgramFiles%\SilentSpud.Tabby.

; electron-builder's registry keys: UUID v5 of the appId `org.tabby` in
; electron-builder's namespace 50e065bc-3134-11e6-9bab-38c9862bdaf3.
!define TABBY_ELECTRON_GUID "71445fac-d6ef-5436-9da7-5a323762d7f5"
!define TABBY_ELECTRON_INSTALL_KEY "Software\${TABBY_ELECTRON_GUID}"
!define TABBY_ELECTRON_UNINSTALLER "Uninstall Tabby.exe"
; electron-builder's `nsis.shortcutName`
!define TABBY_ELECTRON_SHORTCUT "Tabby Terminal"

; PATH is edited in System-plugin buffers: it often outgrows NSIS_MAX_STRLEN
; (1024 in Tauri's NSIS), and ReadRegStr/WriteRegExpandStr would truncate it.
Var TabbyPathMode ; "add" or "remove"
Var TabbyAddToPath
Var TabbyPathCheckbox

!macro TabbyPathEditFunction UN
Function ${UN}TabbyPathEdit
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  Push $8
  Push $9
  ; Root handles as negative numbers, which System sign-extends like Windows does in 64-bit.
  !ifdef TABBY_HOOKS_TEST
    StrCpy $0 -2147483647
    StrCpy $1 "Software\TabbyPathTest"
  !else
    ${If} ${ShellVarContextAll}
      StrCpy $0 -2147483646
      StrCpy $1 "SYSTEM\CurrentControlSet\Control\Session Manager\Environment"
    ${Else}
      StrCpy $0 -2147483647
      StrCpy $1 "Environment"
    ${EndIf}
  !endif
  StrCpy $6 0
  ; KEY_QUERY_VALUE | KEY_SET_VALUE
  System::Call 'advapi32::RegOpenKeyExW(p r0, w r1, i 0, i 3, *p .r2) i .r3'
  ${If} $3 <> 0
    DetailPrint "PATH not changed: cannot open its key ($3)"
    Goto done
  ${EndIf}
  System::Call 'advapi32::RegQueryValueExW(p r2, w "Path", p 0, *i .r4, p 0, *i 0 r5) i .r3'
  ${If} $3 = 2
    StrCpy $4 2 ; REG_EXPAND_SZ, like Windows' own
    StrCpy $5 0
  ${ElseIf} $3 <> 0
    Goto close
  ${EndIf}
  ${If} $4 <> 1
  ${AndIf} $4 <> 2
    DetailPrint "PATH not changed: not a string value"
    Goto close
  ${EndIf}

  ; ";" + value + ";" + ";" + directory, with zeroed slack for a value stored without NUL
  StrLen $7 $INSTDIR
  IntOp $7 $7 + 8
  IntOp $7 $7 * 2
  IntOp $7 $7 + $5
  System::Alloc $7
  Pop $6
  ${If} $6 = 0
    Goto close
  ${EndIf}
  System::Call '*$6(&i2 59)'
  ${If} $5 <> 0
    IntPtrOp $7 $6 + 2
    System::Call 'advapi32::RegQueryValueExW(p r2, w "Path", p 0, p 0, p r7, *i r5) i .r3'
    ${If} $3 <> 0
      Goto close
    ${EndIf}
  ${EndIf}
  System::Call 'kernel32::lstrlenW(p r6) i .r9'
  System::Call 'kernel32::lstrcatW(p r6, w ";")'

  ; Whole entries only, with or without a trailing backslash, any case.
  StrCpy $8 ";$INSTDIR;"
  System::Call 'shlwapi::StrStrIW(p r6, w r8) p .r3'
  ${If} $3 = 0
    StrCpy $8 ";$INSTDIR\;"
    System::Call 'shlwapi::StrStrIW(p r6, w r8) p .r3'
  ${EndIf}

  ${If} $TabbyPathMode == "add"
    ${If} $3 <> 0
      Goto close
    ${EndIf}
    ; Back to ";" + value, then append after a separator unless one ends it already
    IntOp $7 $9 * 2
    IntPtrOp $7 $6 + $7
    System::Call '*$7(&i2 0)'
    IntPtrOp $7 $7 - 2
    System::Call '*$7(&i2 .r3)'
    ${If} $3 <> 59
      System::Call 'kernel32::lstrcatW(p r6, w ";")'
    ${EndIf}
    StrCpy $8 $INSTDIR
    System::Call 'kernel32::lstrcatW(p r6, w r8)'
  ${Else}
    ${If} $3 = 0
      Goto close
    ${EndIf}
    ; Drop ";entry" and keep the separator after it; repeat for duplicates.
    ${Do}
      StrLen $7 $8
      IntOp $7 $7 - 1
      IntOp $7 $7 * 2
      IntPtrOp $7 $3 + $7
      System::Call 'kernel32::lstrlenW(p r7) i .r9'
      IntOp $9 $9 + 1
      IntOp $9 $9 * 2
      System::Call 'kernel32::RtlMoveMemory(p r3, p r7, p r9)'
      StrCpy $8 ";$INSTDIR;"
      System::Call 'shlwapi::StrStrIW(p r6, w r8) p .r3'
      ${If} $3 = 0
        StrCpy $8 ";$INSTDIR\;"
        System::Call 'shlwapi::StrStrIW(p r6, w r8) p .r3'
      ${EndIf}
    ${LoopUntil} $3 = 0
    ; Drop the ";" added above
    System::Call 'kernel32::lstrlenW(p r6) i .r9'
    ${If} $9 > 1
      IntOp $9 $9 - 1
      IntOp $9 $9 * 2
      IntPtrOp $7 $6 + $9
      System::Call '*$7(&i2 0)'
    ${EndIf}
  ${EndIf}

  IntPtrOp $7 $6 + 2
  System::Call 'kernel32::lstrlenW(p r7) i .r9'
  IntOp $9 $9 + 1
  IntOp $9 $9 * 2
  System::Call 'advapi32::RegSetValueExW(p r2, w "Path", i 0, i r4, p r7, i r9) i .r3'
  ${If} $3 = 0
    ; Explorer and new terminals pick up the change without signing out.
    System::Call 'user32::SendMessageTimeoutW(p 0xffff, i 0x1A, p 0, w "Environment", i 2, i 5000, *p .r3)'
  ${Else}
    DetailPrint "PATH not changed: write failed ($3)"
  ${EndIf}

close:
  ${If} $6 <> 0
    System::Free $6
  ${EndIf}
  System::Call 'advapi32::RegCloseKey(p r2)'
done:
  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd
!macroend
!insertmacro TabbyPathEditFunction ""
!insertmacro TabbyPathEditFunction "un."

!macro TabbyPathAdd
  StrCpy $TabbyPathMode "add"
  Call TabbyPathEdit
  WriteRegDWORD SHCTX "${MANUPRODUCTKEY}" "AddToPath" 1
!macroend

!macro TabbyPathRemove UN
  StrCpy $TabbyPathMode "remove"
  Call ${UN}TabbyPathEdit
!macroend

; The finish page's own checkboxes are taken (run, desktop shortcut); this one
; goes below them, at MUI's 20u spacing. Defined here, after MUI_INTERFACE.
!macro NSIS_HOOK_PREFINISHPAGE
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW TabbyFinishPageShow
  !define MUI_PAGE_CUSTOMFUNCTION_LEAVE TabbyFinishPageLeave

  Function TabbyFinishPageShow
    ${NSD_CreateCheckbox} 120u 130u 195u 10u "Add the tabby command to PATH"
    Pop $TabbyPathCheckbox
    SetCtlColors $TabbyPathCheckbox "${MUI_TEXTCOLOR}" "${MUI_BGCOLOR}"
    ${If} $TabbyAddToPath = 1
      ${NSD_Check} $TabbyPathCheckbox
    ${EndIf}
  FunctionEnd

  Function TabbyFinishPageLeave
    Push $0
    ${NSD_GetState} $TabbyPathCheckbox $0
    ${If} $0 = ${BST_CHECKED}
      ${If} $TabbyAddToPath <> 1
        StrCpy $TabbyAddToPath 1
        !insertmacro TabbyPathAdd
      ${EndIf}
    ${ElseIf} $TabbyAddToPath = 1
      StrCpy $TabbyAddToPath 0
      !insertmacro TabbyPathRemove ""
      WriteRegDWORD SHCTX "${MANUPRODUCTKEY}" "AddToPath" 0
    ${EndIf}
    Pop $0
  FunctionEnd
!macroend

; Added by default, also for silent installs; kept off if an earlier install
; was told not to, or with /NOPATH.
!macro TabbyPathPostInstall
  Push $R0
  StrCpy $TabbyAddToPath 1
  ClearErrors
  ReadRegDWORD $R0 SHCTX "${MANUPRODUCTKEY}" "AddToPath"
  ${IfNot} ${Errors}
  ${AndIf} $R0 = 0
    StrCpy $TabbyAddToPath 0
  ${EndIf}
  ClearErrors
  ${GetOptions} $CMDLINE "/NOPATH" $R0
  ${IfNot} ${Errors}
    StrCpy $TabbyAddToPath 0
  ${EndIf}
  ${If} $TabbyAddToPath = 1
    !insertmacro TabbyPathAdd
  ${Else}
    WriteRegDWORD SHCTX "${MANUPRODUCTKEY}" "AddToPath" 0
  ${EndIf}
  Pop $R0
!macroend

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
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  ; Replace an Electron-based Tabby only when asked: this is a separate product
  StrCpy $R3 0
  ClearErrors
  ${GetOptions} $CMDLINE "/REPLACEELECTRON" $R1
  ${IfNot} ${Errors}
    StrCpy $R3 1
  ${EndIf}

  ; Only an Electron install in the scope we install to (per user or per machine)
  ReadRegStr $R0 SHCTX "${TABBY_ELECTRON_INSTALL_KEY}" "InstallLocation"
  ${IfNot} ${FileExists} "$R0\${TABBY_ELECTRON_UNINSTALLER}"
    StrCpy $R0 ""
  ${EndIf}

  ${If} $R0 != ""
  ${AndIf} $R3 = 0
  ${AndIfNot} ${Silent}
    ${If} ${Cmd} `MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "An Electron-based Tabby is installed in $R0.$\r$\n$\r$\nUninstall it and install this Tabby into its folder? Its shortcuts are kept; its settings stay in %APPDATA%\tabby but this Tabby does not read them." IDYES`
      StrCpy $R3 1
    ${EndIf}
  ${EndIf}

  ; Squirrel-based Tabby (before electron-builder NSIS)
  ${If} $R3 = 1
  ${AndIf} ${FileExists} "$LOCALAPPDATA\tabby\Update.exe"
    nsExec::Exec '"$LOCALAPPDATA\tabby\Update.exe" --uninstall -s'
  ${EndIf}

  ${If} $R0 != ""
  ${AndIf} $R3 = 1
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
  ${ElseIf} $R0 != ""
  ${AndIf} $INSTDIR == $R0
    ; tabby.exe would overwrite the Electron app's Tabby.exe
    MessageBox MB_OK|MB_ICONSTOP "$INSTDIR holds the Electron-based Tabby. Run this installer again and choose another folder, or let it replace the Electron one." /SD IDOK
    Abort
  ${EndIf}
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
!macroend

; Reads a value of the uninstall key, falling back to the `Uninstall\${PRODUCTNAME}` key that
; versions before SilentSpud.Tabby wrote. MainBinaryName tells our old key from another Tabby's.
!macro TabbyReadUninstValue OUT ROOT NAME
  ReadRegStr ${OUT} ${ROOT} "${UNINSTKEY}" "${NAME}"
  ${If} ${OUT} == ""
    ReadRegStr ${OUT} ${ROOT} "${TABBY_LEGACY_UNINSTKEY}" "MainBinaryName"
    ${If} ${OUT} == "${MAINBINARYNAME}.exe"
      ReadRegStr ${OUT} ${ROOT} "${TABBY_LEGACY_UNINSTKEY}" "${NAME}"
    ${Else}
      StrCpy ${OUT} ""
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro TabbyPathPostInstall
  ; The new key replaces it; left behind, winget would still match it to Eugeny.Tabby
  Push $R0
  ReadRegStr $R0 SHCTX "${TABBY_LEGACY_UNINSTKEY}" "MainBinaryName"
  ${If} $R0 == "${MAINBINARYNAME}.exe"
    DeleteRegKey SHCTX "${TABBY_LEGACY_UNINSTKEY}"
  ${EndIf}
  Pop $R0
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
    !insertmacro TabbyPathRemove "un."
    ; Tauri keeps this key after uninstalling; a new install starts with PATH on again.
    DeleteRegValue SHCTX "${MANUPRODUCTKEY}" "AddToPath"
  ${EndIf}
!macroend
