# uninstall.ps1 - removes Strem+ (started by "Uninstall Strem+.cmd", from a copy in %TEMP%). ASCII only.
# Only removes what the setup put there: the folders below, its shortcuts and its plugins. Stremio
# Enhanced, Stremio Service and downloaded videos stay.
param([Parameter(Mandatory)][string]$Dir, [switch]$Yes)
$ErrorActionPreference = 'Stop'
$Dir = [IO.Path]::GetFullPath($Dir).TrimEnd('\'); $sandbox = $env:STREMPLUS_SANDBOX
Add-Type -AssemblyName PresentationFramework
function Say($t, $b = 'OK', $i = 'Information') { if ($Yes) { Write-Host $t; return 'Yes' }; [Windows.MessageBox]::Show($t, 'Strem+', $b, $i) }
if ((Split-Path $Dir -Leaf) -ne 'Strem+' -or -not (Test-Path -LiteralPath "$Dir\install.json")) { [void](Say "This doesn't look like a Strem+ folder, so nothing was removed:`n$Dir" 'OK' 'Warning'); exit 1 }
if ((Say "Remove Strem+ from this PC?`n`nIts folder, shortcuts and plugins go, and its list of downloads.`nStremio Enhanced and the videos you downloaded stay." 'YesNo' 'Question') -ne 'Yes') { exit }
$info = [IO.File]::ReadAllText("$Dir\install.json") | ConvertFrom-Json
if (-not $sandbox) {
    $all = @(Get-CimInstance Win32_Process -Filter "Name='wscript.exe' OR Name='node.exe'")
    $ours = @($all | Where-Object { "$($_.CommandLine)" -like "*$Dir\*" }); $ids = @($ours | ForEach-Object { $_.ProcessId })
    $ours += @($all | Where-Object { $ids -contains $_.ParentProcessId })
    $tray = Get-NetTCPConnection -LocalPort 48757 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    $lnk = "$([Environment]::GetFolderPath('Startup'))\Strem+ tray.lnk"
    if ($tray -and (Test-Path -LiteralPath $lnk) -and "$((New-Object -ComObject WScript.Shell).CreateShortcut($lnk).Arguments)" -like "*$Dir\*") { $ours += @($all | Where-Object { $_.ProcessId -eq $tray.OwningProcess -and $_.Name -eq 'node.exe' }) }
    foreach ($p in ($ours | Sort-Object Name -Descending)) { taskkill.exe /PID $p.ProcessId /T /F 2>$null | Out-Null }
    Start-Sleep 1
}
$desk = $(if ($sandbox) { "$env:USERPROFILE\Desktop" } else { [Environment]::GetFolderPath('Desktop') })
$menu = $(if ($sandbox) { "$env:APPDATA\Microsoft\Windows\Start Menu\Programs" } else { [Environment]::GetFolderPath('Programs') })
foreach ($l in "$desk\Strem+.lnk", "$menu\Strem+.lnk", "$menu\Startup\Strem+ tray.lnk") {
    if ((Test-Path -LiteralPath $l) -and "$((New-Object -ComObject WScript.Shell).CreateShortcut($l).Arguments)" -like "*$Dir\*") { Remove-Item -LiteralPath $l -Force }
}
foreach ($p in @($info.plugins)) { if ("$p" -match '^[\w.-]+\.plugin\.js$') { Remove-Item -LiteralPath "$env:APPDATA\stremio-enhanced\plugins\$p" -Force -ErrorAction SilentlyContinue } }
foreach ($f in 'helper', 'tray', 'ffmpeg', 'node', '_setup', 'install.json', 'uninstall.ps1', 'Uninstall Strem+.cmd') { Remove-Item -LiteralPath "$Dir\$f" -Recurse -Force -ErrorAction SilentlyContinue }
$left = @(Get-ChildItem -LiteralPath $Dir -Force -ErrorAction SilentlyContinue)
if (-not $left.Count) { Remove-Item -LiteralPath $Dir -Force -ErrorAction SilentlyContinue }
[void](Say $(if (Test-Path -LiteralPath $Dir) { "Strem+ is removed. Some files are still in:`n$Dir" } else { 'Strem+ is removed.' }))
