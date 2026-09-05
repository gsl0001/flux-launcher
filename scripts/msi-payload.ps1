# PA-30's installed footprint: the files an MSI writes, and the size of each.
#
#   powershell -ExecutionPolicy Bypass -File scripts\msi-payload.ps1 -Msi <path>
#   powershell ... -Msi <path> -TotalOnly     # just the number, for a gate
#
# The requirement is "the sum of file sizes under `%ProgramFiles%\Flux\` after
# install", and until 0.2 produced its first MSI there was nothing to ask, so
# CI weighed `target/release` as a stand-in and named the files it thought
# shipped. Both halves of that guess were wrong the moment a bundle existed to
# check them against: it excluded `flux-testwin.exe`, which `tauri build` does
# bundle, and it counted `resources\icon.ico`, which is not installed as a file.
# A list of names kept by hand beside a bundler that keeps its own is a list
# that drifts, so this asks the bundle.
#
# Read through the Windows Installer COM API rather than by unpacking. `msiexec
# /a` would do it, but it detaches from the shell that starts it, so a step
# would have to poll for an administrative image to finish appearing; and 7-Zip
# reads the cabinet but reports the File table's *keys* as names, so the output
# cannot be read by a person. The `File` table is the authority for both the
# name and the size, and reading it installs nothing and elevates nothing.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string] $Msi,
    [switch] $TotalOnly,
    # Prints the package's `ProductVersion` and nothing else. The weigh-in steps
    # use it to refuse a bundle that is not this checkout's: a developer's
    # `target/release/bundle/msi/` keeps every MSI it has ever built, the glob
    # takes them all, and a 0.1.0 installer left there in August was still being
    # weighed and reported as the current build's size.
    [switch] $ProductVersionOnly
)

$ErrorActionPreference = 'Stop'

$path = (Resolve-Path -LiteralPath $Msi).Path

# Late-bound throughout: `WindowsInstaller.Installer` is a COM object whose
# members PowerShell 5.1 cannot see through the runtime-callable wrapper, so a
# plain `$db.OpenView(...)` fails with "method not found" on exactly the calls
# that matter.
$installer = New-Object -ComObject WindowsInstaller.Installer
$db = $installer.GetType().InvokeMember(
    'OpenDatabase', 'InvokeMethod', $null, $installer, @($path, 0))
if ($ProductVersionOnly) {
    $q = $db.GetType().InvokeMember('OpenView', 'InvokeMethod', $null, $db,
        @("SELECT ``Value`` FROM ``Property`` WHERE ``Property`` = 'ProductVersion'"))
    $q.GetType().InvokeMember('Execute', 'InvokeMethod', $null, $q, $null) | Out-Null
    $row = $q.GetType().InvokeMember('Fetch', 'InvokeMethod', $null, $q, $null)
    if ($null -eq $row) { throw "no ProductVersion in $path" }
    $row.GetType().InvokeMember('StringData', 'GetProperty', $null, $row, @(1))
    exit 0
}

$view = $db.GetType().InvokeMember(
    'OpenView', 'InvokeMethod', $null, $db, @('SELECT `FileName`, `FileSize` FROM `File`'))
$view.GetType().InvokeMember('Execute', 'InvokeMethod', $null, $view, $null) | Out-Null

$total = 0
while ($true) {
    $rec = $view.GetType().InvokeMember('Fetch', 'InvokeMethod', $null, $view, $null)
    if ($null -eq $rec) { break }
    $name = $rec.GetType().InvokeMember('StringData', 'GetProperty', $null, $rec, @(1))
    $size = [int]$rec.GetType().InvokeMember('IntegerData', 'GetProperty', $null, $rec, @(2))
    # `FileName` is `short|long` where the two differ. The long one is what
    # lands on disk on anything since Windows 95.
    if ($name -match '\|') { $name = $name.Split('|')[1] }
    if (-not $TotalOnly) { "{0,10}  {1}" -f $size, $name }
    $total += $size
}

if ($TotalOnly) { "$total" } else { "TOTAL $total" }
