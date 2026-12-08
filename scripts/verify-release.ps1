# Drives the built release exe end to end and drops screenshots in the temp dir.
# Verification aid, not part of the app; safe to delete.

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
# The chord goes through SendInput, not SendKeys. PA-28's fifty invocations all
# timed out here on 2026-09-05 because SendKeys posts into a message queue and
# `RegisterHotKey` is not fed from there; see scripts/lib/hotkey-input.ps1. The
# text and `{ESC}` sends below stay on SendKeys, which reaches the focused
# window correctly and always did.
. "$PSScriptRoot\lib\hotkey-input.ps1"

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

# The build under test, resolved rather than written down.
#
# This was an absolute path into one checkout, so a worktree, a clone or a
# second agent's tree measured *that* checkout's binary while reporting the
# numbers as this one's. It is the same hazard PA-62's job guards against by
# cleaning before both builds - a reading attributed to a build that did not
# produce it - except silent, because a stale exe still launches and still
# answers a hotkey.
#
# Resolved from this script's own location instead, with `FLUX_EXE` for the one
# case the repository layout cannot supply: an installed copy under
# `%ProgramFiles%\Flux\`, which is what PA-12's install test drives.
$repoRoot = Split-Path $PSScriptRoot -Parent
$exe = if ($env:FLUX_EXE) { $env:FLUX_EXE } else {
    Join-Path $repoRoot 'src-tauri\target\release\flux.exe'
}
if (-not (Test-Path $exe)) {
    throw "no release build at $exe. Run 'npm run tauri build', or set FLUX_EXE to the binary to verify."
}
"verifying $exe"

# ---------------------------------------------------------------------------
# The profile PA-29 is measured against, seeded before the app is launched.
#
# The first release reading of this budget was taken against whatever widget
# layout the desk happened to have persisted, which is why it came back at
# 799.6 MB over sixteen processes and why it could not be reproduced: every
# widget card is its own window and its own WebView2 renderer, so the number
# moves by roughly a fifth of the budget for each card somebody had switched
# on. A budget measured against an unknown configuration is not a measurement.
#
# So the layer is pinned here to the shipped default pair - the widget switch
# on, `clock` and `system` - and the user's own file is put back afterwards.
# `trap` covers the paths that leave through an error rather than the end.
$fluxConfig = Join-Path $env:APPDATA 'com.flux.launcher\flux.config.json'
$fluxConfigSaved = Join-Path $env:TEMP 'flux-verify-config-backup.json'
$fluxConfigWasThere = Test-Path $fluxConfig

function Restore-FluxProfile {
    if (-not (Test-Path $fluxConfigSaved)) { return }
    if ($fluxConfigWasThere) {
        Copy-Item $fluxConfigSaved $fluxConfig -Force
    } else {
        Remove-Item $fluxConfig -Force -ErrorAction SilentlyContinue
    }
    Remove-Item $fluxConfigSaved -Force -ErrorAction SilentlyContinue
    "restored the profile that was here before this run"
}

if ($fluxConfigWasThere) {
    Copy-Item $fluxConfig $fluxConfigSaved -Force
} else {
    New-Item -ItemType Directory -Force (Split-Path $fluxConfig -Parent) | Out-Null
    '{}' | Out-File $fluxConfigSaved -Encoding utf8
}

# Armed the moment there is a backup to restore, and before anything is written
# over the user's file. It sat after the pinned write, which left one window -
# the `Out-File` below - where a failure took the user's settings with it and
# left this script's profile in their place.
trap { Restore-FluxProfile; break }

$pinned = [ordered]@{
    schema       = 2
    onboarded    = $true
    autostart    = $false
    widgets      = $true
    widget_cards = @('clock', 'system')
}
($pinned | ConvertTo-Json -Depth 5) | Out-File $fluxConfig -Encoding utf8
"PA-29 profile pinned: widget layer on, cards clock + system"

# Without this a Flux already running elsewhere takes the launch and this copy exits.
$env:FLUX_ALLOW_MULTIPLE = '1'
try { $proc = Start-Process $exe -PassThru }
finally { Remove-Item Env:FLUX_ALLOW_MULTIPLE -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 6
"started pid=$($proc.Id) alive=$(-not $proc.HasExited)"

$hwnd = [W]::FindByTitle('Flux', [uint32]$proc.Id)
"window handle: $hwnd"
Report 'after launch (should be hidden)' $hwnd

# --- hotkey opens the overlay ---
Send-FluxHotkeyChord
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
Send-FluxHotkeyChord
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
# entrance-eligible paint - SendInput's own delivery and this script's polling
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
    Send-FluxHotkeyChord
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

# PA-29, summed over the process tree rooted at flux.exe and including the
# msedgewebview2.exe children. The tree walk is the same rule
# `perf.rs::sum_tree` applies.
#
# Two figures, because the requirement names two different things and they are
# not close. Its prose and its table both say **resident** - "idle resident
# memory", "private working set" - and its acceptance names
# `GetProcessMemoryInfo`'s `PrivateUsage`, which is private *commit*: address
# space this tree has reserved, whether or not any of it is in RAM. On a
# WebView2 tree the gap is roughly two to one and almost all of it sits in the
# GPU process, which commits about 100 MB and keeps under 20 MB of it resident.
# The first release reading quoted the commit figure against a ceiling written
# for the resident one, which is most of why it read as a fourfold breach.
#
# So both are taken and both are reported. `WorkingSetPrivate`, off the process
# performance counters, is the resident private number - the one Task Manager
# shows as "Memory (private working set)" - and it is the one the ceiling below
# is applied to, because it is the one the budget is written in.
function Get-TreeBytes([int]$rootPid) {
    $all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId
    $resident = @{}
    Get-CimInstance Win32_PerfRawData_PerfProc_Process |
        ForEach-Object { $resident[[int]$_.IDProcess] = [long]$_.WorkingSetPrivate }
    $seen = @{}
    $queue = New-Object System.Collections.Generic.Queue[int]
    $queue.Enqueue($rootPid)
    $commit = [long]0
    $private = [long]0
    $count = 0
    $unsampled = New-Object System.Collections.Generic.List[string]
    while ($queue.Count -gt 0) {
        $pid2 = $queue.Dequeue()
        if ($seen.ContainsKey($pid2)) { continue }
        $seen[$pid2] = $true
        try {
            $p = Get-Process -Id $pid2 -ErrorAction Stop
            $commit += [long]$p.PrivateMemorySize64
            if ($resident.ContainsKey($pid2)) {
                $private += $resident[$pid2]
            } else {
                # A live process with no counter sample. This used to add its
                # commit and none of its resident bytes, which lowers the gated
                # number by however much that process was holding - the gate
                # failing open, and silently. Named here and failed below.
                #
                # Collected rather than printed: everything a PowerShell
                # function writes is part of what it returns, and a stray string
                # in here would arrive as the first element of `$tree`.
                $unsampled.Add("pid $pid2 ($($p.ProcessName))") | Out-Null
            }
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
    return @{ bytes = $private; commit = $commit; processes = $count; unsampled = $unsampled }
}

"idling $idleSeconds s before the PA-29 sample"
Start-Sleep -Seconds $idleSeconds
$tree = Get-TreeBytes $proc.Id
"PA-29 idle resident memory, UI tree: $($tree.bytes) bytes over $($tree.processes) processes"
"PA-29 private commit, same tree: $($tree.commit) bytes (reported, not gated)"

# A process the counter set did not carry contributed its commit and none of
# its resident bytes, so the gated number came out lower than the tree really
# is. That is the gate failing open, and the number it produces is worth less
# than no number, because it is filed as a pass. The run fails instead.
$pa29Unsampled = $tree.unsampled.Count -gt 0
if ($pa29Unsampled) {
    "PA-29 UNSAMPLED: {0} of {1} processes in the tree had no resident sample, so the figure above is short by whatever they were holding." -f `
        $tree.unsampled.Count, $tree.processes
    foreach ($entry in $tree.unsampled) { "  $entry" }
}

# The gate. 150 MB is PA-29's ceiling and 200 MB its hard fail; a run that is
# over the ceiling is a run that must not be quietly filed as a pass, so it is
# said here and the script leaves non-zero at the end.
$PA29_CEILING = 150MB
$pa29Breached = $tree.bytes -gt $PA29_CEILING
if ($pa29Breached) {
    "PA-29 BREACH: {0:N1} MB resident against a {1:N0} MB ceiling, over {2} processes." -f `
        ($tree.bytes / 1MB), ($PA29_CEILING / 1MB), $tree.processes
} else {
    "PA-29 inside its ceiling: {0:N1} MB of {1:N0} MB." -f ($tree.bytes / 1MB), ($PA29_CEILING / 1MB)
}

# WS-59 (d) / 8.2: idle CPU with the hooks installed, over one core, with the
# overlay hidden. The budget is 0.5 % and the window is 60 s.
#
# Sampled here rather than in a script of its own because the idle this needs
# is the idle PA-29 just waited out: a second run would have to spend another
# ten minutes reaching the same state. `% Processor Time` from the performance
# counters is per-core-summed, so it is divided by the core count to become the
# share of one core the budget is written in.
#
# Every process in the tree counts, for the same reason PA-29 sums it: the
# WebView2 children are Flux's cost whatever their image name says. The counter
# path is by instance name, and several `msedgewebview2` instances get the
# `#1`, `#2` suffixes, so the instances are resolved from the live PIDs through
# the `ID Process` counter rather than guessed from the names.
$cpuWindow = if ($env:FLUX_PERF_CPU_SECONDS) { [int]$env:FLUX_PERF_CPU_SECONDS } else { 60 }
$cores = [int]$env:NUMBER_OF_PROCESSORS
if ($cores -lt 1) { $cores = 1 }

function Get-TreePids([int]$rootPid) {
    $all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId
    $seen = New-Object System.Collections.Generic.List[int]
    $queue = New-Object System.Collections.Generic.Queue[int]
    $queue.Enqueue($rootPid)
    while ($queue.Count -gt 0) {
        $next = $queue.Dequeue()
        if ($seen.Contains($next)) { continue }
        $seen.Add($next)
        foreach ($child in $all | Where-Object { $_.ParentProcessId -eq $next }) {
            $queue.Enqueue([int]$child.ProcessId)
        }
    }
    return $seen
}

# PID to counter instance, via `ID Process`. Two processes with one image name
# share a counter name and are told apart only by this, so a lookup by name
# would charge Flux for somebody else's Edge.
function Get-InstanceForPid([int]$target) {
    try {
        $ids = (Get-Counter '\Process(*)\ID Process' -ErrorAction Stop).CounterSamples
    } catch { return $null }
    foreach ($sample in $ids) {
        if ([int]$sample.CookedValue -eq $target) {
            return ($sample.Path -replace '.*\\process\(', '') -replace '\).*', ''
        }
    }
    return $null
}

"sampling idle CPU over $cpuWindow s across $cores cores (WS-59)"
$treePids = Get-TreePids $proc.Id
$paths = @()
foreach ($treePid in $treePids) {
    $instance = Get-InstanceForPid $treePid
    if ($instance) { $paths += "\Process($instance)\% Processor Time" }
}

$idleCpu = $null
$cpuSampleCount = 0
if ($paths.Count -eq 0) {
    "WS-59: no counter instance resolved for the flux.exe tree; idle CPU is not measured."
} else {
    try {
        # One sample per second across the window, then the mean: a single
        # two-point reading is one scheduling quantum wide and reports whatever
        # happened to run in it.
        $counter = Get-Counter -Counter $paths -SampleInterval 1 -MaxSamples $cpuWindow -ErrorAction Stop
        $perSample = foreach ($set in $counter.CounterSamples | Group-Object Timestamp) {
            ($set.Group | Measure-Object -Property CookedValue -Sum).Sum / $cores
        }
        $cpuSampleCount = @($perSample).Count
        $idleCpu = ($perSample | Measure-Object -Average).Average
        "WS-59 idle CPU: {0:N4} % of one core over {1} samples (budget 0.5 %)" -f $idleCpu, $cpuSampleCount
    } catch {
        "WS-59: Get-Counter failed ($($_.Exception.Message)); idle CPU is not measured."
    }
}

# The numbers go into `perf-report.local.json` through `scripts/perf-field.mjs`,
# which is the writer `benchOutput.ts` documents this script as using.
#
# It used to hand-serialise the *tracked* `perf-report.json` here instead, and
# that was wrong twice over. It wrote the committed file, so a release run left
# the one report a reviewer reads modified without `perf:promote` ever being
# invoked - the exact thing the local file exists to prevent - and it bypassed
# `perf:promote`'s SI-95 regression check on the way past. And it was a second
# serialiser for a file with four authors: it emitted PowerShell's
# `ConvertTo-Json` key order against `benchOutput`'s sorted order, so the
# tracked file's bytes churned wholesale on a run that moved no number, and it
# stamped no per-field `at` or `commit`, so PA-28's figure arrived in the report
# with no way to tell which build produced it.
#
# `perf:promote` remains the one step that turns any of this into a tracked
# number, and it is deliberately not run from here: RL-1 forbids publishing a
# figure a fixed runner did not produce, and this script runs on a desk.
$fieldWriter = Join-Path $PSScriptRoot 'perf-field.mjs'

function Set-Field($name, $value, $samples) {
    if ($null -eq $value) {
        "$name : not measured, so nothing is written (RL-1)"
        return
    }
    & node --experimental-strip-types $fieldWriter $name ([double]$value) ([int]$samples)
    if ($LASTEXITCODE -ne 0) { throw "perf-field rejected $name" }
}

function Set-Note($text) {
    & node --experimental-strip-types $fieldWriter --note $text
    if ($LASTEXITCODE -ne 0) { throw 'perf-field rejected a note' }
}

Set-Field 'cold_invoke_p50' $coldP50 $samples.Count
Set-Field 'cold_invoke_p99' $coldP99 $samples.Count
# RL-1: a field this run could not measure is absent, never a number that is
# known to be short. A tree with an unsampled process is exactly that.
if ($pa29Unsampled) {
    Set-Note "PA-29's working set was not recorded: $($tree.unsampled.Count) of $($tree.processes) processes in the tree had no resident counter sample."
} else {
    Set-Field 'idle_memory_ui_tree_bytes' $tree.bytes $tree.processes
}
Set-Field 'idle_cpu_percent' $idleCpu $cpuSampleCount

Set-Note "PA-28's numbers here are the scripted outside view (hotkey sent to overlay visible and foreground), which bounds the in-app instrumentation from above."
Set-Note "PA-29 sampled after $idleSeconds s idle; the requirement asks for 600 s."
Set-Note "PA-29's figure is resident private bytes (WorkingSetPrivate) over the tree, with the widget layer pinned to the shipped default cards; the same tree's private commit was $($tree.commit) bytes."
Set-Note "WS-59's idle CPU is the flux.exe tree's share of one core over $cpuWindow s with the overlay hidden; anything else running on the desk is inside the reading."

"wrote perf-report.local.json; 'npm run perf:promote' publishes it, on a machine RL-1 allows"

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

Restore-FluxProfile

if ($pa29Unsampled) {
    ""
    "verify-release: PA-29's tree was measured with $($tree.unsampled.Count) process(es) missing from the resident counters, so the number it produced is not the tree. This run is a failure."
    exit 1
}

if ($pa29Breached) {
    ""
    "verify-release: PA-29 is over its ceiling, so this run is a failure."
    exit 1
}
