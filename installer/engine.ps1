# engine.ps1 - what the Strem+ setup window does, without the window (window.ps1 loads this file).
# Keep it ASCII (PowerShell 5.1). Nothing here needs administrator rights.
#
# Layout it creates, all in one folder called Strem+ next to the Stremio Enhanced folder, never inside
# it (see Get-PlusFolder). A new PC gets Stremio\Stremio_Enhanced and Stremio\Strem+ in the user folder:
#   Strem+\helper   downloads, the Strem+ button        Strem+\ffmpeg   sound fix, converting
#   Strem+\tray     the icon by the clock, Discord      Strem+\node     Node.js (only if the PC has none)
#   Strem+\install.json, uninstall.ps1, "Uninstall Strem+.cmd"
# Outside it, because Windows or Stremio only look there: the plugins (%APPDATA%\stremio-enhanced),
# Stremio Service (%LOCALAPPDATA%\Programs), and the shortcuts.
#
# Sandbox (sandbox.ps1): with STREMPLUS_SANDBOX set to a folder, every place below is inside that
# folder, no program is started or stopped, and the real PC is not looked at.
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.Net.Http

$Repo    = Split-Path -Parent $PSScriptRoot
$Files   = "$Repo\manual"   # everything that gets installed: manual\Strem+ and manual\plugins
$Sandbox = $env:STREMPLUS_SANDBOX
. "$Files\Strem+\helper\strem-plus-update.ps1"   # looking for a newer version, and getting it
$about = [IO.File]::ReadAllText("$Files\Strem+\helper\version.json") | ConvertFrom-Json; $Version = $about.version; $UpdatesOn = $about.updates -eq $true
$SeExe   = 'Stremio Enhanced.exe'
$Arch    = $(if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' })

function Get-Place([string]$what) {
    switch ($what) {
        'Desktop'   { if ($Sandbox) { "$env:USERPROFILE\Desktop" } else { [Environment]::GetFolderPath('Desktop') } }
        'StartMenu' { if ($Sandbox) { "$env:APPDATA\Microsoft\Windows\Start Menu\Programs" } else { [Environment]::GetFolderPath('Programs') } }
        'Startup'   { "$(Get-Place StartMenu)\Startup" }
        'PF'        { if ($Sandbox) { "$Sandbox\Program Files" } else { $env:ProgramFiles } }
        'PF86'      { if ($Sandbox) { "$Sandbox\Program Files (x86)" } else { ${env:ProgramFiles(x86)} } }
        'Data'      { "$env:APPDATA\stremio-enhanced" }
        'Service'   { "$env:LOCALAPPDATA\Programs\StremioService" }
        'NewStremio' { "$env:USERPROFILE\Stremio\Stremio_Enhanced" }
        'Videos'    { if ($Sandbox) { "$env:USERPROFILE\Videos" } else { [Environment]::GetFolderPath('MyVideos') } }
    }
}

# ------------------------------------------------------------------ looking around
# The folder Stremio Enhanced.exe is in, for a folder or file someone picked ($null if it isn't there).
function Resolve-Stremio([string]$path) {
    $path = "$path".Trim().Trim('"').TrimEnd('\')
    if (-not $path) { return $null }
    if ($path -like '*.exe') { $path = Split-Path $path }
    foreach ($d in @($path, "$path\Stremio_Enhanced", "$path\stremio-enhanced", "$path\Stremio Enhanced")) {
        if (Test-Path -LiteralPath "$d\$SeExe" -PathType Leaf) { return $d }
    }
    $null
}
function Get-LinkTarget([string]$lnk) {
    if (-not (Test-Path -LiteralPath $lnk)) { return $null }
    try { $s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk); [pscustomobject]@{ Target = $s.TargetPath; Arguments = $s.Arguments } } catch { $null }
}
function Find-Stremio {
    $try = @()
    if (-not $Sandbox) {
        $try += @(Get-Process 'Stremio Enhanced' -ErrorAction SilentlyContinue | Select-Object -First 1 | ForEach-Object { $_.Path })
    }
    foreach ($p in @("$(Get-Place StartMenu)\Stremio Enhanced.lnk", "$(Get-Place Desktop)\Stremio Enhanced.lnk")) { $l = Get-LinkTarget $p; if ($l) { $try += $l.Target } }
    $try += "$env:LOCALAPPDATA\Programs\stremio-enhanced", "$(Get-Place PF)\Stremio Enhanced", (Get-Place NewStremio), "$env:USERPROFILE\Stremio Enhanced"
    if ($Sandbox) { $try += "$Sandbox\D\stremio-enhanced" }
    else {
        foreach ($d in [IO.DriveInfo]::GetDrives()) { if ($d.DriveType -eq 'Fixed' -and $d.IsReady) { $try += "$($d.Name)Stremio", "$($d.Name)stremio-enhanced", "$($d.Name)Stremio Enhanced" } }
    }
    foreach ($t in $try) { $d = Resolve-Stremio $t; if ($d) { return $d } }
    $null
}
# Installed by Stremio Enhanced's own installer? Its updates delete everything in this folder.
function Test-Managed([string]$dir) { [bool]($dir -and (Test-Path -LiteralPath "$dir\Uninstall Stremio Enhanced.exe")) }
function Test-Inside([string]$path, [string]$dir) { [bool]($dir -and ("$($path.TrimEnd('\'))\").StartsWith("$($dir.TrimEnd('\'))\", [StringComparison]::OrdinalIgnoreCase)) }
function Get-SafeFolder { "$env:LOCALAPPDATA\Programs\Strem+" }
# Where Strem+ goes unless someone picks another place: next to Stremio Enhanced, so nothing that
# happens to that folder (an update, a reinstall, deleting it) can take Strem+ along.
function Get-PlusFolder([string]$se) {
    if (-not $se) { return '' }
    $up = Split-Path $se
    if (-not $up -or (Test-Inside $se (Get-Place PF)) -or (Test-Inside $se (Get-Place PF86))) { return (Get-SafeFolder) }   # no room next to it without administrator rights
    "$($up.TrimEnd('\'))\Strem+"
}

# Where downloaded videos go unless someone picks another place: Stremio\Downloads. In the Stremio folder
# Strem+ is in, or else one on the same drive (another drive than Windows') or in the user folder.
function Get-DownloadsFolder([string]$plus, [string]$se) {
    $home2 = $env:USERPROFILE; $d = "$home2\Stremio\Downloads"
    if ($plus -match '^(.*\\Stremio)\\[^\\]+$') { $d = "$($Matches[1])\Downloads" }
    elseif ($Sandbox) { if (Test-Inside $plus "$Sandbox\D") { $d = "$Sandbox\D\Stremio\Downloads" } }
    elseif ($plus -match '^([A-Za-z]:)\\' -and $Matches[1] -ne $home2.Substring(0, 2)) { $d = "$($Matches[1])\Stremio\Downloads" }
    if ((Test-Inside $d $se) -or (Test-Inside $d $plus)) { return "$(Get-Place Videos)\Strem+ Downloads" }   # Stremio Enhanced itself is in a folder called Stremio
    $d
}

# The plugins the setup offers: File, Name, Text. One that isn't named here is offered with its own
# description, so adding a plugin only means putting it in manual\plugins.
function Get-Plugins {
    $about = [ordered]@{
        'download-ahead.plugin.js'        = 'Download episodes ahead and watch them with no buffering. Adds the Downloads page.'
        'ai-upscale-badge.plugin.js'      = 'Shows the quality, HDR, sound and seeders on every stream.'
        'torrent-stats.plugin.js'         = 'Live speeds and peers while you watch. Press Ctrl+I in the player.'
        'tidb.plugin.js'                  = 'Skips intros, recaps and credits. Made by TheIntroDB. It shares anonymous usage, which you can turn off in its settings.'
    }
    $there = @(Get-ChildItem -LiteralPath "$Files\plugins" -Filter '*.plugin.js' -File | ForEach-Object { $_.Name })
    foreach ($n in @($about.Keys | Where-Object { $there -contains $_ }) + @($there | Where-Object { -not $about.Contains($_) })) {
        $t = [IO.File]::ReadAllText("$Files\plugins\$n")
        [pscustomobject]@{ File = $n; Name = $(if ($t -match '@name\s+(\S.*)') { $Matches[1].Trim() } else { $n }); Text = $(if ($about.Contains($n)) { $about[$n] } elseif ($t -match '@description\s+(\S.*)') { $Matches[1].Trim() }) }
    }
}
$Downloader = 'download-ahead.plugin.js'   # the plugin the Downloads page comes from

# The VPN apps the helper can switch on and off (the same files vpn.mjs looks for).
function Get-Vpns {
    $pf = Get-Place PF; $pf86 = Get-Place PF86
    @(
        @{ id = 'nordvpn';    name = 'NordVPN';                 url = 'https://nordvpn.com/download/windows/'; files = @("$pf\NordVPN\NordVPN.exe") }
        @{ id = 'mullvad';    name = 'Mullvad';                 url = 'https://mullvad.net/en/download/vpn/windows'; files = @("$pf\Mullvad VPN\resources\mullvad.exe") }
        @{ id = 'pia';        name = 'Private Internet Access'; url = 'https://www.privateinternetaccess.com/download'; files = @("$pf\Private Internet Access\piactl.exe") }
        @{ id = 'windscribe'; name = 'Windscribe';              url = 'https://windscribe.com/download'; files = @("$pf\Windscribe\windscribe-cli.exe") }
        @{ id = 'expressvpn'; name = 'ExpressVPN';              url = 'https://www.expressvpn.com/vpn-download/vpn-windows'; files = @("$pf\ExpressVPN\expressvpnctl.exe", "$pf86\ExpressVPN\expressvpnctl.exe", "$pf\ExpressVPN\services\expressvpnctl.exe") }
    ) | ForEach-Object { [pscustomobject]@{ Id = $_.id; Name = $_.name; Url = $_.url; Found = [bool]($_.files | Where-Object { Test-Path -LiteralPath $_ }) } }
}

# Is another VPN app on this PC: one Strem+ can see, but not switch on and off?
function Test-OtherVpn {
    $names = '^(Proton( ?VPN)?|Surfshark|CyberGhost.*|IPVanish.*|PureVPN.*|TunnelBear|TorGuard|hide\.me.*|IVPN.*|AirVPN|Eddie.*|PrivadoVPN|VyprVPN|Mozilla VPN|WireGuard|OpenVPN.*|ExpressVPN)$'
    [bool]@(Get-ChildItem -LiteralPath (Get-Place PF), (Get-Place PF86) -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -match $names })
}
# An earlier Strem+ that isn't in $dir (two would fight over the same port). Returns its folder, or $null.
function Find-OtherInstall([string]$dir) {
    $found = @()
    foreach ($n in 'Strem+ tray.lnk', 'Strem+.lnk', 'stremio-rpc.lnk', 'Stremio Helper.lnk', 'Strem+ Helper.lnk') { $l = Get-LinkTarget "$(Get-Place Startup)\$n"; if ($l) { $found += $l.Arguments } }
    if (-not $Sandbox) {
        foreach ($c in @(Get-NetTCPConnection -LocalPort 48760 -State Listen -ErrorAction SilentlyContinue)) {
            $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)"
            if ($p) { $found += (Get-CimInstance Win32_Process -Filter "ProcessId=$($p.ParentProcessId)").CommandLine }
        }
    }
    foreach ($f in $found) {
        if ("$f" -match '"?([A-Za-z]:\\[^"]+?\.(vbs|ps1|mjs))"?') {
            $file = $Matches[1]
            if ((Test-Path -LiteralPath $file) -and -not (Test-Inside $file $dir)) { return (Split-Path $file) }
        }
    }
    $null
}
function Get-OtherText([string]$other) {
    if ($other -like '*strem-plus-helper*') { return "The older Strem+ is still on this PC, in $other. Remove it first: the page you downloaded this from says how, under 'Coming from the older Strem+'." }
    "Strem+ is already set up on this PC, in $other. Remove that one first, or choose the Strem+ folder it's in."
}
# The Strem+ this setup made before, wherever it is ($null if there's none). Its own shortcuts say where;
# without them, the usual places. Needed because an in-app update adds a second Stremio Enhanced in the
# normal place, so starting from Stremio Enhanced can lead to the wrong folder.
function Find-StremPlus([string]$se) {
    $try = @()
    foreach ($p in "$(Get-Place Startup)\Strem+ tray.lnk", "$(Get-Place Desktop)\Strem+.lnk", "$(Get-Place StartMenu)\Strem+.lnk") {
        $l = Get-LinkTarget $p; if ($l -and "$($l.Arguments)" -match '"([A-Za-z]:\\[^"]*\\Strem\+)\\(helper|tray)\\') { $try += $Matches[1] }
    }
    if ($se) { $try += (Get-PlusFolder $se), "$se\Strem+" }
    $try += (Get-PlusFolder (Get-Place NewStremio)), "$env:USERPROFILE\Stremio Enhanced\Strem+", (Get-SafeFolder)
    foreach ($d in $try) { if ((Read-Install $d).stremio) { return $d } }
    $null
}
function Read-Install([string]$dir) { $f = "$dir\install.json"; if (Test-Path -LiteralPath $f) { try { [IO.File]::ReadAllText($f) | ConvertFrom-Json } catch { $null } } }

# Is the Discord status on in the Strem+ in $dir? It can be switched in Stremio too, so the helper's own file says.
function Test-DiscordOn([string]$dir) { try { ([IO.File]::ReadAllText("$dir\helper\downloads.json") | ConvertFrom-Json).vpnSetup.debugPort -ne $false } catch { $true } }

# Node.js 22 or newer with npm: @{ exe; npm }, or $null.
function Find-Node([string]$dir) {
    $list = @("$dir\node\node.exe")
    foreach ($c in @(Get-Command node.exe -All -ErrorAction SilentlyContinue)) { $list += $c.Source }
    foreach ($exe in $list) {
        if (-not (Test-Path -LiteralPath $exe)) { continue }
        $npm = "$(Split-Path $exe)\node_modules\npm\bin\npm-cli.js"
        if (-not (Test-Path -LiteralPath $npm)) { continue }
        try { $v = & $exe --version } catch { continue }
        if ("$v" -match '^v(\d+)\.' -and [int]$Matches[1] -ge 22) { return @{ exe = $exe; npm = $npm; version = "$v" } }
    }
    $null
}
# Can files be made here (without administrator rights)? Leaves nothing behind.
function Test-Writable([string]$dir) {
    $made = $null; $d = $dir
    while ($d -and -not (Test-Path -LiteralPath $d)) { $made = $d; $d = Split-Path $d }
    if (-not $d) { return $false }
    try {
        if ($made) { [void][IO.Directory]::CreateDirectory($made); [IO.Directory]::Delete($made) }
        else { $f = "$dir\strem-plus-test.tmp"; [IO.File]::WriteAllText($f, ''); [IO.File]::Delete($f) }
        $true
    } catch { $false }
}
# What's wrong with these choices, in plain words ($null = nothing).
function Test-Choices($c) {
    foreach ($p in @($c.StremioDir, $c.PlusDir, $c.Downloads)) { if ($p -and "$p" -notmatch '^[A-Za-z]:\\[^<>:"|?*]*$') { return "This isn't a folder on this PC: $p" } }
    if (-not $c.StremioDir) { return 'Choose where Stremio Enhanced is.' }
    if ($c.StremioMode -eq 'use' -and -not (Resolve-Stremio $c.StremioDir)) { return "Stremio Enhanced isn't in $($c.StremioDir)." }
    if ($c.StremioMode -eq 'get' -and -not (Resolve-Stremio $c.StremioDir) -and (Test-Path -LiteralPath $c.StremioDir) -and @(Get-ChildItem -LiteralPath $c.StremioDir -Force | Where-Object { $_.Name -ne 'Strem+' }).Count) { return "There are other files in $($c.StremioDir). Choose an empty or new folder for Stremio Enhanced." }
    if ((Split-Path $c.PlusDir -Leaf) -ne 'Strem+') { return 'The Strem+ folder has to be called Strem+.' }
    if ((Test-Path -LiteralPath $c.PlusDir) -and @(Get-ChildItem -LiteralPath $c.PlusDir -Force).Count -and -not (Test-Path -LiteralPath "$($c.PlusDir)\install.json")) { return "There's already a folder with other files at $($c.PlusDir). Choose another place." }
    foreach ($p in @($c.StremioDir, $c.PlusDir)) { if (($p -ne $c.StremioDir -or $c.StremioMode -eq 'get') -and -not (Test-Writable $p)) { return "Windows won't let this setup make files in $p. Choose a folder that's yours, like one in your user folder." } }
    if ($c.Downloads) {
        if ((Test-Inside $c.Downloads $c.PlusDir) -or (Test-Inside $c.Downloads $c.StremioDir)) { return "Keep your downloaded videos out of the program folders. Choose another folder for them." }
        if (-not (Test-Writable $c.Downloads)) { return "Windows won't let this setup make files in $($c.Downloads)." }
    }
    $null
}

# ------------------------------------------------------------------ downloads
function Get-Web([string]$url) { (Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 30 -Headers @{ 'User-Agent' = 'strem-plus-setup' }).Content }
function Get-Asset([string]$repo, [string]$name) {
    $a = ((Get-Web "https://api.github.com/repos/$repo/releases/latest") | ConvertFrom-Json).assets | Where-Object { $_.name -eq $name } | Select-Object -First 1
    if (-not $a) { throw "$name isn't in the latest release of $repo." }
    if ("$($a.digest)" -notmatch '^sha256:[0-9a-f]{64}$') { throw "$repo doesn't list a checksum for $name." }
    @{ url = $a.browser_download_url; size = [long]$a.size; sha = $a.digest.Substring(7) }
}
# What still has to be downloaded for these choices: Id, Name, From, Size, Url, Sha.
function Get-Needed($c) {
    $need = @()
    if ($c.StremioMode -eq 'get' -and -not (Resolve-Stremio $c.StremioDir)) { $need += 'stremio' }
    if (-not (Test-Path -LiteralPath "$(Get-Place Service)\stremio-runtime.exe") -or -not (Test-Path -LiteralPath "$(Get-Place Service)\server.js")) { $need += 'service' }
    if (-not (Find-Node $c.PlusDir)) { $need += 'node' }
    $mirror = $(if ($Sandbox -and $env:STREMPLUS_MIRROR) { (Get-Web "$env:STREMPLUS_MIRROR/mirror.json") | ConvertFrom-Json })   # tests only
    foreach ($id in $need) {
        $name = @{ stremio = 'Stremio Enhanced'; service = 'Stremio Service'; node = 'Node.js' }[$id]
        if ($mirror) { $a = $mirror.$id }
        elseif ($id -eq 'stremio') { $a = Get-Asset 'REVENGE977/stremio-enhanced' "win-unpacked-$Arch.zip" }
        elseif ($id -eq 'service') { $a = Get-Asset 'Stremio/stremio-service' 'stremio-service-windows.zip' }
        else {
            $base = 'https://nodejs.org/dist/latest-v24.x'
            $sums = Get-Web "$base/SHASUMS256.txt"; if ($sums -is [byte[]]) { $sums = [Text.Encoding]::ASCII.GetString($sums) }
            if ($sums -notmatch "([0-9a-f]{64})\s+(node-v[\d.]+-win-$Arch\.zip)") { throw "Couldn't read Node.js's download list." }
            $a = @{ sha = $Matches[1]; url = "$base/$($Matches[2])"; size = 0 }
            $r = [Net.WebRequest]::Create($a.url); $r.Method = 'HEAD'; $r.UserAgent = 'strem-plus-setup'; $r.Timeout = 30000
            $x = $r.GetResponse(); $a.size = $x.ContentLength; $x.Close()
        }
        [pscustomobject]@{ Id = $id; Name = $name; From = ([Uri]$a.url).Host; Size = [long]$a.size; Url = $a.url; Sha = $a.sha }
    }
}
function Save-Download($item, [string]$file, [scriptblock]$onBytes) {
    for ($try = 1; ; $try++) {
        $client = $null; $out = $null; $sha = [Security.Cryptography.SHA256]::Create()
        try {
            $client = New-Object Net.Http.HttpClient; $client.Timeout = [TimeSpan]::FromMinutes(60)
            $client.DefaultRequestHeaders.Add('User-Agent', 'strem-plus-setup')
            $res = $client.GetAsync($item.Url, [Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
            [void]$res.EnsureSuccessStatusCode()
            $in = $res.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
            $out = [IO.File]::Create($file); $buf = New-Object byte[] 1048576; $done = 0L
            while ($true) {
                $t = $in.ReadAsync($buf, 0, $buf.Length)
                if (-not $t.Wait(60000)) { throw 'the connection stopped answering' }
                $n = $t.Result; if ($n -le 0) { break }
                $out.Write($buf, 0, $n); [void]$sha.TransformBlock($buf, 0, $n, $null, 0); $done += $n
                & $onBytes $done
            }
            [void]$sha.TransformFinalBlock($buf, 0, 0); $out.Close(); $out = $null
            if ($item.Size -and $done -ne $item.Size) { throw 'the download was cut short' }
            if ((($sha.Hash | ForEach-Object { $_.ToString('x2') }) -join '') -ne $item.Sha) { throw "the file doesn't match its official checksum" }
            return
        } catch {
            if ($out) { $out.Close() }
            Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
            if ($try -ge 3) { $e = $_.Exception; while ($e.InnerException) { $e = $e.InnerException }; throw "$($item.Name) couldn't be downloaded: $($e.Message.TrimEnd('.'))." }
            Start-Sleep 2
        } finally { if ($client) { $client.Dispose() } }
    }
}
function Expand-Zip([string]$zip, [string]$to, [int]$strip = 0) {
    [void][IO.Directory]::CreateDirectory($to)
    $ErrorActionPreference = 'Continue'
    $o = & "$env:SystemRoot\System32\tar.exe" -xf $zip -C $to --strip-components $strip 2>&1
    if ($LASTEXITCODE) { throw "Couldn't unpack $(Split-Path $zip -Leaf): $("$o".Trim())" }
}

# ------------------------------------------------------------------ installing
function Copy-Folder([string]$from, [string]$to, [string[]]$skip = @(), [string[]]$skipDirs = @()) {
    if (-not (Test-Path -LiteralPath $from)) { throw "The setup files aren't complete (missing: $(Split-Path $from -Leaf)). Extract the whole ZIP and try again." }
    $rc = @($from, $to, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:3', '/W:1')
    if ($skip.Count) { $rc += '/XF'; $rc += $skip }
    if ($skipDirs.Count) { $rc += '/XD'; $rc += $skipDirs }
    & "$env:SystemRoot\System32\robocopy.exe" @rc | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "Couldn't copy files to $to. Is something in that folder open?" }
    $global:LASTEXITCODE = 0
}
function New-Link([string]$path, [string]$target, [string]$arguments, [string]$workDir, [string]$icon, [string]$text) {
    [void][IO.Directory]::CreateDirectory((Split-Path $path))
    $s = (New-Object -ComObject WScript.Shell).CreateShortcut($path)
    $s.TargetPath = $target; $s.Arguments = $arguments; $s.WorkingDirectory = $workDir; $s.Description = $text
    if ($icon) { $s.IconLocation = "$icon,0" }
    $s.Save()
}
function Get-PluginVersion([string]$file) {
    if ((Test-Path -LiteralPath $file) -and ([IO.File]::ReadAllText($file) -match '@version\s+(\d+(\.\d+){1,3})')) { return [version]$Matches[1] }
    [version]'0.0'
}
# Stops the Strem+ programs of the install in $dir (never in the sandbox, never another install's).
function Stop-StremPlus([string]$dir) {
    if ($Sandbox) { return }
    $all = @(Get-CimInstance Win32_Process -Filter "Name='wscript.exe' OR Name='node.exe'")
    $ours = @($all | Where-Object { "$($_.CommandLine)" -like "*$dir\*" })
    $ids = @($ours | ForEach-Object { $_.ProcessId })
    $ours += @($all | Where-Object { $ids -contains $_.ParentProcessId })
    if (-not (Find-OtherInstall $dir)) {      # the tray's node has no folder in its command line: found by its port
        foreach ($c in @(Get-NetTCPConnection -LocalPort 48757, 48760 -State Listen -ErrorAction SilentlyContinue)) { $ours += @($all | Where-Object { $_.ProcessId -eq $c.OwningProcess -and $_.Name -eq 'node.exe' }) }
    }
    foreach ($p in ($ours | Sort-Object Name -Descending)) { & "$env:SystemRoot\System32\taskkill.exe" /PID $p.ProcessId /T /F 2>$null | Out-Null }
    $global:LASTEXITCODE = 0
    if ($ours.Count) { Start-Sleep 1 }
}

# Does everything. $say: { param($step, $detail, $percent) }. Returns notes for the last page.
function Install-StremPlus($c, $needed, [scriptblock]$say) {
    $dir = $c.PlusDir; $data = Get-Place Data; $svc = Get-Place Service; $notes = @()
    $bad = Test-Choices $c; if ($bad) { throw $bad }
    $other = Find-OtherInstall $dir; if ($other) { throw (Get-OtherText $other) }
    if ($c.StremioMode -eq 'use') { $c.StremioDir = Resolve-Stremio $c.StremioDir }
    $needed = @($needed | Where-Object { $_ })
    # room on the disks: downloads unpack to about 2.5 times their size, Strem+ itself is about 100 MB
    $drive = New-Object IO.DriveInfo ([IO.Path]::GetPathRoot($dir))
    $room = 200MB + 3.5 * (($needed | Measure-Object Size -Sum).Sum)
    if ($drive.AvailableFreeSpace -lt $room) { throw ("Drive {0} needs about {1:N1} GB free." -f $drive.Name, ($room / 1GB)) }

    $before = Read-Install $dir
    [void][IO.Directory]::CreateDirectory($dir)
    $tmp = "$dir\_setup"; Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue; [void][IO.Directory]::CreateDirectory($tmp)
    if (-not $before) { [IO.File]::WriteAllText("$dir\install.json", '{"unfinished":true}') }   # so a second try knows this folder is ours
    try {
        # 1. downloads: 0-60 %
        $total = [Math]::Max(1, ($needed | Measure-Object Size -Sum).Sum); $base = 0L
        foreach ($n in $needed) {
            $file = "$tmp\$($n.Id).zip"
            & $say "Downloading $($n.Name)" '' (60 * $base / $total)
            Save-Download $n $file { param($b) & $say "Downloading $($n.Name)" ('{0:N0} of {1:N0} MB' -f ($b / 1MB), ($n.Size / 1MB)) (60 * ($base + $b) / $total) }
            $base += $n.Size
        }
        foreach ($n in $needed) {
            & $say "Unpacking $($n.Name)" '' 62
            switch ($n.Id) {
                'stremio' { Expand-Zip "$tmp\stremio.zip" $c.StremioDir }
                'service' { Expand-Zip "$tmp\service.zip" $svc }
                'node'    { Expand-Zip "$tmp\node.zip" "$dir\node" 1 }
            }
            Remove-Item -LiteralPath "$tmp\$($n.Id).zip" -Force
        }
        $se = Resolve-Stremio $c.StremioDir
        if (-not $se) { throw "Stremio Enhanced didn't unpack properly into $($c.StremioDir)." }
        $node = Find-Node $dir
        if (-not $node) { throw "Node.js didn't unpack properly." }

        # 2. Strem+ itself
        & $say 'Copying Strem+' '' 75
        Stop-StremPlus $dir
        Copy-Folder "$Files\Strem+\helper" "$dir\helper" @('downloads.json*', '*.log', 'before-launch.json')
        $keep = @('auth.json', '*.log', '.git*'); if (Test-Path -LiteralPath "$dir\tray\config.json") { $keep += 'config.json' }
        Copy-Folder "$Files\Strem+\tray" "$dir\tray" $keep @('.git', 'node_modules', '_tmp', '.panel-profile')
        & $say 'Copying Strem+' 'FFmpeg (sound and converting)' 80
        Copy-Folder "$Files\Strem+\ffmpeg" "$dir\ffmpeg"
        Copy-Item -LiteralPath "$PSScriptRoot\uninstall.ps1", "$PSScriptRoot\Uninstall Strem+.cmd" -Destination $dir -Force
        # A Stremio Enhanced that wasn't put there by its own installer: its in-app updates land in the
        # normal place, so the Strem+ button copies them over before it opens Stremio.
        if (-not (Test-Managed $se)) {
            Copy-Item -LiteralPath "$PSScriptRoot\update-stremio.ps1" -Destination "$dir\helper" -Force
            $cmd = @{ command = @('powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', "$dir\helper\update-stremio.ps1", '-App', "$se\$SeExe") }
            [IO.File]::WriteAllText("$dir\helper\before-launch.json", ($cmd | ConvertTo-Json))
        } else { Remove-Item -LiteralPath "$dir\helper\before-launch.json" -Force -ErrorAction SilentlyContinue }

        # 3. the plugins and Stremio Enhanced's two small settings (only when missing)
        & $say 'Adding the plugins' '' 84
        [void][IO.Directory]::CreateDirectory("$data\plugins")
        $all = @(Get-Plugins | ForEach-Object { $_.File }); $plugins = @($all | Where-Object { $c.Plugins -contains $_ }); $had = @($(if ($before) { $before.plugins }) | Where-Object { $_ })
        foreach ($p in $plugins) { if ((Get-PluginVersion "$Files\plugins\$p") -ge (Get-PluginVersion "$data\plugins\$p")) { Copy-Item -LiteralPath "$Files\plugins\$p" -Destination "$data\plugins" -Force } }
        # This setup put it there before, and now it's unticked (or not offered any more): gone again. Somebody's own copy is left alone.
        foreach ($p in $had) { if ($plugins -notcontains $p -and $p -match '^[\w.-]+\.plugin\.js$') { Remove-Item -LiteralPath "$data\plugins\$p" -Force -ErrorAction SilentlyContinue } }
        foreach ($f in @(@{ n = 'use_stremio_service_for_streaming'; v = '1' }, @{ n = 'boot-config.json'; v = '{"renderer":"auto"}' })) { if (-not (Test-Path -LiteralPath "$data\$($f.n)")) { [IO.File]::WriteAllText("$data\$($f.n)", $f.v) } }

        # 4. what the tray icon and Discord status need
        & $say 'Adding the Strem+ icon' 'this takes a few seconds' 87
        $ErrorActionPreference = 'Continue'; $was = Get-Location
        try {
            Set-Location -LiteralPath "$dir\tray"
            $env:npm_config_cache = "$tmp\npm"; $env:npm_config_update_notifier = 'false'; $env:NODE_DISABLE_COMPILE_CACHE = '1'
            $o = & $node.exe $node.npm ci --omit=dev --no-fund --no-audit --loglevel=error 2>&1
            $ok = $LASTEXITCODE -eq 0
        } finally { Set-Location $was; $ErrorActionPreference = 'Stop'; $env:npm_config_cache = $null }
        if (-not $ok) { throw "The parts for the Strem+ icon couldn't be downloaded from npmjs.org: $(("$o" -replace '\s+', ' ').Trim())" }

        # 5. your choices
        & $say 'Saving your choices' '' 94
        if ($c.Downloads) { [void][IO.Directory]::CreateDirectory($c.Downloads) }
        $ask = @{ helper = "$dir\helper"; pluginDir = "$data\plugins"; stremioExe = "$se\$SeExe"; vpn = $c.Vpn; folder = $c.Downloads; discord = [bool]$c.Discord
            plugins = $plugins; had = $had; downloader = ($plugins -contains $Downloader) }
        [IO.File]::WriteAllText("$tmp\choices.json", ($ask | ConvertTo-Json -Depth 5))
        $ErrorActionPreference = 'Continue'; $o = & $node.exe "$PSScriptRoot\configure.mjs" "$tmp\choices.json" 2>&1; $ErrorActionPreference = 'Stop'
        if ($LASTEXITCODE) { throw "Your choices couldn't be saved: $("$o".Trim())" }

        # 6. shortcuts
        & $say 'Making the shortcuts' '' 97
        $ws = "$env:SystemRoot\System32\wscript.exe"; $uses = Test-VpnSwitch $c.Vpn
        $icon = "$dir\helper\$(if ($uses) { 'strem-plus-vpn.ico' } else { 'strem-plus.ico' })"
        $text = $(if ($uses) { 'Turns on your VPN, opens Stremio, and turns the VPN off when you are done (Strem+)' } else { 'Opens Stremio with everything Strem+ adds' })
        foreach ($place in @(@{ on = $c.ButtonDesktop; dir = Get-Place Desktop }, @{ on = $c.ButtonStart; dir = Get-Place StartMenu })) {
            $lnk = "$($place.dir)\Strem+.lnk"; $l = Get-LinkTarget $lnk
            if ($c.Button -and $place.on) { New-Link $lnk $ws "`"$dir\helper\launch-stremio.vbs`"" "$dir\helper" $icon $text }
            elseif ($l -and "$($l.Arguments)" -like "*$dir\*") { Remove-Item -LiteralPath $lnk -Force }
        }
        $lnk = "$(Get-Place Startup)\Strem+ tray.lnk"
        if ($c.Tray) { New-Link $lnk $ws "`"$dir\tray\scripts\start-hidden.vbs`"" "$dir\tray" "$dir\tray\assets\stremplus.ico" 'Strem+: downloads, the icon by the clock and your Discord status' }
        elseif (Test-Path -LiteralPath $lnk) { Remove-Item -LiteralPath $lnk -Force }
        $lnk = "$(Get-Place StartMenu)\Stremio Enhanced.lnk"
        if ($c.StremioMode -eq 'get' -and -not (Test-Path -LiteralPath $lnk)) { New-Link $lnk "$se\$SeExe" '--remote-debugging-port=9222 --remote-allow-origins=*' $se '' 'Stremio Enhanced' }

        # 7. a check, and a note of what was done (for updating and removing)
        $ErrorActionPreference = 'Continue'; $ff = "$(& "$dir\ffmpeg\ffmpeg.exe" -hide_banner -version 2>&1 | Select-Object -First 1)"; $ErrorActionPreference = 'Stop'
        if ($ff -notmatch 'ffmpeg version') { $notes += "FFmpeg doesn't run on this PC: some videos may play without sound, and downloads won't be converted." }
        $note = [ordered]@{ version = $Version; installed = (Get-Date -Format s); stremio = $se; stremioMode = $c.StremioMode; vpn = $c.Vpn; button = [bool]$c.Button; buttonDesktop = [bool]$c.ButtonDesktop; buttonStart = [bool]$c.ButtonStart; tray = [bool]$c.Tray
            downloads = $c.Downloads; plugins = $plugins; offered = $all; nodeHere = (Test-Path -LiteralPath "$dir\node\node.exe") }
        [IO.File]::WriteAllText("$dir\install.json", ($note | ConvertTo-Json))
    } catch {
        # an update that failed halfway: start what was running again
        if (-not $Sandbox -and $before -and $before.tray -and (Test-Path -LiteralPath "$dir\tray\scripts\start-hidden.vbs")) { Start-Process "$env:SystemRoot\System32\wscript.exe" "`"$dir\tray\scripts\start-hidden.vbs`"" }
        throw
    } finally { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }

    if ($Sandbox) { Protect-Sandbox $dir }
    elseif ($c.Tray) { Start-Process "$env:SystemRoot\System32\wscript.exe" "`"$dir\tray\scripts\start-hidden.vbs`"" }
    & $say 'All set' '' 100
    $notes
}
function Test-VpnSwitch([string]$vpn) { $vpn -and $vpn -notin 'none', 'other' }

# In the sandbox the new shortcuts must not reach the real Strem+ on this PC (same port), so the
# scripts they run are swapped for a message that says what would happen.
function Protect-Sandbox([string]$dir) {
    $i = Read-Install $dir; $b = @()
    if (Test-VpnSwitch $i.vpn) { $b += "Turn on $((Get-Vpns | Where-Object Id -eq $i.vpn).Name)" }
    $b += "Open $($i.stremio)\$SeExe"
    if (Test-VpnSwitch $i.vpn) { $b += 'Turn the VPN off again after Stremio closes and downloads finish' }
    $lines = ($b | ForEach-Object { "vbCrLf & `"- $_`"" }) -join ' & '
    $msg = "MsgBox `"This is the sandbox, so nothing was opened. On a real PC this button would:`" & vbCrLf & $lines, vbInformation, `"Strem+ sandbox`""
    # No VPN on this pretend PC: show the real question the button asks then (like askWithoutVpn in vpn.mjs).
    $v = Get-Vpns | Where-Object Id -eq $i.vpn
    if (($v -and -not $v.Found) -or $i.vpn -eq 'other') {
        $ask = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"`"$dir\helper\strem-plus-vpn-ask.ps1`"`" -DownloadsWait " + $(if ($v) { "-Kind missing -Name `"`"$($v.Name)`"`" -Url $($v.Url)" } else { '-Kind off' })
        $msg = "Set sh = CreateObject(`"WScript.Shell`")`r`nDo`r`n  code = sh.Run(`"$ask`", 0, True)`r`nLoop While code = 20`r`nIf code = 21 Then MsgBox `"This is the sandbox, so nothing was opened. On a real PC Stremio would now open without the VPN.`", vbInformation, `"Strem+ sandbox`""
    }
    [IO.File]::WriteAllText("$dir\helper\launch-stremio.vbs", $msg, [Text.Encoding]::Unicode)
    foreach ($f in "$dir\helper\start-hidden.vbs", "$dir\tray\scripts\start-hidden.vbs") { [IO.File]::WriteAllText($f, 'MsgBox "This is the sandbox, so Strem+ was not started.", vbInformation, "Strem+ sandbox"') }
}
