; Compile with makensis, then run uninstallRegistration.ps1 in a disposable
; Windows test account. This inserts the production cleanup hook
; (build/windows/installer-hooks.nsh) into a real NSIS uninstaller without
; packaging the rest of Tabby. Like Tauri's template it defines MAINBINARYNAME
; and $UpdateMode; the runner registers `Tabby.exe`, which NSIS compares
; case-insensitively with `tabby.exe`.
!include LogicLib.nsh
!include FileFunc.nsh
!define MAINBINARYNAME "tabby"
!define PRODUCTNAME "Tabby"
Var UpdateMode
!include "../windows/installer-hooks.nsh"

Name "Tabby registry cleanup test"
OutFile "uninstallRegistration.exe"
RequestExecutionLevel user
SilentInstall silent
SilentUnInstall silent

Section
  CreateDirectory "$INSTDIR"
  WriteUninstaller "$INSTDIR\uninstall.exe"
SectionEnd

Function un.onInit
  SetRegView 64
  StrCpy $UpdateMode 0
  ${GetParameters} $R1
  ClearErrors
  ${GetOptions} $R1 "--updated" $R2
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}
FunctionEnd

Section "Uninstall"
  StrCpy $R0 "preserved"
  !insertmacro NSIS_HOOK_POSTUNINSTALL
  ${If} $R0 != "preserved"
    SetErrorLevel 1
  ${EndIf}
SectionEnd
