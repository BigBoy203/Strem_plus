# strem-plus-vpn-ask.ps1: the window the Strem+ button shows when the VPN isn't on (vpn.mjs, launch()).
#   -Kind missing   the VPN app picked in the setup isn't installed
#   -Kind failed    it's installed, but didn't connect
#   -Kind off       a VPN Strem+ can't switch on itself, and none is on
# Exit code: 20 = try again, 21 = continue without VPN, 22 = don't open Stremio. The helper closes this
# window by itself when the VPN comes on. Keep this file ASCII (PowerShell 5.1).
param([ValidateSet('missing', 'failed', 'off')][string]$Kind = 'off', [string]$Name = 'Your VPN', [string]$Url = '', [switch]$DownloadsWait)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Namespace SPA -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int cmd); [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'
[void][SPA.U]::SetProcessDPIAware()
[Windows.Forms.Application]::EnableVisualStyles()

$head = @{ missing = "$Name isn't installed"; failed = "$Name didn't turn on"; off = 'Your VPN is off' }[$Kind]
$text = @{
    missing = "Strem+ is set to turn on $Name before Stremio opens, but it isn't on this PC. Install it, sign in, then click Try again."
    failed  = "It didn't connect within 45 seconds. Open $Name and check that you're signed in, then click Try again."
    off     = "Turn it on in its own app. Stremio opens by itself once it's on."
}[$Kind]
$without = 'If you continue without it, anything you stream uses your own internet address.' + $(if ($DownloadsWait) { ' Downloads wait until a VPN is on.' })

$f = New-Object Windows.Forms.Form
$f.Text = 'Strem+'; $f.FormBorderStyle = 'FixedDialog'; $f.MaximizeBox = $false; $f.MinimizeBox = $false; $f.TopMost = $true; $f.ShowInTaskbar = $true
$f.StartPosition = 'CenterScreen'; $f.BackColor = 'White'; $f.Font = New-Object Drawing.Font 'Segoe UI', 10; $f.AutoScaleDimensions = '96,96'; $f.AutoScaleMode = 'Dpi'
$f.AutoSize = $true; $f.AutoSizeMode = 'GrowAndShrink'
$ico = "$PSScriptRoot\strem-plus-vpn.ico"; if (Test-Path -LiteralPath $ico) { $f.Icon = New-Object Drawing.Icon $ico }
$all = New-Object Windows.Forms.TableLayoutPanel; $all.AutoSize = $true; $all.ColumnCount = 1; $all.Dock = 'Fill'
$body = New-Object Windows.Forms.FlowLayoutPanel; $body.FlowDirection = 'TopDown'; $body.AutoSize = $true; $body.WrapContents = $false; $body.Padding = '20,18,20,14'
function Add-Text([string]$t, $font, $gap) {
    $l = New-Object Windows.Forms.Label; $l.Text = $t; $l.AutoSize = $true; $l.MaximumSize = '460,0'; $l.Margin = "0,0,0,$gap"; $l.UseMnemonic = $false; if ($font) { $l.Font = $font }; $body.Controls.Add($l)
}
Add-Text $head (New-Object Drawing.Font 'Segoe UI Semibold', 14) 8
Add-Text $text $null 10
if ($Kind -eq 'missing' -and $Url -match '^https://') {
    $a = New-Object Windows.Forms.LinkLabel; $a.Text = "Download $Name"; $a.AutoSize = $true; $a.Margin = '0,0,0,10'
    $a.Add_LinkClicked({ $f.TopMost = $false; Start-Process $Url }); $body.Controls.Add($a)
}
Add-Text $without $null 0
$bar = New-Object Windows.Forms.FlowLayoutPanel; $bar.FlowDirection = 'RightToLeft'; $bar.AutoSize = $true; $bar.Dock = 'Fill'; $bar.BackColor = '#F0F0F0'; $bar.Padding = '14,10,14,10'; $bar.Margin = '0,0,0,0'
$script:code = 22
foreach ($b in @(@('Cancel', 22), @('Continue without VPN', 21), @('Try again', 20))) {
    $x = New-Object Windows.Forms.Button; $x.Text = $b[0]; $x.Tag = $b[1]; $x.AutoSize = $true; $x.Padding = '8,3,8,3'; $x.Margin = '4,0,4,0'; $x.UseVisualStyleBackColor = $true
    $x.Add_Click({ param($s) $script:code = $s.Tag; $f.Close() }); $bar.Controls.Add($x)
    if ($b[1] -eq 20) { $f.AcceptButton = $x } elseif ($b[1] -eq 22) { $f.CancelButton = $x }
}
$all.Controls.Add($body); $all.Controls.Add($bar); $f.Controls.Add($all)
if ($env:STREMPLUS_OFFSCREEN) { $f.StartPosition = 'Manual'; $f.Location = '-4000,100'; $f.TopMost = $false }   # tests
# Started hidden (no console), Windows would hide this window too: show it once more.
$f.Add_Shown({ [void][SPA.U]::ShowWindow($f.Handle, 5); $f.Activate(); $f.AcceptButton.Focus() })
[void]$f.ShowDialog()
exit $script:code
