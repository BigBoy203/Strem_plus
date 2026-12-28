# fullscreen-stremio.ps1: started (hidden) by launch-stremio.vbs, the Strem+ shortcut.
# Waits for Stremio Enhanced's window, maximizes it, then presses F11, which (with the helper's F11
# patch) opens the player's own fullscreen, so its button and Esc can leave it. The key is only sent
# while Stremio is the window in front, so it can never land in another app.
# It has to run from the shortcut: Windows only lets the program you just clicked bring a window to
# the front (the helper, running in the background, isn't allowed to).
# Skipped when "Open fullscreen" is off in the shortcut window. Keep this file ASCII (PowerShell 5.1).
$ErrorActionPreference = 'SilentlyContinue'
try { $v = Invoke-RestMethod 'http://127.0.0.1:48760/vpn/state' -TimeoutSec 10 } catch { $v = $null }
if ($v -and $v.setup.fullscreen -eq $false) { exit }

Add-Type -Namespace SPF -Name U -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
public struct RECT { public int L, T, R, B; }
'@
Add-Type -AssemblyName System.Windows.Forms

# Up to 15 minutes: the button turns the VPN on first, and asks what to do if that fails. Stops waiting
# as soon as the helper isn't opening Stremio any more (you clicked Cancel there).
$deadline = (Get-Date).AddMinutes(15); $look = (Get-Date).AddSeconds(20)
do {
    $win = Get-Process 'Stremio Enhanced' | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
    if (-not $win) {
        if ((Get-Date) -gt $look) {
            $v = $null; try { $v = Invoke-RestMethod 'http://127.0.0.1:48760/vpn/state' -TimeoutSec 10 } catch { }
            if ($v -and $v.session.phase -eq 'idle') { exit }
            $look = (Get-Date).AddSeconds(5)
        }
        Start-Sleep -Milliseconds 400
    }
} while (-not $win -and (Get-Date) -lt $deadline)
if (-not $win) { exit }
$h = $win.MainWindowHandle

# Already fullscreen (the window exactly covers its screen): pressing F11 would undo it.
$r = New-Object SPF.U+RECT; [void][SPF.U]::GetWindowRect($h, [ref]$r)
$s = [System.Windows.Forms.Screen]::FromHandle($h).Bounds
if ($r.L -eq $s.Left -and $r.T -eq $s.Top -and $r.R -eq $s.Right -and $r.B -eq $s.Bottom) { exit }

[void][SPF.U]::ShowWindow($h, 3)   # maximize (what fullscreen drops back to)
Start-Sleep -Milliseconds 1500     # let the window settle first
$deadline = (Get-Date).AddSeconds(5)
while ([SPF.U]::GetForegroundWindow() -ne $h -and (Get-Date) -lt $deadline) { [void][SPF.U]::SetForegroundWindow($h); Start-Sleep -Milliseconds 250 }
if ([SPF.U]::GetForegroundWindow() -eq $h) {
    [SPF.U]::keybd_event(0x7A, 0, 0, [UIntPtr]::Zero)   # F11 down
    [SPF.U]::keybd_event(0x7A, 0, 2, [UIntPtr]::Zero)   # F11 up
}
