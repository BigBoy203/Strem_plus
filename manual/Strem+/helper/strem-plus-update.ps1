# strem-plus-update.ps1: is there a newer Strem+, and getting it. Used by the helper (update.mjs) and by
# the setup window, which only loads the functions.
#   -Do check   prints {"latest":"1.1.0"}, or {"latest":""} when nothing has been published yet
#   -Do run     downloads the newest release, checks it, and opens its setup window, which installs it
#               with the choices made before (window.ps1 -Update)
# Releases are on the public GitHub repo, with the setup as one ZIP. This version is
# in version.json, and "updates": false there keeps all of this asleep. Keep this file ASCII (PowerShell 5.1).
param([ValidateSet('', 'check', 'run')][string]$Do = '')
$StremPlusReleases = 'https://api.github.com/repos/BigBoy203/Strem_plus/releases/latest'
if ("$env:STREMPLUS_TEST_RELEASES" -like 'http://127.0.0.1:*') { $StremPlusReleases = $env:STREMPLUS_TEST_RELEASES }   # tests only

function Get-LatestStremPlus {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    try { $r = (Invoke-WebRequest $StremPlusReleases -UseBasicParsing -TimeoutSec 20 -Headers @{ 'User-Agent' = 'strem-plus' }).Content | ConvertFrom-Json }
    catch {
        if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 404) { return $null }   # nothing published yet
        throw "Couldn't reach GitHub to look for updates."
    }
    if ("$($r.tag_name)" -notmatch '^v?(\d+\.\d+\.\d+)$') { throw "The newest release has no version number." }
    $v = $Matches[1]; $a = @($r.assets | Where-Object { $_.name -like '*.zip' })[0]
    if (-not $a -or "$($a.digest)" -notmatch '^sha256:[0-9a-f]{64}$') { throw "Strem+ $v can't be downloaded yet. Try again later." }
    [pscustomobject]@{ Version = $v; Url = $a.browser_download_url; Sha = $a.digest.Substring(7) }
}
# Downloads and unpacks the newest release into a temporary folder. Returns its installer\window.ps1.
function Get-StremPlusUpdate {
    $new = Get-LatestStremPlus; if (-not $new) { throw 'No updates have been published yet.' }
    $dir = "$env:TEMP\strem-plus-update"
    Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $dir) { $dir = "$dir-$([Guid]::NewGuid().ToString('N').Substring(0, 6))" }   # still in use by the last one
    [void][IO.Directory]::CreateDirectory("$dir\files"); $zip = "$dir\update.zip"
    $ProgressPreference = 'SilentlyContinue'   # its progress bar makes the download many times slower
    try { Invoke-WebRequest $new.Url -UseBasicParsing -OutFile $zip -TimeoutSec 900 -Headers @{ 'User-Agent' = 'strem-plus' } } catch { throw "The update couldn't be downloaded. Check your internet connection and try again." }
    if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $new.Sha) { Remove-Item -LiteralPath $zip -Force; throw "The update didn't download properly, so nothing was changed. Try again." }
    & "$env:SystemRoot\System32\tar.exe" -xf $zip -C "$dir\files"
    if ($LASTEXITCODE) { throw "The update couldn't be unpacked, so nothing was changed." }
    Remove-Item -LiteralPath $zip -Force
    $w = @(Get-ChildItem -LiteralPath "$dir\files" -Recurse -Filter 'window.ps1' -File | Where-Object { $_.Directory.Name -eq 'installer' })[0]
    if (-not $w) { throw "The update has no setup in it, so nothing was changed." }
    $w.FullName
}
function Start-StremPlusUpdate {
    $w = Get-StremPlusUpdate
    # Its own process: this helper is stopped and replaced while it installs.
    $p = New-Object Diagnostics.ProcessStartInfo 'powershell.exe', "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$w`" -Update"
    $p.UseShellExecute = $false; $p.CreateNoWindow = $true; $p.WorkingDirectory = $env:TEMP
    [void][Diagnostics.Process]::Start($p)
}
if ($Do) {
    $ErrorActionPreference = 'Stop'
    try {
        if ($Do -eq 'check') { $n = Get-LatestStremPlus; @{ latest = "$($n.Version)" } | ConvertTo-Json -Compress }
        else { Start-StremPlusUpdate; '{"started":true}' }
    } catch { @{ error = $_.Exception.Message } | ConvertTo-Json -Compress }
}
