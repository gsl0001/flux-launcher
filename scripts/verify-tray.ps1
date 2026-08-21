# Finds the Flux tray icon through UI Automation, right-clicks it, screenshots
# the menu, then clicks Quit. Verification aid, not part of the app.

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
    foreach ($mi in $menu.FindAll([System.Windows.Automation.TreeScope]::Descendants,
            [System.Windows.Automation.Condition]::TrueCondition)) {
        "menu item: '$($mi.Current.Name)' [$($mi.Current.ControlType.ProgrammaticName)]"
    }
    # Matched by prefix, not equality: the item reads "Quit Flux" (lib.rs), and
    # an exact PropertyCondition on 'Quit' silently finds nothing.
    $quit = $null
    foreach ($mi in $menu.FindAll([System.Windows.Automation.TreeScope]::Descendants,
            [System.Windows.Automation.Condition]::TrueCondition)) {
        if ($mi.Current.Name -like 'Quit*') { $quit = $mi; break }
    }
    if ($quit) {
        $qp = $quit.GetClickablePoint()
        [M]::Click([int]$qp.X, [int]$qp.Y, $false)
        "clicked Quit"
    } else { "NO QUIT ITEM" }
} else { "NO MENU ELEMENT" }

Start-Sleep -Seconds 3
$alive = @(Get-Process flux -ErrorAction SilentlyContinue)
"flux processes still running: $($alive.Count)"
