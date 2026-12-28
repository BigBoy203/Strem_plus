' strem-plus-msg.vbs: a message box for the Strem+ helper, which runs with no window and can't show
' one itself. Always on top. Arguments: ask|warn, title, text (\n = a new line).
' Exit code: 6 = Yes, 7 = No, 1 = OK.
Option Explicit
Dim flags
If LCase(WScript.Arguments(0)) = "ask" Then flags = vbYesNo + vbExclamation Else flags = vbOKOnly + vbExclamation
WScript.Quit MsgBox(Replace(WScript.Arguments(2), "\n", vbCrLf), flags + vbSystemModal, WScript.Arguments(1))
