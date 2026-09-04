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

# ---------------------------------------------------------------------------
# Measured steps: PA-28's cold invoke and PA-29's idle working set.
#
# PA-28's acceptance is "50 hotkey invocations, scripted", and it says this file
# grows that as a measured step. What is measured here is the outside view:
# from the moment the hotkey is sent to the moment the overlay is visible and in
# the foreground. That is an *upper bound* on PA-28's own number, which starts
# inside the global-shortcut closure and stops at the first rAF after the
# entrance-eligible paint — SendKeys' own delivery and this script's polling
# interval are both inside the reading and outside the app. The in-app number is
# the authority and Settings shows it; this one is what a release can be gated
# on without a debugger attached, and the report says which is which.
#
# The results go into perf-report.json beside the benchmarks' fields (QA-2),
# merged rather than overwritten because the vitest and Rust halves write the
# same file.
# ---------------------------------------------------------------------------

$invokes = if ($env:FLUX_PERF_INVOKES) { [int]$env:FLUX_PERF_INVOKES } else { 50 }
# PA-29 measures "after 10 minutes idle". Overridable, because a smoke run of
# this script should not take eleven minutes, and the override is recorded in
# the report so a short sample cannot be quoted as the real one.
$idleSeconds = if ($env:FLUX_PERF_IDLE_SECONDS) { [int]$env:FLUX_PERF_IDLE_SECONDS } else { 600 }

function Invoke-ColdOnce {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    [System.Windows.Forms.SendKeys]::SendWait('^ ')
    # Polled rather than slept: a fixed sleep measures the sleep. 1 ms is below
    # the scheduler's resolution, so the loop costs what a spin costs and the
    # reading is the app's, not the poll's.
    while ($sw.ElapsedMilliseconds -lt 3000) {
        $h = [W]::FindByTitle('Flux', [uint32]$proc.Id)
        if ($h -ne [IntPtr]::Zero -and [W]::IsWindowVisible($h) -and [W]::GetForegroundWindow() -eq $h) {
            $sw.Stop()
            return $sw.Elapsed.TotalMilliseconds
        }
        Start-Sleep -Milliseconds 1
    }
    $sw.Stop()
    return $null
}

function Get-Percentile([double[]]$values, [double]$p) {
    if ($values.Count -eq 0) { return $null }
    # Nearest-rank, the same rule as `percentile` in src/lib/perf.ts: an
    # interpolated p99 reports a time no invocation actually took.
    $sorted = $values | Sort-Object
    $rank = [Math]::Ceiling(($p / 100.0) * $sorted.Count)
    if ($rank -lt 1) { $rank = 1 }
    if ($rank -gt $sorted.Count) { $rank = $sorted.Count }
    return [double]$sorted[$rank - 1]
}

"measuring $invokes cold invocations (PA-28)"
$samples = New-Object System.Collections.Generic.List[double]
for ($i = 0; $i -lt $invokes; $i++) {
    $ms = Invoke-ColdOnce
    if ($null -ne $ms) { $samples.Add($ms) }
    [System.Windows.Forms.SendKeys]::SendWait('{ESC}')
    # Long enough for the overlay to be hidden again, so the next invocation is
    # a showing rather than a no-op on an already-visible window.
    Start-Sleep -Milliseconds 400
}
$coldP50 = Get-Percentile $samples.ToArray() 50
$coldP99 = Get-Percentile $samples.ToArray() 99
"PA-28 cold invoke: p50 $coldP50 ms, p99 $coldP99 ms over $($samples.Count) of $invokes invocations"

# PA-29: private working set summed over the process tree rooted at flux.exe,
# including the msedgewebview2.exe children. `PrivateMemorySize64` is the
# private bytes the requirement names; the tree walk is the same rule
# `perf.rs::sum_tree` applies, and the two are expected to agree.
function Get-TreeBytes([int]$rootPid) {
    $all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId
    $seen = @{}
    $queue = New-Object System.Collections.Generic.Queue[int]
    $queue.Enqueue($rootPid)
    $total = [long]0
    $count = 0
    while ($queue.Count -gt 0) {
        $pid2 = $queue.Dequeue()
        if ($seen.ContainsKey($pid2)) { continue }
        $seen[$pid2] = $true
        try {
            $p = Get-Process -Id $pid2 -ErrorAction Stop
            $total += [long]$p.PrivateMemorySize64
            $count++
        } catch {
            # A child that exited between the enumeration and the read is not an
            # error; it is also not memory.
            continue
        }
        foreach ($child in $all | Where-Object { $_.ParentProcessId -eq $pid2 }) {
            $queue.Enqueue([int]$child.ProcessId)
        }
    }
    return @{ bytes = $total; processes = $count }
}

"idling $idleSeconds s before the PA-29 sample"
Start-Sleep -Seconds $idleSeconds
$tree = Get-TreeBytes $proc.Id
"PA-29 idle working set, UI tree: $($tree.bytes) bytes over $($tree.processes) processes"

# Merged into perf-report.json, never written over it: the vitest benches and
# the Rust bench put their own fields in the same file, and a writer that
# replaced it would produce a report that looked complete.
$repoRoot = Split-Path $PSScriptRoot -Parent
$reportPath = Join-Path $repoRoot 'perf-report.json'
# The build the numbers describe, read rather than written down: a literal here
# goes stale silently and attributes every field to the wrong build.
$fluxVersion = (Get-Content (Join-Path $repoRoot 'package.json') -Raw | ConvertFrom-Json).version
if (Test-Path $reportPath) {
    $report = Get-Content $reportPath -Raw | ConvertFrom-Json
} else {
    $report = [pscustomobject]@{
        schema = 1
        runner = if ($env:FLUX_PERF_RUNNER) { $env:FLUX_PERF_RUNNER } else { $env:COMPUTERNAME }
        version = $fluxVersion
        fields = [pscustomobject]@{}
    }
}
if (-not $report.PSObject.Properties['fields']) {
    $report | Add-Member -NotePropertyName fields -NotePropertyValue ([pscustomobject]@{})
}

function Set-Field($name, $value, $samples) {
    if ($null -eq $value) { return }
    $entry = [pscustomobject]@{ value = [double]$value; samples = [int]$samples }
    if ($report.fields.PSObject.Properties[$name]) {
        $report.fields.$name = $entry
    } else {
        $report.fields | Add-Member -NotePropertyName $name -NotePropertyValue $entry
    }
}

Set-Field 'cold_invoke_p50' $coldP50 $samples.Count
Set-Field 'cold_invoke_p99' $coldP99 $samples.Count
Set-Field 'idle_memory_ui_tree_bytes' $tree.bytes $tree.processes

$notes = @(
  "PA-28's numbers here are the scripted outside view (hotkey sent to overlay visible and foreground), which bounds the in-app instrumentation from above.",
  "PA-29 sampled after $idleSeconds s idle; the requirement asks for 600 s."
)
if ($report.PSObject.Properties['not_measured']) {
    $report.not_measured = $notes
} else {
    $report | Add-Member -NotePropertyName not_measured -NotePropertyValue $notes
}
$stamp = (Get-Date).ToUniversalTime().ToString('o')
if ($report.PSObject.Properties['generated_at']) {
    $report.generated_at = $stamp
} else {
    $report | Add-Member -NotePropertyName generated_at -NotePropertyValue $stamp
}

$report | ConvertTo-Json -Depth 8 | Set-Content -Encoding utf8 $reportPath
"wrote $reportPath"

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
            $status = if ($cells.Count -ge 4) { $cells[3].Trim() } else { '' }
            # The table's own fourth column, printed rather than flattened. Six
            # of these fourteen rows are waiting on placement.rs, layouts.rs or
            # signing, and printing them as empty checkboxes alongside the eight
            # that can be run is what makes a person tick them anyway.
            $box = if ($status -like 'N/A*') { 'N/A' } else { '   ' }
            "  [{0}] {1,2}. {2} -> {3}" -f $box, $cells[0].Trim(), $cells[1].Trim(), $cells[2].Trim()
        }
    ""
    "an [N/A] row is not a row to tick: it needs something 0.2 does not have."
    "full table, with the reason beside each one: $matrix"
} else {
    "WS-60: docs\release\manual-matrix.md is missing; the manual matrix cannot be printed."
}
