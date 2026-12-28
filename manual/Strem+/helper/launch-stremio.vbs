' launch-stremio.vbs: what the "Strem+" shortcut runs (made in DownloadAhead's "Strem+ desktop
' shortcut" window). It asks the Strem+ helper to run a session: VPN on, open Stremio, finish
' downloads, VPN off (see vpn.mjs; whether the VPN is used is a setting there). If the helper isn't
' running, it starts it first. The argument "novpn" (older green shortcuts) skips the VPN steps.
Option Explicit
Dim fso, shell, here, http, tries, ok, body
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
here = fso.GetParentFolderName(WScript.ScriptFullName)
body = "{}"
If WScript.Arguments.Count > 0 Then
  If LCase(WScript.Arguments(0)) = "novpn" Then body = "{""vpn"":false}"
End If

Function Ask()
  On Error Resume Next
  Set http = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  http.setTimeouts 2000, 2000, 5000, 5000
  http.open "POST", "http://127.0.0.1:48760/vpn/launch", False
  http.setRequestHeader "x-strem-plus", "button"
  http.setRequestHeader "content-type", "text/plain"
  http.send body
  Ask = (Err.Number = 0 And http.status = 200)
  On Error GoTo 0
End Function

ok = Ask()
If Not ok Then
  ' Start the helper (no window) and try again for up to 20 s.
  shell.Run "wscript.exe """ & here & "\start-hidden.vbs""", 0, False
  For tries = 1 To 10
    WScript.Sleep 2000
    If Ask() Then
      ok = True
      Exit For
    End If
  Next
End If
' Make Stremio fullscreen once its window is up (see fullscreen-stremio.ps1; it checks the setting).
If ok Then shell.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & here & "\fullscreen-stremio.ps1""", 0, False
If Not ok Then MsgBox "The Strem+ helper didn't start, so Stremio wasn't opened." & vbCrLf & "Run start-hidden.vbs in " & here & " and try again.", vbExclamation, "Strem+"
