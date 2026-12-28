# window.ps1 - the Strem+ setup window (SETUP.cmd opens it). The work is in engine.ps1, run in the
# background so the window never freezes. Keep it ASCII (PowerShell 5.1): use &#x...; for symbols.
param([switch]$Update,       # opened by an update: install straight away, with the choices made before
      [switch]$OffScreen)   # tests: open outside the visible screen, without taking the focus
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Windows.Forms
$engine = "$PSScriptRoot\engine.ps1"
. $engine

[xml]$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
  Title="Strem+ setup" Width="860" Height="640" WindowStartupLocation="CenterScreen" ResizeMode="CanMinimize" WindowStyle="None"
  Background="#15131F" Foreground="#ECEAF6" FontFamily="Segoe UI" FontSize="14" UseLayoutRounding="True" SnapsToDevicePixels="True">
  <WindowChrome.WindowChrome><WindowChrome CaptionHeight="44" CornerRadius="0" GlassFrameThickness="0,0,0,1" ResizeBorderThickness="0"/></WindowChrome.WindowChrome>
  <Window.Resources>
    <SolidColorBrush x:Key="Accent" Color="#7B5BF5"/><SolidColorBrush x:Key="Card" Color="#1F1C2E"/><SolidColorBrush x:Key="Line" Color="#37324F"/><SolidColorBrush x:Key="Soft" Color="#ABA6C4"/>
    <Style x:Key="FocusRing"><Setter Property="Control.Template"><Setter.Value><ControlTemplate><Rectangle Stroke="#FFFFFF" StrokeThickness="2" RadiusX="9" RadiusY="9" Margin="-3"/></ControlTemplate></Setter.Value></Setter></Style>
    <Style TargetType="TextBlock"><Setter Property="TextWrapping" Value="Wrap"/></Style>
    <Style x:Key="H1" TargetType="TextBlock"><Setter Property="FontSize" Value="24"/><Setter Property="FontWeight" Value="SemiBold"/><Setter Property="Margin" Value="0,0,0,4"/><Setter Property="TextWrapping" Value="Wrap"/></Style>
    <Style x:Key="Sub" TargetType="TextBlock"><Setter Property="Foreground" Value="{StaticResource Soft}"/><Setter Property="TextWrapping" Value="Wrap"/><Setter Property="LineHeight" Value="20"/></Style>
    <Style TargetType="Button">
      <Setter Property="Foreground" Value="#ECEAF6"/><Setter Property="Background" Value="#2B2740"/><Setter Property="Padding" Value="16,8"/><Setter Property="Cursor" Value="Hand"/><Setter Property="FocusVisualStyle" Value="{StaticResource FocusRing}"/>
      <Setter Property="Template"><Setter.Value><ControlTemplate TargetType="Button"><Border x:Name="b" Background="{TemplateBinding Background}" CornerRadius="7" Padding="{TemplateBinding Padding}"><ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/></Border>
        <ControlTemplate.Triggers><Trigger Property="IsMouseOver" Value="True"><Setter TargetName="b" Property="Opacity" Value="0.85"/></Trigger><Trigger Property="IsEnabled" Value="False"><Setter TargetName="b" Property="Opacity" Value="0.4"/></Trigger></ControlTemplate.Triggers></ControlTemplate></Setter.Value></Setter>
    </Style>
    <Style x:Key="Step" TargetType="Button" BasedOn="{StaticResource {x:Type Button}}"><Setter Property="Background" Value="Transparent"/><Setter Property="Padding" Value="0,5"/><Setter Property="Margin" Value="0,0,0,4"/><Setter Property="HorizontalAlignment" Value="Left"/></Style>
    <Style x:Key="Main" TargetType="Button" BasedOn="{StaticResource {x:Type Button}}"><Setter Property="Background" Value="{StaticResource Accent}"/><Setter Property="FontWeight" Value="SemiBold"/></Style>
    <Style TargetType="TextBox"><Setter Property="Background" Value="#12101A"/><Setter Property="Foreground" Value="#ECEAF6"/><Setter Property="CaretBrush" Value="#ECEAF6"/><Setter Property="BorderBrush" Value="{StaticResource Line}"/><Setter Property="Padding" Value="8,7"/><Setter Property="VerticalContentAlignment" Value="Center"/></Style>
    <Style TargetType="RadioButton">
      <Setter Property="Foreground" Value="#ECEAF6"/><Setter Property="Cursor" Value="Hand"/><Setter Property="Margin" Value="0,0,0,8"/><Setter Property="FocusVisualStyle" Value="{StaticResource FocusRing}"/>
      <Setter Property="Template"><Setter.Value><ControlTemplate TargetType="RadioButton">
        <Border x:Name="b" Background="{StaticResource Card}" BorderBrush="{StaticResource Line}" BorderThickness="1.5" CornerRadius="9" Padding="14,11">
          <Grid><Grid.ColumnDefinitions><ColumnDefinition Width="Auto"/><ColumnDefinition/></Grid.ColumnDefinitions>
            <Grid Width="18" Height="18" VerticalAlignment="Center" Margin="0,0,12,0"><Ellipse x:Name="o" Stroke="#6D6789" StrokeThickness="2"/><Ellipse x:Name="d" Fill="{StaticResource Accent}" Margin="4" Visibility="Hidden"/></Grid>
            <ContentPresenter Grid.Column="1" VerticalAlignment="Center"/></Grid></Border>
        <ControlTemplate.Triggers><Trigger Property="IsChecked" Value="True"><Setter TargetName="b" Property="BorderBrush" Value="{StaticResource Accent}"/><Setter TargetName="b" Property="Background" Value="#282341"/><Setter TargetName="o" Property="Stroke" Value="{StaticResource Accent}"/><Setter TargetName="d" Property="Visibility" Value="Visible"/></Trigger></ControlTemplate.Triggers>
      </ControlTemplate></Setter.Value></Setter>
    </Style>
    <Style TargetType="CheckBox">
      <Setter Property="Foreground" Value="#ECEAF6"/><Setter Property="Cursor" Value="Hand"/><Setter Property="FocusVisualStyle" Value="{StaticResource FocusRing}"/>
      <Setter Property="Template"><Setter.Value><ControlTemplate TargetType="CheckBox"><Grid Background="Transparent"><Grid.ColumnDefinitions><ColumnDefinition Width="Auto"/><ColumnDefinition/></Grid.ColumnDefinitions>
        <Border x:Name="b" Width="20" Height="20" CornerRadius="5" BorderBrush="#6D6789" BorderThickness="2" VerticalAlignment="Center" Margin="0,0,12,0"><Path x:Name="t" Data="M3,8 L7,12 L13,4" Stroke="White" StrokeThickness="2.2" Visibility="Hidden"/></Border>
        <ContentPresenter Grid.Column="1" VerticalAlignment="Center"/></Grid>
        <ControlTemplate.Triggers><Trigger Property="IsChecked" Value="True"><Setter TargetName="b" Property="Background" Value="{StaticResource Accent}"/><Setter TargetName="b" Property="BorderBrush" Value="{StaticResource Accent}"/><Setter TargetName="t" Property="Visibility" Value="Visible"/></Trigger><Trigger Property="IsEnabled" Value="False"><Setter Property="Opacity" Value="0.4"/></Trigger></ControlTemplate.Triggers>
      </ControlTemplate></Setter.Value></Setter>
    </Style>
    <Style x:Key="Box" TargetType="Border"><Setter Property="Background" Value="{StaticResource Card}"/><Setter Property="BorderBrush" Value="{StaticResource Line}"/><Setter Property="BorderThickness" Value="1.5"/><Setter Property="CornerRadius" Value="9"/><Setter Property="Padding" Value="16,13"/><Setter Property="Margin" Value="0,0,0,10"/></Style>
  </Window.Resources>
  <Border BorderBrush="#37324F" BorderThickness="1"><Grid>
    <Grid.ColumnDefinitions><ColumnDefinition Width="210"/><ColumnDefinition/></Grid.ColumnDefinitions>
    <Border Background="#1B1828"><Grid><StackPanel Margin="22,24,16,16">
      <StackPanel Orientation="Horizontal" Margin="0,0,0,28"><Image x:Name="Logo" Width="34" Height="34" Margin="0,0,10,0"/><TextBlock Text="Strem+" FontSize="21" FontWeight="Bold" VerticalAlignment="Center"/></StackPanel>
      <StackPanel x:Name="Rail"/>
      <Border x:Name="SandTag" Visibility="Collapsed" Background="#3A2F12" CornerRadius="7" Padding="10,8" Margin="0,26,0,0"><TextBlock x:Name="SandText" Foreground="#FFD98A" FontSize="12.5"/></Border>
    </StackPanel>
    <StackPanel VerticalAlignment="Bottom" Margin="22,0,16,12"><TextBlock x:Name="VerText" Foreground="#6D6789" FontSize="12" AutomationProperties.LiveSetting="Polite"/>
      <Button x:Name="VerBtn" Style="{StaticResource Step}" Padding="0,2" Margin="0" FontSize="12" Foreground="#A594F7" Content="Check for updates"/></StackPanel></Grid></Border>
    <Grid Grid.Column="1"><Grid.RowDefinitions><RowDefinition Height="44"/><RowDefinition/><RowDefinition Height="Auto"/></Grid.RowDefinitions>
      <StackPanel Orientation="Horizontal" HorizontalAlignment="Right" WindowChrome.IsHitTestVisibleInChrome="True">
        <Button x:Name="Min" Content="&#x2013;" Background="Transparent" Padding="14,6" AutomationProperties.Name="Minimize"/><Button x:Name="Close" Content="&#x2715;" Background="Transparent" Padding="14,6" AutomationProperties.Name="Close"/></StackPanel>
      <ScrollViewer Grid.Row="1" VerticalScrollBarVisibility="Auto" Focusable="False"><Grid Margin="30,2,30,10">

        <StackPanel x:Name="P0">
          <TextBlock Style="{StaticResource H1}" Text="Where is Stremio Enhanced?"/>
          <TextBlock x:Name="FoundText" Style="{StaticResource Sub}" Margin="0,0,0,14"/>
          <RadioButton x:Name="UseSe" GroupName="se" AutomationProperties.Name="Use the one on this PC"><StackPanel><TextBlock Text="Use the one on this PC" FontWeight="SemiBold"/>
            <Grid x:Name="UseRow" Margin="0,9,0,0"><Grid.ColumnDefinitions><ColumnDefinition/><ColumnDefinition Width="Auto"/></Grid.ColumnDefinitions><TextBox x:Name="SePath" AutomationProperties.Name="Stremio Enhanced folder"/><Button x:Name="SeBrowse" Grid.Column="1" Background="#443D66" Content="Browse&#x2026;" Margin="8,0,0,0"/></Grid></StackPanel></RadioButton>
          <RadioButton x:Name="GetSe" GroupName="se" AutomationProperties.Name="I don't have it, download it for me"><StackPanel><TextBlock Text="I don't have it, download it for me" FontWeight="SemiBold"/>
            <Grid x:Name="GetRow" Margin="0,9,0,0"><Grid.ColumnDefinitions><ColumnDefinition/><ColumnDefinition Width="Auto"/></Grid.ColumnDefinitions><TextBox x:Name="NewPath" AutomationProperties.Name="Folder for Stremio Enhanced"/><Button x:Name="NewBrowse" Grid.Column="1" Background="#443D66" Content="Change&#x2026;" Margin="8,0,0,0"/></Grid></StackPanel></RadioButton>
          <TextBlock Text="Where Strem+ goes" FontWeight="SemiBold" Margin="0,12,0,3"/>
          <TextBlock Style="{StaticResource Sub}" Text="One folder next to Stremio Enhanced holds everything Strem+ adds. Only the plugins, Stremio Service and the shortcuts sit elsewhere, because Stremio and Windows look for them there." Margin="0,0,0,8"/>
          <Grid><Grid.ColumnDefinitions><ColumnDefinition/><ColumnDefinition Width="Auto"/></Grid.ColumnDefinitions><TextBox x:Name="PlusPath" AutomationProperties.Name="Strem+ folder"/><Button x:Name="PlusBrowse" Grid.Column="1" Content="Change&#x2026;" Margin="8,0,0,0"/></Grid>
          <Border x:Name="Wipe" Background="#3A2F12" CornerRadius="9" Padding="14,11" Margin="0,10,0,0"><StackPanel>
            <TextBlock Foreground="#FFD98A" Text="Stremio Enhanced empties this folder every time it updates. Strem+ and its list of downloads would go with it, and you'd have to run this setup again. Your videos are safe."/>
            <Button x:Name="UseSafe" Content="Use the safe folder" HorizontalAlignment="Left" Margin="0,9,0,0" Background="#5A4A1C"/></StackPanel></Border>
        </StackPanel>

        <StackPanel x:Name="P1" Visibility="Collapsed">
          <TextBlock Style="{StaticResource H1}" Text="Do you use a VPN?"/>
          <TextBlock Style="{StaticResource Sub}" Margin="0,0,0,14" Text="Strem+ can turn the VPN apps below on before Stremio opens, and off again when you're done. Any other VPN works too: you just turn it on yourself.&#x0a;So far only NordVPN has been tested."/>
          <StackPanel x:Name="Vpns"/>
        </StackPanel>

        <StackPanel x:Name="P2" Visibility="Collapsed">
          <TextBlock Style="{StaticResource H1}" Text="Which plugins do you want?"/>
          <TextBlock Style="{StaticResource Sub}" Margin="0,0,0,14" Text="You can switch them on and off later in Stremio, or run this setup again to change them."/>
          <Border Style="{StaticResource Box}"><StackPanel><StackPanel x:Name="Plugs"/>
            <CheckBox x:Name="Discord" IsChecked="True" Margin="0,13,0,0" AutomationProperties.Name="Discord status"><StackPanel><TextBlock Text="Discord status" FontWeight="SemiBold"/><TextBlock Foreground="{StaticResource Soft}" FontSize="13" Text="Shows what you're watching under your name in Discord, like &quot;Watching Sintel&quot;. Needs the Discord app on this PC."/></StackPanel></CheckBox></StackPanel></Border>
        </StackPanel>

        <StackPanel x:Name="P3" Visibility="Collapsed">
          <TextBlock Style="{StaticResource H1}" Text="Your Strem+ button"/>
          <TextBlock Style="{StaticResource Sub}" Margin="0,0,0,14" Text="One click opens Stremio with everything set up."/>
          <Border Style="{StaticResource Box}"><StackPanel>
            <CheckBox x:Name="Btn" IsChecked="True" AutomationProperties.Name="Create a Strem+ button"><StackPanel Orientation="Horizontal"><Image x:Name="BtnIcon" Width="34" Height="34" Margin="0,0,12,0"/><StackPanel VerticalAlignment="Center"><TextBlock Text="Create a Strem+ button" FontWeight="SemiBold"/><TextBlock x:Name="BtnKind" Foreground="#B9A8FF" FontSize="12.5"/></StackPanel></StackPanel></CheckBox>
            <TextBlock x:Name="BtnText" Style="{StaticResource Sub}" Margin="32,10,0,10"/>
            <StackPanel x:Name="BtnWhere" Orientation="Horizontal" Margin="32,0,0,0"><CheckBox x:Name="OnDesk" IsChecked="True" Content="On the desktop" Margin="0,0,26,0"/><CheckBox x:Name="OnStart" IsChecked="True" Content="In the Start menu"/></StackPanel></StackPanel></Border>
          <Border Style="{StaticResource Box}"><CheckBox x:Name="Tray" IsChecked="True" AutomationProperties.Name="Strem+ icon by the clock"><StackPanel><TextBlock Text="Strem+ icon by the clock" FontWeight="SemiBold"/><TextBlock Style="{StaticResource Sub}" Text="Starts with Windows. Shows your downloads and lets you pause them."/></StackPanel></CheckBox></Border>
          <StackPanel x:Name="DlRow"><TextBlock Text="Where downloaded videos go" FontWeight="SemiBold" Margin="0,6,0,3"/>
          <Grid><Grid.ColumnDefinitions><ColumnDefinition/><ColumnDefinition Width="Auto"/></Grid.ColumnDefinitions><TextBox x:Name="DlPath" AutomationProperties.Name="Downloads folder"/><Button x:Name="DlBrowse" Grid.Column="1" Content="Change&#x2026;" Margin="8,0,0,0"/></Grid></StackPanel>
        </StackPanel>

        <StackPanel x:Name="P4" Visibility="Collapsed">
          <TextBlock Style="{StaticResource H1}" Text="Ready to install"/>
          <TextBlock Style="{StaticResource Sub}" Margin="0,0,0,14" Text="Nothing has been changed yet. Check that this looks right."/>
          <Border Style="{StaticResource Box}"><StackPanel x:Name="Sum"/></Border>
          <Border Style="{StaticResource Box}"><StackPanel><TextBlock Text="Downloads" FontWeight="SemiBold" Margin="0,0,0,6"/><StackPanel x:Name="Need"/></StackPanel></Border>
        </StackPanel>

        <StackPanel x:Name="P5" Visibility="Collapsed">
          <TextBlock Style="{StaticResource H1}" Text="Installing"/>
          <TextBlock Style="{StaticResource Sub}" Margin="0,0,0,40" Text="You can keep using your PC. This window tells you when it's done."/>
          <TextBlock x:Name="StepText" FontSize="16" FontWeight="SemiBold" AutomationProperties.LiveSetting="Polite"/>
          <TextBlock x:Name="StepDetail" Style="{StaticResource Sub}" Margin="0,3,0,12" MinHeight="20"/>
          <ProgressBar x:Name="Bar" Height="10" Maximum="100" Foreground="{StaticResource Accent}" Background="#2B2740" BorderThickness="0" AutomationProperties.Name="Progress"/>
        </StackPanel>

        <StackPanel x:Name="P6" Visibility="Collapsed">
          <TextBlock x:Name="EndTitle" Style="{StaticResource H1}"/>
          <TextBlock x:Name="EndText" Style="{StaticResource Sub}" Margin="0,0,0,16"/>
          <StackPanel x:Name="EndList"/>
        </StackPanel>
      </Grid></ScrollViewer>
      <Border Grid.Row="2" BorderBrush="#2B2740" BorderThickness="0,1,0,0" Padding="30,14"><Grid><Grid.ColumnDefinitions><ColumnDefinition/><ColumnDefinition Width="Auto"/><ColumnDefinition Width="Auto"/></Grid.ColumnDefinitions>
        <TextBlock x:Name="Problem" Foreground="#FF9C9C" VerticalAlignment="Center" Margin="0,0,14,0" AutomationProperties.LiveSetting="Assertive"/>
        <Button x:Name="Back" Grid.Column="1" Content="Back" Margin="0,0,8,0"/><Button x:Name="Next" Grid.Column="2" Style="{StaticResource Main}" Content="Next" MinWidth="104" IsDefault="True"/></Grid></Border>
    </Grid></Grid></Border>
</Window>
'@
$win = [Windows.Markup.XamlReader]::Load((New-Object Xml.XmlNodeReader $xaml))
$ui = @{}; $xaml.SelectNodes('//*[@*[local-name()="Name"]]') | ForEach-Object { $n = $_.GetAttribute('Name', 'http://schemas.microsoft.com/winfx/2006/xaml'); if ($n) { $ui[$n] = $win.FindName($n) } }

function Get-Icon([string]$name) {
    $d = [Windows.Media.Imaging.BitmapDecoder]::Create([Uri]"$Files\Strem+\helper\$name", 'PreservePixelFormat', 'OnLoad')
    $d.Frames | Sort-Object PixelWidth | Select-Object -Last 1
}
$icons = @{ vpn = Get-Icon 'strem-plus-vpn.ico'; plain = Get-Icon 'strem-plus.ico' }
$ui.Logo.Source = $icons.vpn; $win.Icon = $icons.vpn
function Show-If($el, [bool]$on) { $el.Visibility = $(if ($on) { 'Visible' } else { 'Collapsed' }) }
function New-Text([string]$t, [string]$color = '#ECEAF6', $size = 14) { $x = New-Object Windows.Controls.TextBlock; $x.Text = $t; $x.TextWrapping = 'Wrap'; $x.Foreground = $color; $x.FontSize = $size; $x.Margin = '0,0,0,5'; $x }

# ---------------------------------------------------------------- state
$page = 0; $names = 'Stremio Enhanced', 'VPN', 'Plugins', 'Strem+ button', 'Check', 'Install', 'Done'; $seen = @{}
$sync = @{}; $work = $null; $upd = $null; $newer = $false; $needed = $null; $asked = 0
# $plusAuto, $dlAuto: the Strem+ and downloads folders follow Stremio's until they're changed by hand
$vpnOf = @{}; $plugOf = [ordered]@{}; $plusAuto = $true; $dlAuto = $true

function Get-StremioDir { $(if ($ui.GetSe.IsChecked) { $ui.NewPath.Text } else { $r = Resolve-Stremio $ui.SePath.Text; if ($r) { $r } else { $ui.SePath.Text } }).Trim().Trim('"').TrimEnd('\') }
function Get-Choices {
    $v = 'none'; foreach ($r in $vpnOf.Keys) { if ($r.IsChecked) { $v = $vpnOf[$r] } }
    $p = @($plugOf.Keys | Where-Object { $plugOf[$_].IsChecked })
    @{ Plugins = $p; StremioMode = $(if ($ui.GetSe.IsChecked) { 'get' } else { 'use' }); StremioDir = Get-StremioDir; PlusDir = $ui.PlusPath.Text.Trim().Trim('"').TrimEnd('\'); Vpn = $v
       Button = [bool]$ui.Btn.IsChecked; ButtonDesktop = [bool]$ui.OnDesk.IsChecked; ButtonStart = [bool]$ui.OnStart.IsChecked; Tray = [bool]$ui.Tray.IsChecked; Discord = [bool]$ui.Discord.IsChecked; Downloads = $(if ($p -contains $Downloader) { $ui.DlPath.Text.Trim().Trim('"') } else { '' }) }
}
$script:setting = $false
function Update-Folders {
    $se = Get-StremioDir
    $script:setting = $true
    if ($script:plusAuto) { $ui.PlusPath.Text = Get-PlusFolder $se }
    if ($script:dlAuto) { $ui.DlPath.Text = Get-DownloadsFolder $ui.PlusPath.Text.Trim().Trim('"').TrimEnd('\') $se }
    $script:setting = $false
    Show-If $ui.UseRow ([bool]$ui.UseSe.IsChecked); Show-If $ui.GetRow ([bool]$ui.GetSe.IsChecked)
    Show-If $ui.Wipe ((Test-Managed $se) -and (Test-Inside $ui.PlusPath.Text $se))
    $ui.Problem.Text = ''
}
function Update-Button {
    $c = Get-Choices; $on = Test-VpnSwitch $c.Vpn; $name = (Get-Vpns | Where-Object Id -eq $c.Vpn).Name; $dl = $c.Plugins -contains $Downloader
    Show-If $ui.DlRow $dl
    $ui.BtnIcon.Source = $(if ($on) { $icons.vpn } else { $icons.plain })
    $ui.BtnKind.Text = $(if ($on) { "With $name" } else { 'Without a VPN' })
    $ui.BtnText.Text = $(if ($on) { "It turns on $name, opens Stremio, and turns $name off again after you close Stremio$(if ($dl) { ' and your downloads finish' }). If $name can't be turned on, it asks you first." }
        elseif ($c.Vpn -eq 'other') { "It opens Stremio and leaves your VPN alone, so turn that on yourself first. If you forget, it asks you.$(if ($dl) { ' Torrent downloads wait until a VPN is on.' })" }
        else { "It opens Stremio.$(if ($dl) { ' Downloads start right away, without waiting for a VPN.' })" })
    $ui.BtnWhere.IsEnabled = $c.Button
}

# ---------------------------------------------------------------- background work
# Each piece of work reports in its own $sync, so one that was left behind can't answer for the next.
function New-Work([string]$run, $c, $list) {
    $sync = [hashtable]::Synchronized(@{ Step = ''; Detail = ''; Percent = 0; Done = $false })
    $ps = [powershell]::Create()
    [void]$ps.AddScript({ param($engine, $run, $c, $list, $sync)
        try {
            . $engine
            if ($run -eq 'look') { $sync.Result = @(Get-Needed $c) }
            elseif ($run -eq 'newest') { $sync.Result = Get-LatestStremPlus }
            elseif ($run -eq 'update') { Start-StremPlusUpdate }
            else { $sync.Result = @(Install-StremPlus $c $list { param($s, $d, $p) $sync.Step = $s; $sync.Detail = $d; $sync.Percent = [double]$p }) }
        } catch { $e = $_.Exception; while ($e.InnerException) { $e = $e.InnerException }; $sync.Error = $e.Message; $sync.Where = $_.ScriptStackTrace }
        finally { $sync.Done = $true }
    }).AddArgument($engine).AddArgument($run).AddArgument($c).AddArgument($list).AddArgument($sync)
    @{ ps = $ps; run = $run; sync = $sync; handle = $ps.BeginInvoke() }
}
function Start-Work([string]$run, $c, $list) { $script:work = New-Work $run $c $list; $script:sync = $script:work.sync }
# The version in the corner, and what looking for a newer one said.
function Show-Version([string]$said = '') { $ui.VerText.Text = "Strem+ $Version$(if ($said) { "`n$said" })" }
function Show-Update {
    $u = $script:upd; $script:upd = $null; $s = $u.sync
    try { [void]$u.ps.EndInvoke($u.handle) } catch {}; $u.ps.Dispose()
    $ui.VerBtn.IsEnabled = $true
    if ($s.Error) { $script:newer = $false; $ui.VerBtn.Content = 'Check for updates'; Show-Version $s.Error }
    elseif ($u.run -eq 'update') { $win.Close() }   # the new version's own setup window takes over
    elseif ($s.Result -and [version]$s.Result.Version -gt [version]$Version) { $script:newer = $true; $ui.VerBtn.Content = "Update to $($s.Result.Version)"; Show-Version }
    else { Show-Version $(if ($s.Result) { 'Up to date' } else { 'No updates published yet' }) }
}
$ui.VerBtn.Add_Click({
    if ($script:upd) { return }
    $ui.VerBtn.IsEnabled = $false; Show-Version $(if ($script:newer) { 'Downloading the update' } else { 'Checking' })
    $script:upd = New-Work $(if ($script:newer) { 'update' } else { 'newest' })
})
$timer = New-Object Windows.Threading.DispatcherTimer; $timer.Interval = [TimeSpan]::FromMilliseconds(150)
$timer.Add_Tick({
    if ($script:upd -and $script:upd.sync.Done) { Show-Update }
    if (-not $script:work) { return }
    if ($script:work.run -eq 'install') { $ui.StepText.Text = $sync.Step; $ui.StepDetail.Text = $sync.Detail; $ui.Bar.Value = $sync.Percent }
    if (-not $sync.Done) { return }
    $w = $script:work; $script:work = $null
    try { [void]$w.ps.EndInvoke($w.handle) } catch {}; $w.ps.Dispose()
    if ($w.run -eq 'look') { Show-Needed } else { Show-End }
})

function Show-Summary {
    $c = Get-Choices; $ui.Sum.Children.Clear(); $v = (Get-Vpns | Where-Object Id -eq $c.Vpn)
    $rows = @(
        ,@('Stremio Enhanced', $(if ($c.StremioMode -eq 'get' -and -not (Resolve-Stremio $c.StremioDir)) { "downloaded into $($c.StremioDir)" } else { $c.StremioDir }))
        ,@('Strem+', $c.PlusDir)
        ,@('VPN', $(if ($v) { "$($v.Name)$(if (-not $v.Found) { ' (not installed yet: install it before you use the button)' })" } elseif ($c.Vpn -eq 'other') { 'one you turn on yourself' } else { 'none' }))
        ,@('Plugins', $(if ($c.Plugins.Count) { @(Get-Plugins | Where-Object { $c.Plugins -contains $_.File } | ForEach-Object { $_.Name }) -join ', ' } else { 'none' }))
        ,@('Discord status', $(if ($c.Discord) { 'yes' } else { 'no' }))
        ,@('Strem+ button', $(if (-not $c.Button) { 'no' } else { "$(if ($v) { "with $($v.Name)" } else { 'without a VPN' }), $((@($(if ($c.ButtonDesktop) { 'on the desktop' }), $(if ($c.ButtonStart) { 'in the Start menu' })) | Where-Object { $_ }) -join ' and ')" }))
        ,@('Icon by the clock', $(if ($c.Tray) { 'yes, starts with Windows' } else { 'no' }))
    )
    if ($c.Plugins -contains $Downloader) { $rows += ,@('Downloaded videos', $(if ($c.Downloads) { $c.Downloads } else { 'you choose later, in Stremio' })) }
    foreach ($r in $rows) {
        $g = New-Object Windows.Controls.Grid
        foreach ($w in 150, 0) { $cd = New-Object Windows.Controls.ColumnDefinition; if ($w) { $cd.Width = $w }; $g.ColumnDefinitions.Add($cd) }
        $a = New-Text $r[0] '#ABA6C4'; $b = New-Text $r[1]; [Windows.Controls.Grid]::SetColumn($b, 1); [void]$g.Children.Add($a); [void]$g.Children.Add($b); [void]$ui.Sum.Children.Add($g)
    }
}
function Show-Needed {
    if ($script:page -ne 4) { return }
    $ui.Need.Children.Clear()
    if ($sync.Error) { [void]$ui.Need.Children.Add((New-Text "Couldn't check what's needed: $($sync.Error)" '#FF9C9C')); $ui.Next.Content = 'Try again'; $ui.Next.IsEnabled = $true; $script:needed = $null; return }
    $script:needed = @($sync.Result | Where-Object { $_ })
    foreach ($n in $needed) { [void]$ui.Need.Children.Add((New-Text ('{0}: {1:N0} MB from {2}' -f $n.Name, ($n.Size / 1MB), $n.From))) }
    [void]$ui.Need.Children.Add((New-Text 'Strem+ icon parts: about 5 MB from registry.npmjs.org'))
    $ui.Next.Content = 'Install'; $ui.Next.IsEnabled = $true
    if ($script:goOn) { $script:goOn = $false; Set-Page 5; $ui.Bar.Value = 0; Start-Work 'install' (Get-Choices) $script:needed }
}
function Show-End {
    $ui.EndList.Children.Clear(); $c = Get-Choices
    if ($sync.Error) {
        $script:failed = $true; Set-Page 6
        $ui.EndTitle.Text = "That didn't work"; $ui.EndText.Text = $sync.Error
        [void]$ui.EndList.Children.Add((New-Text "It's safe to go back and try again." '#ABA6C4'))
        return
    }
    $script:failed = $false; Set-Page 6
    $ui.EndTitle.Text = 'All set'
    $ui.EndText.Text = $(if ($c.Button) { 'Open Stremio with the Strem+ button from now on.' } else { 'Open Stremio Enhanced the way you always do.' })
    $list = @()
    if (-not $c.Plugins.Count) { }
    elseif ($c.Button) { $list += 'The first time, the page reloads once by itself: that switches the plugins on. Log in to Stremio if it asks.' }
    else { $list += 'In Stremio, go to Settings, Enhanced, Plugins and turn the plugins on.' }
    if ($c.Plugins -contains $Downloader) { $list += "Your downloads are on the Downloads page in Stremio's sidebar." }
    $list += "To remove Strem+, open $($c.PlusDir) and run Uninstall Strem+."
    foreach ($t in $list) { [void]$ui.EndList.Children.Add((New-Text ([char]0x2022 + "  $t"))) }
    foreach ($t in @($sync.Result | Where-Object { $_ })) { [void]$ui.EndList.Children.Add((New-Text $t '#FFD98A')) }
}

# ---------------------------------------------------------------- pages
function Set-Page([int]$n) {
    $script:page = $n; $ui.Problem.Text = ''
    0..6 | ForEach-Object { Show-If $ui["P$_"] ($_ -eq $n) }
    # The steps on the left. The first five can be clicked, until the installing starts (and again after it failed).
    $ui.Rail.Children.Clear(); $script:seen[$n] = $true; $open = $n -lt 5 -or ($n -eq 6 -and $script:failed)
    for ($i = 0; $i -lt 7; $i++) {
        $past = $i -ne $n -and $i -lt 5 -and ($script:seen[$i] -or $i -lt $n)
        $t = New-Text $(if ($past) { [char]0x2713 + "  $($names[$i])" } else { "$($i + 1)   $($names[$i])" }) $(if ($i -eq $n) { '#FFFFFF' } elseif ($past) { '#A594F7' } elseif ($open -and $i -lt 5) { '#ABA6C4' } else { '#6D6789' })
        $t.Margin = 0; if ($i -eq $n) { $t.FontWeight = 'SemiBold' }
        if ($open -and $i -lt 5) {
            $b = New-Object Windows.Controls.Button; $b.Style = $win.FindResource('Step'); $b.Content = $t; $b.Tag = $i; [Windows.Automation.AutomationProperties]::SetName($b, "Step $($i + 1): $($names[$i])")
            $b.Add_Click({ param($s) Open-Page ([int]$s.Tag) }); [void]$ui.Rail.Children.Add($b)
        } else { $t.Margin = '0,5,0,9'; [void]$ui.Rail.Children.Add($t) }
    }
    Show-If $ui.VerBtn ($UpdatesOn -and $n -lt 5)
    Show-If $ui.Back ($n -in 1, 2, 3, 4 -or ($n -eq 6 -and $script:failed)); Show-If $ui.Next ($n -ne 5)
    $ui.Next.IsEnabled = $true; $ui.Next.Content = 'Next'
    if ($n -eq 3) { Update-Button }
    if ($n -eq 4) { Show-Summary; Find-Needed }
    if ($n -eq 6) { $ui.Next.Content = $(if ($script:failed) { 'Close' } elseif ((Get-Choices).Button) { 'Open Strem+' } else { 'Finish' }) }
}
function Find-Needed {
    $ui.Next.IsEnabled = $false; $ui.Next.Content = 'Install'; $ui.Need.Children.Clear(); [void]$ui.Need.Children.Add((New-Text ("Looking for what's missing" + [char]0x2026) '#ABA6C4'))
    Start-Work 'look' (Get-Choices) $null
}
# What's wrong on this page, in plain words ($null = nothing).
function Test-Page([int]$n) {
    $c = Get-Choices
    if ($n -eq 0) {
        $look = @{} + $c; $look.Downloads = ''; $bad = Test-Choices $look; if ($bad) { return $bad }   # the videos folder is asked later
        $other = Find-OtherInstall $c.PlusDir
        if ($other) { return (Get-OtherText $other) }
    }
    if ($n -eq 3) {
        if ($c.Button -and -not $c.ButtonDesktop -and -not $c.ButtonStart) { return 'Choose where the button goes: the desktop, the Start menu, or both.' }
        if (-not $c.Button -and -not $c.Tray -and $c.Plugins -contains $Downloader) { return 'Downloads need the button or the icon, so keep at least one.' }
        if (-not $c.Button -and -not $c.Tray -and $c.Discord) { return 'The Discord status needs the button or the icon, so keep at least one.' }
        if (-not $c.Button -and -not $c.Tray -and -not $c.Plugins.Count) { return "There's nothing to install. Go back and choose something." }
        return (Test-Choices $c)
    }
    $null
}
# Next, Back and the steps on the left: going back always works, going on checks every page on the way
# and stops at the first one that needs something.
function Open-Page([int]$to) {
    $script:needed = $null; $script:work = $null   # it looks again on the Check page
    for ($i = $(if ($script:page -lt 5) { $script:page } else { 5 }); $i -lt $to; $i++) {
        $bad = Test-Page $i
        if ($bad) { if ($i -ne $script:page) { Set-Page $i }; $ui.Problem.Text = $bad; return }
    }
    Set-Page $to
}
$ui.Next.Add_Click({
    switch ($script:page) {
        4 { if ($null -eq $script:needed) { Find-Needed; return }; Set-Page 5; $ui.Bar.Value = 0; Start-Work 'install' (Get-Choices) $script:needed }
        6 {
            $c = Get-Choices
            if (-not $script:failed -and $c.Button) { Start-Process "$env:SystemRoot\System32\wscript.exe" "`"$($c.PlusDir)\helper\launch-stremio.vbs`"" }
            $win.Close()
        }
        default { Open-Page ($script:page + 1) }
    }
})
$ui.Back.Add_Click({ Open-Page $(if ($script:page -eq 6) { 4 } else { $script:page - 1 }) })
$ui.Min.Add_Click({ $win.WindowState = 'Minimized' }); $ui.Close.Add_Click({ $win.Close() })
$win.Add_Closing({ param($s, $e)
    if ($script:page -eq 5) { $e.Cancel = $true; $ui.StepDetail.Text = 'Still installing. This only takes a few minutes.' }
})

# ---------------------------------------------------------------- folders
function Read-Folder([string]$text, [string]$from) {
    $d = New-Object Windows.Forms.FolderBrowserDialog; $d.Description = $text; $d.ShowNewFolderButton = $true
    while ($from -and -not (Test-Path -LiteralPath $from)) { $from = Split-Path $from }
    if ($from) { $d.SelectedPath = $from }
    $owner = New-Object Windows.Forms.NativeWindow; $owner.AssignHandle((New-Object Windows.Interop.WindowInteropHelper $win).Handle)
    try { if ($d.ShowDialog($owner) -eq 'OK') { $d.SelectedPath.TrimEnd('\') } } finally { $owner.ReleaseHandle() }
}
$ui.SeBrowse.Add_Click({ $p = Read-Folder 'Choose the folder Stremio Enhanced is in' $ui.SePath.Text; if ($p) { $r = Resolve-Stremio $p; if ($r) { $ui.SePath.Text = $r } else { $ui.SePath.Text = $p; $ui.Problem.Text = "Stremio Enhanced isn't in that folder." } } })
$ui.NewBrowse.Add_Click({ $p = Read-Folder 'Choose where Stremio Enhanced should go' $ui.NewPath.Text; if ($p) { $ui.NewPath.Text = $(switch -Wildcard (Split-Path $p -Leaf) { 'stremio*enhanced' { $p; break } 'Stremio' { "$p\Stremio_Enhanced"; break } default { "$($p.TrimEnd('\'))\Stremio\Stremio_Enhanced" } }) } })
$ui.PlusBrowse.Add_Click({ $p = Read-Folder 'Choose where the Strem+ folder should go' $ui.PlusPath.Text; if ($p) { $ui.PlusPath.Text = $(if ((Split-Path $p -Leaf) -eq 'Strem+') { $p } else { "$p\Strem+" }) } })
$ui.DlBrowse.Add_Click({ $p = Read-Folder 'Choose where downloaded videos should go' $ui.DlPath.Text; if ($p) { $ui.DlPath.Text = $p } })
$ui.UseSafe.Add_Click({ $ui.PlusPath.Text = Get-PlusFolder (Get-StremioDir) })
foreach ($b in 'SePath', 'NewPath') { $ui[$b].Add_TextChanged({ Update-Folders }) }
$ui.DlPath.Add_TextChanged({ if (-not $script:setting) { $script:dlAuto = $false } })
$ui.PlusPath.Add_TextChanged({ if (-not $script:setting) { $script:plusAuto = $false; Update-Folders } })
foreach ($b in 'UseSe', 'GetSe') { $ui[$b].Add_Checked({ Update-Folders }) }
foreach ($b in 'Btn', 'OnDesk', 'OnStart', 'Tray') { $ui[$b].Add_Click({ $ui.Problem.Text = ''; Update-Button }) }

# ---------------------------------------------------------------- first look at this PC
$se = Find-Stremio; $oldDir = Find-StremPlus $se; $old = $(if ($oldDir) { Read-Install $oldDir })
if ($old) { $r = Resolve-Stremio $old.stremio; if ($r) { $se = $r } }   # set up before: the copy Strem+ uses, not another one
$ui.NewPath.Text = Get-Place NewStremio
$ui.FoundText.Text = $(if ($se) { 'Found it on this PC. Pick another folder if you use a different copy.' } else { "It wasn't found on this PC. If you do have it, choose its folder. That's quicker than downloading it." })
if ($se) { $ui.SePath.Text = $se; $ui.UseSe.IsChecked = $true } else { $ui.GetSe.IsChecked = $true }
$all = @(Get-Vpns); $vpns = @($all | Where-Object Found) + @($all | Where-Object { -not $_.Found }) + [pscustomobject]@{ Id = 'other'; Name = "Another VPN, which I turn on myself"; Found = $((-not @($all | Where-Object Found).Count) -and (Test-OtherVpn)) }, [pscustomobject]@{ Id = 'none'; Name = "I don't use a VPN" }
foreach ($v in $vpns) {
    $r = New-Object Windows.Controls.RadioButton; $r.GroupName = 'vpn'; [Windows.Automation.AutomationProperties]::SetName($r, $v.Name)
    $p = New-Object Windows.Controls.DockPanel
    if ($v.Found) { $t = New-Text 'on this PC' '#8FE3B0' 12.5; $t.Margin = 0; $t.VerticalAlignment = 'Center'; [Windows.Controls.DockPanel]::SetDock($t, 'Right'); [void]$p.Children.Add($t) }
    $t = New-Text $v.Name; $t.Margin = 0; [void]$p.Children.Add($t); $r.Content = $p; $r.Margin = '0,0,0,7'
    $vpnOf[$r] = $v.Id; [void]$ui.Vpns.Children.Add($r)
}
$pick = $(if ($old -and $old.vpn) { $old.vpn } else { $f = $vpns | Where-Object { $_.Found } | Select-Object -First 1; if ($f) { $f.Id } else { 'none' } })
foreach ($r in $vpnOf.Keys) { $r.IsChecked = ($vpnOf[$r] -eq $pick) }
foreach ($p in @(Get-Plugins)) {
    $k = New-Object Windows.Controls.CheckBox; [Windows.Automation.AutomationProperties]::SetName($k, $p.Name); if ($plugOf.Count) { $k.Margin = '0,13,0,0' }
    $t = New-Object Windows.Controls.StackPanel; $h = New-Text $p.Name; $h.FontWeight = 'SemiBold'; $h.Margin = 0; $x = New-Text $p.Text '#ABA6C4' 13; $x.Margin = 0; [void]$t.Children.Add($h); [void]$t.Children.Add($x)
    # All of them, unless this PC was set up before without this one.
    $k.Content = $t; $k.IsChecked = -not ($old -and $old.offered -contains $p.File -and $old.plugins -notcontains $p.File)
    $plugOf[$p.File] = $k; [void]$ui.Plugs.Children.Add($k)
}
if ($old -and $old.vpn) {   # set up before: start from the same choices
    $ui.PlusPath.Text = $oldDir; $ui.FoundText.Text = 'Strem+ is already here. Going on updates it and keeps your downloads and settings.'
    $ui.Btn.IsChecked = $old.button; $ui.OnDesk.IsChecked = $old.buttonDesktop; $ui.OnStart.IsChecked = $old.buttonStart; $ui.Tray.IsChecked = $old.tray; $ui.Discord.IsChecked = Test-DiscordOn $oldDir; if ($old.downloads) { $ui.DlPath.Text = $old.downloads }
}
if ($Sandbox) { Show-If $ui.SandTag $true; $ui.SandText.Text = "SANDBOX`n$(if ($env:STREMPLUS_SANDNAME) { $env:STREMPLUS_SANDNAME } else { 'A pretend PC' }). Your real setup isn't touched."; $win.Title = 'Strem+ setup (sandbox)' }
if ($OffScreen -or $env:STREMPLUS_OFFSCREEN) { $win.WindowStartupLocation = 'Manual'; $win.Left = -4000; $win.Top = 100; $win.ShowActivated = $false }
$failed = $false
Show-Version; Update-Folders; Set-Page 0
# An update goes straight on, unless it brings a plugin this PC wasn't asked about yet, or something's wrong.
$goOn = $false
if ($Update -and $old -and $old.vpn) {
    $script:seen = @{ 0 = 1; 1 = 1; 2 = 1; 3 = 1 }
    if ($old.offered -and @($plugOf.Keys | Where-Object { $old.offered -notcontains $_ }).Count) { Open-Page 2 } else { $goOn = $true; Open-Page 4 }
}
$timer.Start()
[void]$win.ShowDialog()
$timer.Stop()
