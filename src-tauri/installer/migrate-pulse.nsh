!define LEGACY_PULSE_UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\Pulse"

; Run after the new executable and shortcuts are in place. /UPDATE keeps the
; shared com.pulse.client WebView profile and the application's registered ID.
!macro NSIS_HOOK_POSTINSTALL
  Push $R0
  Push $R1
  Push $R2
  ReadRegStr $R0 HKCU "Software\pulse\Pulse" ""
  ReadRegStr $R1 HKCU "${LEGACY_PULSE_UNINSTALL}" "UninstallString"
  ReadRegStr $R2 HKCU "${LEGACY_PULSE_UNINSTALL}" "MainBinaryName"
  ${If} $R0 != ""
  ${AndIf} $R0 != $INSTDIR
  ${AndIf} $R2 == "pulse.exe"
  ${AndIf} $R1 == '$\"$R0\uninstall.exe$\"'
  ${AndIf} ${FileExists} "$R0\pulse.exe"
  ${AndIf} ${FileExists} "$R0\uninstall.exe"
    DetailPrint "Replacing the previous Pulse installation and keeping its app data"
    ClearErrors
    ExecWait '"$R0\uninstall.exe" /S /UPDATE _?=$R0' $R2
    ${IfNot} ${Errors}
    ${AndIf} $R2 == 0
    ${AndIfNot} ${FileExists} "$R0\pulse.exe"
      Delete "$R0\uninstall.exe"
      RMDir "$R0"
      !insertmacro IsShortcutTarget "$SMPROGRAMS\Pulse.lnk" "$R0\pulse.exe"
      Pop $R1
      ${If} $R1 == 1
        Delete "$SMPROGRAMS\Pulse.lnk"
      ${EndIf}
      !insertmacro IsShortcutTarget "$DESKTOP\Pulse.lnk" "$R0\pulse.exe"
      Pop $R1
      ${If} $R1 == 1
        Delete "$DESKTOP\Pulse.lnk"
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Pop $R2
  Pop $R1
  Pop $R0
!macroend
