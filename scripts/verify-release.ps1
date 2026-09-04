# Drives the built release exe end to end and drops screenshots in the temp dir.
# Verification aid, not part of the app; safe to delete.

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$src = @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public class W {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int c);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern IntPtr GetWindowDC(IntPtr h);
  [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr h, IntPtr dc);
  [DllImport("gdi32.dll")] public static extern bool BitBlt(IntPtr d, int x, int y, int w, int h, IntPtr s, int sx, int sy, int rop);
  [DllImport("shcore.dll")] public static extern int SetProcessDpiAwareness(int v);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }

  public static IntPtr FindByTitle(string title, uint pid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p != pid) return true;
      var sb = new StringBuilder(256);
      GetWindowTextW(h, sb, sb.Capacity);
      if (sb.ToString() == title) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
'@
Add-Type -TypeDefinition $src -ReferencedAssemblies System.Drawing
try { [W]::SetProcessDpiAwareness(2) | Out-Null } catch {}

$shots = Join-Path $env:TEMP 'flux-verify'
New-Item -ItemType Directory -Force $shots | Out-Null

function Shot([IntPtr]$hwnd, [string]$name) {
    $r = New-Object W+RECT
    [W]::GetWindowRect($hwnd, [ref]$r) | Out-Null
    $w = $r.R - $r.L; $h = $r.B - $r.T
    if ($w -le 0 -or $h -le 0) { return "no rect" }
    # From the screen, not the window DC: the overlay is a transparent, GPU
    # composited WebView2 surface and BitBlt off its own DC only yields black.
    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($r.L, $r.T, 0, 0, (New-Object System.Drawing.Size($w, $h)))
    $g.Dispose()
    $p = Join-Path $shots "$name.png"
    $bmp.Save($p, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
    return $p
}

function Report($label, $hwnd) {
    $vis = if ($hwnd -ne [IntPtr]::Zero) { [W]::IsWindowVisible($hwnd) } else { $false }
    $fg = [W]::GetForegroundWindow() -eq $hwnd
    "$label : visible=$vis foreground=$fg"
}

$exe = 'C:\spy\contol-hud\src-tauri\target\release\flux.exe'
$proc = Start-Process $exe -PassThru
Start-Sleep -Seconds 6
"started pid=$($proc.Id) alive=$(-not $proc.HasExited)"

$hwnd = [W]::FindByTitle('Flux', [uint32]$proc.Id)
"window handle: $hwnd"
Report 'after launch (should be hidden)' $hwnd

# --- hotkey opens the overlay ---
[System.Windows.Forms.SendKeys]::SendWait('^ ')
Start-Sleep -Milliseconds 1800
$hwnd = [W]::FindByTitle('Flux', [uint32]$proc.Id)
Report 'after Ctrl+Space' $hwnd
Shot $hwnd '1-overlay'

# --- search ---
[System.Windows.Forms.SendKeys]::SendWait('note')
Start-Sleep -Milliseconds 1200
Report 'while typing' $hwnd
Shot $hwnd '2-search'

# --- Esc: the first one clears a non-empty query, the second hides ---
[System.Windows.Forms.SendKeys]::SendWait('{ESC}')
Start-Sleep -Milliseconds 900
Report 'after Esc clearing the query' $hwnd
[System.Windows.Forms.SendKeys]::SendWait('{ESC}')
Start-Sleep -Milliseconds 1200
Report 'after Esc dismissing' $hwnd

# --- reopen, route to Settings via the search command ---
[System.Windows.Forms.SendKeys]::SendWait('^ ')
Start-Sleep -Milliseconds 1500
[System.Windows.Forms.SendKeys]::SendWait('flux settings')
Start-Sleep -Milliseconds 1200
Shot $hwnd '3-settings-query'
[System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
Start-Sleep -Milliseconds 1500
Report 'settings view' $hwnd
Shot $hwnd '4-settings'

[System.Windows.Forms.SendKeys]::SendWait('{ESC}')
Start-Sleep -Milliseconds 800
[System.Windows.Forms.SendKeys]::SendWait('{ESC}')
Start-Sleep -Milliseconds 800
Report 'after leaving settings' $hwnd
"screenshots in $shots"

# --- WS-60: the manual matrix, printed as a checklist ---
#
# The cases the WS-57 harness cannot produce - elevation, packaged apps, a
# second virtual desktop, a real GPU, a dock, a screen reader. Read out of
# docs/release/manual-matrix.md rather than repeated here, so there is one
# table and it is the one the specification is checked against. Everything the
# harness *can* produce is already gated by CI's `integration` job.
$matrix = Join-Path $PSScriptRoot '..\docs\release\manual-matrix.md'
""
if (Test-Path $matrix) {
    "WS-60 manual matrix. Tick each row in the release issue, and record a"
    "skipped row with its reason rather than leaving it blank."
    ""
    Get-Content $matrix |
        Where-Object { $_ -match '^\| \d+ \|' } |
        ForEach-Object {
            $cells = $_.Trim('|').Split('|')
            "  [ ] {0,2}. {1} -> {2}" -f $cells[0].Trim(), $cells[1].Trim(), $cells[2].Trim()
        }
    ""
    "full table, including the rows that are N/A in 0.2: $matrix"
} else {
    "WS-60: docs\release\manual-matrix.md is missing; the manual matrix cannot be printed."
}
