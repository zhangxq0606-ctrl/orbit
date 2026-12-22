; NSIS installer hooks (bundle > windows > nsis > installerHooks in tauri.windows.conf.json)
; Wait for orbit.exe file locks and Restart Manager / antivirus handles to clear
; right after the user closes the app before an overwrite upgrade, avoiding spurious lock prompts.

!macro NSIS_HOOK_PREINSTALL
  Push $0
  Push $1
  Push $2
  Push $3
  Push $R5
  Push $R6
  Push $R7
  Push $R8
  Push $R9

  StrCpy $R9 0
  StrCpy $R7 0
  StrCpy $R5 40
  ${If} $UpdateMode = 1
    StrCpy $R5 80
  ${EndIf}

  orbit_wait_poll:
    IfFileExists "$INSTDIR\${MAINBINARYNAME}.exe" 0 orbit_wait_done

    ClearErrors
    FileOpen $R8 "$INSTDIR\${MAINBINARYNAME}.exe" a
    IfErrors orbit_wait_locked
    FileClose $R8
    StrCpy $R7 0

    !insertmacro RestartManager_StartSession $R6
    ${If} $R6 == ""
      Goto orbit_wait_done
    ${EndIf}

    !insertmacro RestartManager_RegisterFile $R6 "$INSTDIR\${MAINBINARYNAME}.exe"
    ${If} $0 <> 0
      !insertmacro RestartManager_EndSession $R6
      Goto orbit_wait_done
    ${EndIf}

    System::Call 'RSTRTMGR::RmGetList(i R6, *i .r1, *i .r2, p 0, *i .r3) i .r0'
    Push $0
    !insertmacro RestartManager_EndSession $R6
    Pop $0

    ; Only ERROR_MORE_DATA (234) means processes still hold the file; exit polling otherwise.
    ${If} $0 <> 234
      Goto orbit_wait_done
    ${EndIf}
    Goto orbit_wait_next

  orbit_wait_locked:
    IntOp $R7 $R7 + 1
    ${If} $UpdateMode <> 1
    ${AndIf} $R7 >= 20
      Goto orbit_wait_done
    ${EndIf}

  orbit_wait_next:
    ${If} $R9 = 0
      DetailPrint "Waiting for ${PRODUCTNAME} to close..."
    ${EndIf}
    IntOp $R9 $R9 + 1
    ${If} $R9 >= $R5
      Goto orbit_wait_done
    ${EndIf}
    Sleep 250
    Goto orbit_wait_poll

  orbit_wait_done:
  Pop $R9
  Pop $R8
  Pop $R7
  Pop $R6
  Pop $R5
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend
