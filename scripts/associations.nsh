; Register an Open With candidate without replacing user or system defaults.
!macro customPageAfterChangeDir
  !include nsDialogs.nsh
  Var typilexOption
  Var typilexCheck
  Page custom typilexShellPage typilexShellLeave
  Function typilexShellPage
    !insertmacro MUI_HEADER_TEXT "Typilex" "File Explorer / 文件资源管理器"
    nsDialogs::Create 1018
    Pop $0
    StrCmp $0 error 0 +2
    Abort
    ${NSD_CreateCheckbox} 0 12u 100% 32u "Add Open with Typilex to the Markdown context menu.$\r$\n在 Markdown 文件右键菜单中添加“用 Typilex 打开”。"
    Pop $typilexCheck
    ${If} $typilexOption == 1
      ${NSD_Check} $typilexCheck
    ${EndIf}
    nsDialogs::Show
  FunctionEnd
  Function typilexShellLeave
    ${NSD_GetState} $typilexCheck $typilexOption
  FunctionEnd
!macroend

!macro typilexAddVerb suffix
  WriteRegStr SHELL_CONTEXT "Software\Classes\SystemFileAssociations\${suffix}\shell\Typilex" "" "Open with Typilex"
  WriteRegStr SHELL_CONTEXT "Software\Classes\SystemFileAssociations\${suffix}\shell\Typilex" "Icon" '"$appExe",0'
  WriteRegStr SHELL_CONTEXT "Software\Classes\SystemFileAssociations\${suffix}\shell\Typilex\command" "" '"$appExe" "%1"'
!macroend

!macro customInstall
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/TypilexContextMenu" $1
  IfErrors +2
  StrCpy $typilexOption 1
  ClearErrors
  ${If} $typilexOption == 1
    !insertmacro typilexAddVerb ".md"
    !insertmacro typilexAddVerb ".markdown"
  ${EndIf}
  WriteRegStr SHELL_CONTEXT "Software\Classes\Typilex.Markdown" "" "Markdown"
  WriteRegStr SHELL_CONTEXT "Software\Classes\Typilex.Markdown\DefaultIcon" "" '"$appExe",0'
  WriteRegStr SHELL_CONTEXT "Software\Classes\Typilex.Markdown\shell\open\command" "" '"$appExe" "%1"'
  WriteRegNone SHELL_CONTEXT "Software\Classes\.md\OpenWithProgids" "Typilex.Markdown"
  WriteRegNone SHELL_CONTEXT "Software\Classes\.markdown\OpenWithProgids" "Typilex.Markdown"
  WriteRegStr SHELL_CONTEXT "Software\Typilex\Capabilities" "ApplicationName" "Typilex"
  WriteRegStr SHELL_CONTEXT "Software\Typilex\Capabilities" "ApplicationDescription" "Markdown editor"
  WriteRegStr SHELL_CONTEXT "Software\Typilex\Capabilities\FileAssociations" ".md" "Typilex.Markdown"
  WriteRegStr SHELL_CONTEXT "Software\Typilex\Capabilities\FileAssociations" ".markdown" "Typilex.Markdown"
  WriteRegStr SHELL_CONTEXT "Software\RegisteredApplications" "Typilex" "Software\Typilex\Capabilities"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro customUnInstall
  ReadRegStr $0 SHELL_CONTEXT "Software\Classes\Typilex.Markdown\shell\open\command" ""
  StrCmp $0 '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"' 0 associations_done
  DeleteRegValue SHELL_CONTEXT "Software\Classes\.md\OpenWithProgids" "Typilex.Markdown"
  DeleteRegValue SHELL_CONTEXT "Software\Classes\.markdown\OpenWithProgids" "Typilex.Markdown"
  DeleteRegKey SHELL_CONTEXT "Software\Classes\Typilex.Markdown"
  DeleteRegKey SHELL_CONTEXT "Software\Classes\SystemFileAssociations\.md\shell\Typilex"
  DeleteRegKey SHELL_CONTEXT "Software\Classes\SystemFileAssociations\.markdown\shell\Typilex"
  DeleteRegValue SHELL_CONTEXT "Software\RegisteredApplications" "Typilex"
  DeleteRegKey SHELL_CONTEXT "Software\Typilex\Capabilities"
  DeleteRegKey /ifempty SHELL_CONTEXT "Software\Typilex"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  associations_done:
!macroend
