# Packs the Microsoft Store build: target\msix\Flux_<version>_x64.msix, from the
# release flux.exe and src-tauri\msix\AppxManifest.xml.
#
# The defaults are the reserved Store identity, from Partner Center ›
# Flux-Launcher › Product identity. The Store signs what it publishes, so the
# .msix is uploaded unsigned. To try the package locally, turn on Developer Mode
# and register the unpacked layout:
#   Add-AppxPackage -Register src-tauri\target\msix\layout\AppxManifest.xml
param(
  [string]$IdentityName = "Gsl0001.Flux-Launcher",
  [string]$Publisher = "CN=7712DD07-531D-44A2-829D-9364A7627410",
  [string]$PublisherDisplayName = "Gsl0001",
  [switch]$SkipBuild,
  [switch]$StoreUpload
)
$ErrorActionPreference = "Stop"
$root = Resolve-Path (Join-Path $PSScriptRoot "..")
$tauri = Join-Path $root "src-tauri"

# The package version is four numbers and the Store requires the last to be 0.
$version = (Get-Content (Join-Path $tauri "Cargo.toml") | Select-String '^version = "(.+)"').Matches[0].Groups[1].Value
$msixVersion = "$version.0"

# Through the Tauri CLI, never a bare `cargo build --release`: the CLI is what
# turns on `tauri/custom-protocol`. Without it the exe loads its page from the
# dev server at localhost:1420, the release navigation guard refuses that, and
# every window opens full-screen and empty — which is how 0.2.0 shipped.
if (-not $SkipBuild) {
  Push-Location $root
  npm run tauri -- build --no-bundle
  if ($LASTEXITCODE) { throw "tauri build failed" }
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

if ($StoreUpload) {
  $pdb = Join-Path $tauri "target\release\flux.pdb"
  if (-not (Test-Path -LiteralPath $pdb -PathType Leaf)) {
    throw "The Store upload requires flux.pdb from the same build as flux.exe."
  }

  # The Store reads public symbols from the .appxsym beside the MSIX in the upload.
  $symbols = Join-Path $out "Flux_${version}_x64.appxsym"
  Compress-Archive -LiteralPath $pdb -DestinationPath "$symbols.zip" -Force
  Move-Item -LiteralPath "$symbols.zip" -Destination $symbols -Force

  $upload = Join-Path $out "Flux_${version}_x64.msixupload"
  Compress-Archive -LiteralPath @($msix, $symbols) -DestinationPath "$upload.zip" -Force
  Move-Item -LiteralPath "$upload.zip" -Destination $upload -Force
  "Packed $upload"
}
