# Finds the Flux tray icon through UI Automation, right-clicks it, screenshots
# the menu, then clicks Quit. Verification aid, not part of the app.
#
#   powershell -ExecutionPolicy Bypass -File scripts\verify-tray.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\verify-tray.ps1 -HoldHotkey
#
# With -HoldHotkey it runs PA-39's acceptance as well: `scripts\hold-hotkey.ps1`
# takes the launcher chord first, Flux is started against it, and the run asserts
#
#   1. the tray menu still offers Open and Settings, so "there is no state in which
#      Flux is running and unreachable";
#   2. the launcher registration was refused, which is PA-35's `taken` and what
#      `get_hotkey_status` reports to Settings;
#   3. once the harness releases the chord, PA-36's retry takes it within 35
#      seconds with nobody visiting Settings.
#
# Steps 2 and 3 are read from the JSONL log under %LocalAppData%\Flux\logs,
# because `get_hotkey_status` is a Tauri command with no channel a script can
# reach; the log lines are written by the same code path the command reports.
# Build the app first: cargo build --release --manifest-path src-tauri\Cargo.toml

[CmdletBinding()]
param(
    [switch] $HoldHotkey,
    [string] $Chord = 'Ctrl+Space',
    [string] $Exe = "$PSScriptRoot\..\src-tauri\target\release\flux.exe"
)

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing

$src = @'
using System;
using System.Runtime.InteropServices;
public class M {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, IntPtr e);
  [DllImport("shcore.dll")] public static extern int SetProcessDpiAwareness(int v);
  public const uint RD = 0x08, RU = 0x10, LD = 0x02, LU = 0x04;
  public static void Click(int x, int y, bool right) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(200);
    mouse_event(right ? RD : LD, 0, 0, 0, IntPtr.Zero);
    System.Threading.Thread.Sleep(80);
    mouse_event(right ? RU : LU, 0, 0, 0, IntPtr.Zero);
  }
}
'@
Add-Type -TypeDefinition $src
# UI Automation reports physical pixels; without this, SetCursorPos re-scales
# them and the right-click lands beside the tray icon on a scaled display.
try { [M]::SetProcessDpiAwareness(2) | Out-Null } catch {}

$shots = Join-Path $env:TEMP 'flux-verify'
New-Item -ItemType Directory -Force $shots | Out-Null

$LogDir = Join-Path $env:LOCALAPPDATA 'Flux\logs'

# Lines written since $since, newest file first. The log is JSONL, and a
# substring match over the raw text is enough for the three lines this asserts
# on, and parsing it would be a second implementation of the log format.
function Get-FluxLog([datetime] $since) {
    if (-not (Test-Path $LogDir)) { return @() }
    Get-ChildItem $LogDir -Filter 'flux-*.jsonl' |
        Where-Object { $_.LastWriteTime -ge $since } |
        Sort-Object LastWriteTime |
        Get-Content -ErrorAction SilentlyContinue
}

function Wait-ForLogLine([string] $needle, [int] $seconds, [datetime] $since) {
    $deadline = (Get-Date).AddSeconds($seconds)
    while ((Get-Date) -lt $deadline) {
        if (Get-FluxLog $since | Where-Object { $_ -like "*$needle*" }) { return $true }
        Start-Sleep -Milliseconds 500
    }
    return $false
}

$holder = $null
$flux = $null
$started = Get-Date

if ($HoldHotkey) {
    if (-not (Test-Path $Exe)) { "FLUX EXE NOT FOUND: $Exe"; exit 1 }

    # The harness holds the chord for two minutes, which covers the startup
    # failure, the tray assertions and the first two of PA-36's retries.
    $holder = Start-Process powershell -PassThru -ArgumentList @(
        '-ExecutionPolicy', 'Bypass',
        '-File', "$PSScriptRoot\hold-hotkey.ps1",
        '-Chord', $Chord,
        '-Seconds', '120')
    Start-Sleep -Seconds 2

    $flux = Start-Process $Exe -PassThru
    # PA-32 holds the registration back for the app index, so the refusal is not
    # in the log the instant the process exists.
    if (-not (Wait-ForLogLine 'failed to register the shortcut' 30 $started)) {
        "NO REFUSAL LOGGED: Flux did not lose the race for $Chord"
        if ($flux) { Stop-Process -Id $flux.Id -Force -ErrorAction SilentlyContinue }
        if ($holder) { Stop-Process -Id $holder.Id -Force -ErrorAction SilentlyContinue }
        exit 1
    }
    "PA-35: the launcher chord is taken, and Flux says so rather than dying"
}

# Scoped to the taskbar and the overflow flyout: an unscoped tree walk matches
# "Flux" in unrelated app windows.
$TrayClasses = @('Shell_TrayWnd', 'TopLevelWindowForOverflowXamlIsland', 'NotifyIconOverflowWindow')

function Find-Tray {
    $root = [System.Windows.Automation.AutomationElement]::RootElement
    $cond = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::Button)
    foreach ($w in $root.FindAll([System.Windows.Automation.TreeScope]::Children,
            [System.Windows.Automation.Condition]::TrueCondition)) {
        if ($TrayClasses -notcontains $w.Current.ClassName) { continue }
        foreach ($e in $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)) {
            if ($e.Current.Name -like 'Flux*') { return $e }
        }
    }
    return $null
}

function Center($e) {
    $r = $e.Current.BoundingRectangle
    return @([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2))
}

# Windows parks unpromoted tray icons in the hidden-icons flyout, and that
# flyout's window does not exist in the tree until the chevron is clicked.
$chev = [System.Windows.Automation.AutomationElement]::RootElement.FindFirst(
    [System.Windows.Automation.TreeScope]::Descendants,
    (New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::NameProperty, 'Show Hidden Icons')))
if ($chev) {
    $c = Center $chev
    [M]::Click($c[0], $c[1], $false)
    Start-Sleep -Milliseconds 1200
}

$item = Find-Tray
if (-not $item) { "TRAY ICON NOT FOUND"; exit 1 }
"tray item found: '$($item.Current.Name)'"

$p = Center $item
"tray icon at: $($p[0]),$($p[1])"
[M]::Click($p[0], $p[1], $true)
Start-Sleep -Milliseconds 1200

$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen(0, 0, 0, 0, $b.Size)
$g.Dispose()
$out = Join-Path $shots '5-tray-menu.png'
$bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
"tray menu shot: $out"

$menu = [System.Windows.Automation.AutomationElement]::RootElement.FindFirst(
    [System.Windows.Automation.TreeScope]::Descendants,
    (New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::Menu)))
if ($menu) {
    $names = @()
    foreach ($mi in $menu.FindAll([System.Windows.Automation.TreeScope]::Descendants,
            [System.Windows.Automation.Condition]::TrueCondition)) {
        "menu item: '$($mi.Current.Name)' [$($mi.Current.ControlType.ProgrammaticName)]"
        $names += $mi.Current.Name
    }

    # PA-39, and the reason this switch exists: every hotkey failure mode leaves
    # the tray as a way in. Asserted while the chord is deliberately held.
    if ($HoldHotkey) {
        foreach ($want in @('Open', 'Settings')) {
            if (-not ($names | Where-Object { $_ -like "$want*" })) {
                "TRAY MENU HAS NO $want ITEM WHILE THE HOTKEY IS HELD"
                if ($flux) { Stop-Process -Id $flux.Id -Force -ErrorAction SilentlyContinue }
                if ($holder) { Stop-Process -Id $holder.Id -Force -ErrorAction SilentlyContinue }
                exit 1
            }
        }
        "PA-39: the tray still offers Open and Settings with the hotkey held"
    }
    # Matched by prefix, not equality: the item reads "Quit Flux" (lib.rs), and
    # an exact PropertyCondition on 'Quit' silently finds nothing.
    $quit = $null
    foreach ($mi in $menu.FindAll([System.Windows.Automation.TreeScope]::Descendants,
            [System.Windows.Automation.Condition]::TrueCondition)) {
        if ($mi.Current.Name -like 'Quit*') { $quit = $mi; break }
    }
    if ($HoldHotkey) {
        # PA-39's acceptance is that the overlay still *opens* from the tray,
        # not that the item exists. Open is clicked and the showing is read
        # from the log; the overlay is then dismissed so Flux is still running
        # when the chord comes free (PA-36).
        $open = $null
        foreach ($mi in $menu.FindAll([System.Windows.Automation.TreeScope]::Descendants,
                [System.Windows.Automation.Condition]::TrueCondition)) {
            if ($mi.Current.Name -like 'Open*') { $open = $mi; break }
        }
        $opened = Get-Date
        $op = $open.GetClickablePoint()
        [M]::Click([int]$op.X, [int]$op.Y, $false)
        if (Wait-ForLogLine 'overlay shown' 10 $opened) {
            "PA-39: the tray's Open item brought the overlay up with the hotkey held"
        } else {
            "TRAY OPEN DID NOT SHOW THE OVERLAY WHILE THE HOTKEY IS HELD"
            if ($flux) { Stop-Process -Id $flux.Id -Force -ErrorAction SilentlyContinue }
            if ($holder) { Stop-Process -Id $holder.Id -Force -ErrorAction SilentlyContinue }
            exit 1
        }
        Start-Sleep -Milliseconds 500
        [System.Windows.Forms.SendKeys]::SendWait('{ESC}')
        Start-Sleep -Milliseconds 500
    } elseif ($quit) {
        $qp = $quit.GetClickablePoint()
        [M]::Click([int]$qp.X, [int]$qp.Y, $false)
        "clicked Quit"
    } else { "NO QUIT ITEM" }
} else { "NO MENU ELEMENT" }

if ($HoldHotkey) {
    # PA-36's acceptance: the other owner exits, and Flux takes the chord back
    # within 35 seconds without the user visiting Settings.
    $released = Get-Date
    if ($holder) { Stop-Process -Id $holder.Id -Force -ErrorAction SilentlyContinue }
    "released $Chord; waiting up to 35 s for Flux to take it"
    if (Wait-ForLogLine 'came free after' 35 $released) {
        "PA-36: Flux reclaimed $Chord without a visit to Settings"
    } else {
        "HOTKEY NOT RECLAIMED WITHIN 35 SECONDS"
        if ($flux) { Stop-Process -Id $flux.Id -Force -ErrorAction SilentlyContinue }
        exit 1
    }
    if ($flux) { Stop-Process -Id $flux.Id -Force -ErrorAction SilentlyContinue }
}

Start-Sleep -Seconds 3
$alive = @(Get-Process flux -ErrorAction SilentlyContinue)
"flux processes still running: $($alive.Count)"
