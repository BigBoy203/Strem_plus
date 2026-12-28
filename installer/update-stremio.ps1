# update-stremio.ps1 - copies Stremio Enhanced's in-app updates into the copy the Strem+ button opens.
# Only used when that copy wasn't put there by Stremio Enhanced's own installer (the setup downloaded
# it, or it's an unpacked ZIP): in-app updates install into the normal folder instead. The Strem+ button
# runs this just before it opens Stremio (before-launch.json). Logs to update-stremio.log here. ASCII only.
param([Parameter(Mandatory)][string]$App)
$normal = Join-Path $env:LOCALAPPDATA 'Programs\stremio-enhanced'
$home2  = Split-Path $App
function Log($m) { "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $m" | Add-Content -LiteralPath (Join-Path $PSScriptRoot 'update-stremio.log') }

if (Get-Process 'Stremio Enhanced' -ErrorAction SilentlyContinue) { exit }   # files in use: next time
if (-not (Test-Path -LiteralPath "$normal\Stremio Enhanced.exe") -or $normal -eq $home2) { exit }
try {
    $new = [version](Get-Item -LiteralPath "$normal\Stremio Enhanced.exe").VersionInfo.FileVersion
    $cur = [version](Get-Item -LiteralPath $App).VersionInfo.FileVersion
    if ($new -gt $cur) {
        Log "Stremio Enhanced $new found (this copy is $cur): copying it over."
        robocopy $normal $home2 /E /XF 'Uninstall Stremio Enhanced.exe' /NFL /NDL /NJH /NJS /NP /R:2 /W:1 | Out-Null
        if ($LASTEXITCODE -ge 8) { Log "Copying failed (robocopy $LASTEXITCODE)."; exit }
        # DLLs the new version dropped: an old graphics DLL next to a new exe can crash it.
        Get-ChildItem -LiteralPath $home2 -File -Filter '*.dll' | Where-Object { -not (Test-Path -LiteralPath (Join-Path $normal $_.Name)) } | Remove-Item -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath (Join-Path $home2 'resources\app.asar.orig') -Force -ErrorAction SilentlyContinue   # the F11 patch's backup of the old version
        Log "Updated to $new."
    }
} catch { Log "Update check failed: $($_.Exception.Message)" }
