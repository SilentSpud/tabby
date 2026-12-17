; Tabby's stand-in for NSIS's MultiUser.nsh in installMode "both", included by installer.nsi.
; MultiUser.nsh requests the highest level, so every admin got a UAC prompt even for a per-user
; install. This runs as the invoking user and relaunches itself elevated (verb "runas") only to
; install or uninstall per machine. It keeps the names the template reads: MULTIUSER_INIT,
; MULTIUSER_UNINIT, MULTIUSER_PAGE_INSTALLMODE and $MultiUser.InstallMode.

!include LogicLib.nsh
!include FileFunc.nsh
!include nsDialogs.nsh

; Apart from the Electron-based Tabby's Programs\Tabby. Installs in the old Tabby-Plus stay
; there: the template restores the folder of an earlier install
!define TABBY_INSTALL_FOLDER "SilentSpud.Tabby"
; The relaunched copy's flag, so it skips the pages the user already went through
!define TABBY_RELAUNCH_FLAG "/TABBYELEVATED"

RequestExecutionLevel user

Var MultiUser.InstallMode ; "AllUsers" or "CurrentUser"
Var TabbyElevated         ; 1 when this process can write per-machine locations
Var TabbyRelaunched       ; 1 in the copy TabbyRunAs started
Var TabbyModeExplicit     ; 1 when /AllUsers or /CurrentUser was passed
Var TabbyAllUsersRadio

!macro TabbyMultiUserShared UN
  Function ${UN}TabbyCheckElevated
    Push $0
    ; "User" for an administrator's filtered (unelevated) token
    UserInfo::GetAccountType
    Pop $0
    ${If} $0 == "Admin"
      StrCpy $TabbyElevated 1
    ${Else}
      StrCpy $TabbyElevated 0
    ${EndIf}
    ClearErrors
    ${GetOptions} $CMDLINE "${TABBY_RELAUNCH_FLAG}" $0
    ${IfNot} ${Errors}
      StrCpy $TabbyRelaunched 1
    ${EndIf}
    Pop $0
  FunctionEnd

  ; Runs this executable elevated with the parameters in $0 and, once it started, waits for it
  ; and quits with its exit code. Returns only when it didn't start, with the error in $0.
  Function ${UN}TabbyRunAs
    Push $1
    Push $2
    Push $3
    Push $4
    !if ${NSIS_PTR_SIZE} > 4
      !error "TabbyRunAs lays out SHELLEXECUTEINFOW for a 32-bit installer"
    !endif
    ; SEE_MASK_NOCLOSEPROCESS, SW_SHOWNORMAL
    System::Call '*(&l4, i 0x40, p $HWNDPARENT, w "runas", w "$EXEPATH", w r0, p 0, i 1, p 0, p 0, p 0, p 0, i 0, p 0, p 0) p .r4'
    System::Call 'shell32::ShellExecuteExW(p r4) i .r1 ?e'
    Pop $2
    ${If} $1 <> 0
      System::Call '*$4(i, i, p, p, p, p, p, i, p, p, p, p, i, p, p .r3)'
      System::Free $4
      ${If} $HWNDPARENT <> 0
        ShowWindow $HWNDPARENT ${SW_HIDE}
      ${EndIf}
      System::Call 'kernel32::WaitForSingleObject(p r3, i -1)'
      System::Call 'kernel32::GetExitCodeProcess(p r3, *i .r2)'
      System::Call 'kernel32::CloseHandle(p r3)'
      SetErrorLevel $2
      Quit
    ${EndIf}
    System::Free $4
    StrCpy $0 $2
    Pop $4
    Pop $3
    Pop $2
    Pop $1
  FunctionEnd

  ; For an error from TabbyRunAs in $0. 1223 is ERROR_CANCELLED: the UAC prompt was declined.
  Function ${UN}TabbyElevationFailed
    MessageBox MB_OK|MB_ICONSTOP "Installing or removing $(^Name) for all users needs administrator rights." /SD IDOK
    ${If} $0 = 0
      StrCpy $0 5 ; ERROR_ACCESS_DENIED
    ${EndIf}
    SetErrorLevel $0
    Quit
  FunctionEnd
!macroend
!insertmacro TabbyMultiUserShared ""
!insertmacro TabbyMultiUserShared "un."

; Sets the mode in $0 and the default folder for it, then the template's own adjustments.
Function TabbySetMode
  StrCpy $MultiUser.InstallMode $0
  ${If} $0 == "AllUsers"
    SetShellVarContext all
    StrCpy $INSTDIR "$PROGRAMFILES64\${TABBY_INSTALL_FOLDER}"
  ${Else}
    SetShellVarContext current
    GetKnownFolderPath $INSTDIR {5CD7AEE2-2219-4A67-B85D-6C9CE15660CB} ; FOLDERID_UserProgramFiles
    ${If} $INSTDIR == ""
      StrCpy $INSTDIR "$LOCALAPPDATA\Programs"
    ${EndIf}
    StrCpy $INSTDIR "$INSTDIR\${TABBY_INSTALL_FOLDER}"
  ${EndIf}
  Call SetMultiUserInstallLocation
FunctionEnd

Function TabbyRelaunchInstaller
  Push $0
  ; $CMDLINE has no /D=: NSIS cuts it off, and it has to come last
  ${GetParameters} $0
  StrCpy $0 "/AllUsers ${TABBY_RELAUNCH_FLAG} $0"
  ${If} $CmdLineInstallDir != ""
    StrCpy $0 "$0 /D=$CmdLineInstallDir"
  ${EndIf}
  Call TabbyRunAs
  Exch $0
FunctionEnd

Function TabbyMultiUserInit
  Push $0
  Push $1
  Call TabbyCheckElevated

  ; The mode of an earlier install, per user first, else per user
  StrCpy $0 "CurrentUser"
  !insertmacro TabbyReadUninstValue $1 HKCU "CurrentUser"
  ${If} $1 == ""
    !insertmacro TabbyReadUninstValue $1 HKLM "AllUsers"
    ${If} $1 != ""
      StrCpy $0 "AllUsers"
    ${EndIf}
  ${EndIf}
  ClearErrors
  ${GetOptions} $CMDLINE "/CurrentUser" $1
  ${IfNot} ${Errors}
    StrCpy $0 "CurrentUser"
    StrCpy $TabbyModeExplicit 1
  ${EndIf}
  ClearErrors
  ${GetOptions} $CMDLINE "/AllUsers" $1
  ${IfNot} ${Errors}
    StrCpy $0 "AllUsers"
    StrCpy $TabbyModeExplicit 1
  ${EndIf}

  ${If} $0 == "AllUsers"
  ${AndIf} $TabbyElevated <> 1
    ${If} $TabbyRelaunched = 1
      StrCpy $0 0
      Call TabbyElevationFailed
    ${EndIf}
    ; With no install mode page to change it on, elevate now. Updates of a per-machine install
    ; get here: the updater starts the installer unelevated.
    ${If} ${Silent}
    ${OrIf} $PassiveMode = 1
    ${OrIf} $TabbyModeExplicit = 1
      Call TabbyRelaunchInstaller
      Pop $0
      Call TabbyElevationFailed
    ${EndIf}
  ${EndIf}
  Call TabbySetMode
  Pop $1
  Pop $0
FunctionEnd

!macro MULTIUSER_INIT
  Call TabbyMultiUserInit
!macroend

; The elevated copy already went through these
Function TabbySkipIfRelaunched
  ${IfThen} $PassiveMode = 1 ${|} Abort ${|}
  ${IfThen} $TabbyRelaunched = 1 ${|} Abort ${|}
FunctionEnd

; The shield on Next while "for all users" is picked and this process isn't elevated
Function TabbyModePageShield
  Pop $0 ; the clicked control, or the dummy TabbyModePagePre pushes
  GetDlgItem $1 $HWNDPARENT 1
  ${NSD_GetState} $TabbyAllUsersRadio $0
  ${If} $0 = ${BST_CHECKED}
  ${AndIf} $TabbyElevated <> 1
    SendMessage $1 0x160C 0 1 ; BCM_SETSHIELD
  ${Else}
    SendMessage $1 0x160C 0 0
  ${EndIf}
FunctionEnd

Function TabbyModePagePre
  ${If} $PassiveMode = 1
  ${OrIf} $TabbyRelaunched = 1
    Abort
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "$(MULTIUSER_TEXT_INSTALLMODE_TITLE)" "$(MULTIUSER_TEXT_INSTALLMODE_SUBTITLE)"
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateLabel} 0 2u 100% 42u "$(MULTIUSER_INNERTEXT_INSTALLMODE_TOP)"
  Pop $0
  ${NSD_CreateRadioButton} 15u 50u -15u 10u "$(MULTIUSER_INNERTEXT_INSTALLMODE_ALLUSERS)"
  Pop $TabbyAllUsersRadio
  System::Call 'advapi32::GetUserName(t""r1, *i ${NSIS_MAX_STRLEN})'
  ${If} $1 != ""
    StrCpy $1 " ($1)"
  ${EndIf}
  ${NSD_CreateRadioButton} 15u 70u -15u 10u "$(MULTIUSER_INNERTEXT_INSTALLMODE_CURRENTUSER)$1"
  Pop $1
  ${If} $MultiUser.InstallMode == "AllUsers"
    ${NSD_Check} $TabbyAllUsersRadio
  ${Else}
    ${NSD_Check} $1
  ${EndIf}
  ${NSD_OnClick} $TabbyAllUsersRadio TabbyModePageShield
  ${NSD_OnClick} $1 TabbyModePageShield
  Push 0
  Call TabbyModePageShield
  nsDialogs::Show
FunctionEnd

Function TabbyModePageLeave
  GetDlgItem $1 $HWNDPARENT 1
  SendMessage $1 0x160C 0 0
  ${NSD_GetState} $TabbyAllUsersRadio $0
  ${If} $0 = ${BST_CHECKED}
    ${If} $TabbyElevated <> 1
      Call TabbyRelaunchInstaller
      Pop $0
      ; Declined: stay on this page
      ${If} $0 <> 1223
        MessageBox MB_OK|MB_ICONSTOP "Installing $(^Name) for all users needs administrator rights."
      ${EndIf}
      Push 0
      Call TabbyModePageShield
      Abort
    ${EndIf}
    StrCpy $0 "AllUsers"
  ${Else}
    StrCpy $0 "CurrentUser"
  ${EndIf}
  Call TabbySetMode
FunctionEnd

!macro MULTIUSER_PAGE_INSTALLMODE
  ; TabbyModePagePre skips passive installs itself; the template's define would land on the
  ; next MUI page
  !ifdef MUI_PAGE_CUSTOMFUNCTION_PRE
    !undef MUI_PAGE_CUSTOMFUNCTION_PRE
  !endif
  ; Unlocks MUI's MULTIUSER_* strings, in every language
  !define /ReDef MULTIUSER_INSTALLMODEPAGE ""
  Page custom TabbyModePagePre TabbyModePageLeave
!macroend

; The uninstaller belongs to the install whose folder it sits in
Function un.TabbyMultiUserInit
  Push $0
  Push $1
  Push $2
  Call un.TabbyCheckElevated
  StrCpy $0 ""
  ReadRegStr $1 HKCU "${MANUPRODUCTKEY}" ""
  ${If} $1 == $INSTDIR
    StrCpy $0 "CurrentUser"
  ${Else}
    ReadRegStr $1 HKLM "${MANUPRODUCTKEY}" ""
    ReadRegStr $2 HKLM "${UNINSTKEY}" "AllUsers"
    ${If} $1 == $INSTDIR
    ${AndIf} $2 != ""
      StrCpy $0 "AllUsers"
    ${EndIf}
  ${EndIf}
  ${If} $0 == ""
    StrCpy $0 "CurrentUser"
    ReadRegStr $1 HKCU "${UNINSTKEY}" "CurrentUser"
    ReadRegStr $2 HKLM "${UNINSTKEY}" "AllUsers"
    ${If} $1 == ""
    ${AndIf} $2 != ""
      StrCpy $0 "AllUsers"
    ${EndIf}
  ${EndIf}

  ${If} $0 == "AllUsers"
  ${AndIf} $TabbyElevated <> 1
    StrCpy $0 0
    ${If} $TabbyRelaunched <> 1
      ; NSIS cuts _?= off $CMDLINE as well
      ${GetParameters} $0
      StrCpy $0 "${TABBY_RELAUNCH_FLAG} $0 _?=$INSTDIR"
      Call un.TabbyRunAs
    ${EndIf}
    Call un.TabbyElevationFailed
  ${EndIf}

  StrCpy $MultiUser.InstallMode $0
  ${If} $0 == "AllUsers"
    SetShellVarContext all
  ${Else}
    SetShellVarContext current
  ${EndIf}
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

!macro MULTIUSER_UNINIT
  Call un.TabbyMultiUserInit
!macroend
