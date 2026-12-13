; Compile with makensis, then run pathEntry.ps1. Runs the production PATH
; helper (build/windows/installer-hooks.nsh) against HKCU\Software\TabbyPathTest
; instead of the real Environment key: the installer adds $INSTDIR, the
; uninstaller removes it.
!include LogicLib.nsh
!include FileFunc.nsh
!define TABBY_HOOKS_TEST
!define MAINBINARYNAME "tabby"
!define PRODUCTNAME "Tabby"
!define MANUPRODUCTKEY "Software\TabbyPathTest\Product"
Var UpdateMode
!include "..\windows\installer-hooks.nsh"

Name "Tabby PATH test"
OutFile "pathEntry.exe"
RequestExecutionLevel user
SilentInstall silent
SilentUnInstall silent

Section
  CreateDirectory "$INSTDIR"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  StrCpy $R0 "preserved"
  !insertmacro TabbyPathAdd
  ${If} $R0 != "preserved"
    SetErrorLevel 1
  ${EndIf}
SectionEnd

Section "Uninstall"
  StrCpy $R0 "preserved"
  !insertmacro TabbyPathRemove "un."
  ${If} $R0 != "preserved"
    SetErrorLevel 1
  ${EndIf}
SectionEnd
