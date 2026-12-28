' start-hidden.vbs — launches stremio-rpc with no console window.
' Resolves the repo root from this script's own location (scripts\..) so the
' shortcut works regardless of the current working directory.

' Uses the Node.js the installer put next to this folder (..\node), or else the one on the PC.

Dim fso, shell, scriptDir, repoRoot, node
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
repoRoot = fso.GetParentFolderName(scriptDir)

shell.CurrentDirectory = repoRoot
node = fso.BuildPath(fso.GetParentFolderName(repoRoot), "node\node.exe")
If fso.FileExists(node) Then node = """" & node & """" Else node = "node"

' 0 = hidden window, False = do not wait for the process to exit.
shell.Run node & " src\index.js", 0, False
