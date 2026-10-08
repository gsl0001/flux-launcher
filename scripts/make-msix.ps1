# Packs the Microsoft Store build: target\msix\Flux_<version>_x64.msix, from the
# release flux.exe and src-tauri\msix\AppxManifest.xml.
#
# The three identity values come from Partner Center › your app › Product
# identity. Until the name is reserved, the defaults below make a package that
# installs locally with Developer Mode on:
#   Add-AppxPackage -Register src-tauri\target\msix\layout\AppxManifest.xml
# The Store signs what it publishes, so the .msix is uploaded unsigned.
#
#   .\scripts\make-msix.ps1 -IdentityName 1234Name.Flux -Publisher "CN=..." -PublisherDisplayName "..."
param(
  [string]$IdentityName = "Flux.Dev",
  [string]$Publisher = "CN=FluxDev",
  [string]$PublisherDisplayName = "Flux",
  [switch]$SkipBuild
)
$ErrorActionPreference = "Stop"
$root = Resolve-Path (Join-Path $PSScriptRoot "..")
$tauri = Join-Path $root "src-tauri"

# The package version is four numbers and the Store requires the last to be 0.
$version = (Get-Content (Join-Path $tauri "Cargo.toml") | Select-String '^version = "(.+)"').Matches[0].Groups[1].Value
$msixVersion = "$version.0"

if (-not $SkipBuild) {
  Push-Location $root
  npm run build
  if ($LASTEXITCODE) { throw "frontend build failed" }
  Pop-Location
  Push-Location $tauri
  cargo build --release --locked --bin flux
  if ($LASTEXITCODE) { throw "cargo build failed" }
  Pop-Location
}

$out = Join-Path $tauri "target\msix"
$layout = Join-Path $out "layout"
if (Test-Path $layout) { Remove-Item -Recurse -Force $layout }
New-Item -ItemType Directory -Force (Join-Path $layout "Assets"), (Join-Path $layout "resources") | Out-Null

Copy-Item (Join-Path $tauri "target\release\flux.exe") $layout
Copy-Item (Join-Path $tauri "resources\settings-index.json") (Join-Path $layout "resources")
foreach ($logo in "StoreLogo", "Square44x44Logo", "Square150x150Logo") {
  Copy-Item (Join-Path $tauri "icons\$logo.png") (Join-Path $layout "Assets")
}

(Get-Content -Raw (Join-Path $tauri "msix\AppxManifest.xml")).
  Replace('$IdentityName$', $IdentityName).
  Replace('$Publisher$', [Security.SecurityElement]::Escape($Publisher)).
  Replace('$PublisherDisplayName$', [Security.SecurityElement]::Escape($PublisherDisplayName)).
  Replace('$Version$', $msixVersion) |
  Set-Content -Encoding utf8 (Join-Path $layout "AppxManifest.xml")

$makeappx = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\makeappx.exe" |
  Sort-Object FullName -Descending | Select-Object -First 1
if (-not $makeappx) { throw "makeappx.exe not found; install the Windows 10/11 SDK" }

$msix = Join-Path $out "Flux_${version}_x64.msix"
& $makeappx.FullName pack /d $layout /p $msix /o
if ($LASTEXITCODE) { throw "makeappx failed" }
"Packed $msix"
