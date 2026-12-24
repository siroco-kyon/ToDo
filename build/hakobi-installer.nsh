!macro customInstall
  ; Kept shortcuts with the same filename retain the old AppUserModelID on upgrade.
  ; Refresh only existing links, preserving their paths and user deletion choices.
  ${if} ${FileExists} "$newStartMenuLink"
    WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
  ${endif}
  ${if} ${FileExists} "$newDesktopLink"
    WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
  ${endif}
  System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
!macroend

!ifndef HAKOBI_RUN_KEY
  !define HAKOBI_RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"
!endif
!ifndef HAKOBI_RUN_APPROVED_KEY
  !define HAKOBI_RUN_APPROVED_KEY "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"
!endif

!macro customUnInstall
  ; The app registers itself here when a member turns on starting with Windows.
  ; An upgrade also runs the old uninstaller, which must leave that choice alone.
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "${HAKOBI_RUN_KEY}" "${APP_ID}"
    DeleteRegValue HKCU "${HAKOBI_RUN_APPROVED_KEY}" "${APP_ID}"
  ${endif}
!macroend
