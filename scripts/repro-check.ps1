# PA-62 on a desk: link `flux.exe` N times from a clean package and compare.
#
# The CI `reproducible` job does this twice. This does it as many times as asked,
# because the defect it was written to chase was intermittent — five links of one
# commit produced three distinct binaries — and two passes agreeing is not
# evidence when a third disagrees. It reports the distinct hashes, and for each
# pair that differs the byte offsets `fc /b` found, which is what says whether a
# difference is the PE content hash or ten thousand relocations.
#
# Run from the repo root with the frontend already built (`npm run build`):
# `tauri-build`'s codegen reads `../dist`, and a plain `cargo build` does not
# produce it.
#
# Deliberately sets no RUSTFLAGS, for the reason the CI job gives: cargo replaces
# `src-tauri/.cargo/config.toml`'s `rustflags` with the environment variable
# rather than merging, so an export here would drop `/Brepro` and measure a
# binary nobody ships.

[CmdletBinding()]
param(
    [int]$Passes = 2,
    # Where the linked binaries are kept, so a failing run can be picked apart
    # after the fact rather than re-measured.
    [string]$OutDir = "$env:TEMP\flux-repro"
)

$ErrorActionPreference = 'Stop'

if ($env:RUSTFLAGS) {
    throw "RUSTFLAGS is set ($env:RUSTFLAGS). It replaces src-tauri/.cargo/config.toml rather than adding to it, so this would measure a binary the shipped build does not produce."
}

$repo = Split-Path -Parent $PSScriptRoot
$tauri = Join-Path $repo 'src-tauri'

if (-not (Test-Path (Join-Path $repo 'dist'))) {
    throw "No dist/. Run `npm run build` first: tauri-build's codegen reads it."
}

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$results = @()
for ($i = 1; $i -le $Passes; $i++) {
    Write-Host "== pass $i/$Passes =="
    Push-Location $tauri
    try {
        $sw = [Diagnostics.Stopwatch]::StartNew()
        # cargo writes its progress to stderr, and Windows PowerShell turns a
        # native command's stderr into error records when the stream is
        # redirected, which under `Stop` aborts the run on "Removed 42 files".
        # The exit code is the only failure signal worth reading here.
        $prior = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            & cargo clean --release -p flux
            if ($LASTEXITCODE -ne 0) { throw "cargo clean failed on pass $i" }
            & cargo build --release --locked --bin flux
            if ($LASTEXITCODE -ne 0) { throw "cargo build failed on pass $i" }
        } finally {
            $ErrorActionPreference = $prior
        }
        $sw.Stop()
    } finally {
        Pop-Location
    }

    $exe = Join-Path $tauri 'target\release\flux.exe'
    $kept = Join-Path $OutDir "flux-$i.exe"
    Copy-Item $exe $kept -Force
    $hash = (Get-FileHash $kept -Algorithm SHA256).Hash
    $size = (Get-Item $kept).Length
    $results += [pscustomobject]@{
        Pass    = $i
        Sha256  = $hash
        Bytes   = $size
        Seconds = [math]::Round($sw.Elapsed.TotalSeconds, 1)
        Path    = $kept
    }
    Write-Host ("pass {0}: {1}  {2:N0} B  {3:N1}s" -f $i, $hash, $size, $sw.Elapsed.TotalSeconds)
}

Write-Host ''
$results | Format-Table Pass, Sha256, Bytes, Seconds -AutoSize | Out-String | Write-Host

$distinct = $results.Sha256 | Sort-Object -Unique
Write-Host ("{0} distinct binar{1} from {2} clean link{3}." -f
    $distinct.Count, $(if ($distinct.Count -eq 1) { 'y' } else { 'ies' }),
    $Passes, $(if ($Passes -eq 1) { '' } else { 's' }))

if ($distinct.Count -eq 1) {
    Write-Host 'PA-62: reproducible across these passes.'
    exit 0
}

# `fc /b` prints one line per differing byte, so the count is the interesting
# number and the first few offsets say where it starts.
$first = $results[0]
foreach ($r in $results | Select-Object -Skip 1) {
    if ($r.Sha256 -eq $first.Sha256) { continue }
    Write-Host ''
    Write-Host ("--- pass {0} vs pass {1} ---" -f $first.Pass, $r.Pass)
    $ErrorActionPreference = 'Continue'
    $diff = & cmd.exe /c "fc.exe /b `"$($first.Path)`" `"$($r.Path)`""
    $lines = @($diff | Where-Object { $_ -match '^[0-9A-F]{8}:' })
    Write-Host ("{0} differing bytes" -f $lines.Count)
    $lines | Select-Object -First 20 | ForEach-Object { Write-Host "  $_" }
    if ($lines.Count -gt 20) { Write-Host '  ...' }
}

Write-Host ''
Write-Host 'PA-62: NOT reproducible.'
exit 1
