!macro customInstall
  WriteRegStr SHCTX "Software\Classes\mcworld-launcher" "" "URL:MC World Launcher"
  WriteRegStr SHCTX "Software\Classes\mcworld-launcher" "URL Protocol" ""
  WriteRegStr SHCTX "Software\Classes\mcworld-launcher\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
!macroend

!macro customUnInstall
  DeleteRegKey SHCTX "Software\Classes\mcworld-launcher"
!macroend
