# PA-12: where an MSI installs to, read out of the package rather than by
# installing it.
#
#   powershell -ExecutionPolicy Bypass -File scripts\msi-layout.ps1 -Msi <path>
#
# PA-12's acceptance is that a scripted install "places `flux.exe` and
# `flux-indexer.exe` in `C:\Program Files\Flux\` [...] and creates no files under
# `%LocalAppData%\Programs` or `%LocalAppData%\Flux\`". A per-machine install
# needs elevation, so on a machine where nobody can answer the UAC prompt the
# question can still be settled from the package: the `Directory` table is the
# tree the install writes, and `ProgramFiles64Folder` versus `LocalAppDataFolder`
# at its root is the difference the requirement turns on.
#
# This is not a substitute for the install. It is what can be checked without
# one, and it fails the same way the install would: an NSIS-style per-user
# default shows up here as a `LocalAppDataFolder` root.
[CmdletBinding()]
param([Parameter(Mandatory = $true)][string] $Msi)

$ErrorActionPreference = 'Stop'
$path = (Resolve-Path -LiteralPath $Msi).Path

# Late-bound: see scripts/msi-payload.ps1 for why.
$installer = New-Object -ComObject WindowsInstaller.Installer
$db = $installer.GetType().InvokeMember('OpenDatabase', 'InvokeMethod', $null, $installer, @($path, 0))

function Read-Table([string] $sql, [int] $columns) {
    $view = $db.GetType().InvokeMember('OpenView', 'InvokeMethod', $null, $db, @($sql))
    $view.GetType().InvokeMember('Execute', 'InvokeMethod', $null, $view, $null) | Out-Null
    $rows = @()
    while ($true) {
        $rec = $view.GetType().InvokeMember('Fetch', 'InvokeMethod', $null, $view, $null)
        if ($null -eq $rec) { break }
        $row = @()
        for ($i = 1; $i -le $columns; $i++) {
            $row += $rec.GetType().InvokeMember('StringData', 'GetProperty', $null, $rec, @($i))
        }
        $rows += , $row
    }
    return $rows
}

'--- Property ---'
foreach ($row in Read-Table 'SELECT `Property`, `Value` FROM `Property`' 2) {
    if ($row[0] -in @('ProductName', 'ProductVersion', 'Manufacturer', 'ALLUSERS',
                      'INSTALLDIR', 'WixShellExecTarget', 'ProductCode', 'UpgradeCode')) {
        "  {0} = {1}" -f $row[0], $row[1]
    }
}

'--- Directory tree ---'
$dirs = @{}
foreach ($row in Read-Table 'SELECT `Directory`, `Directory_Parent`, `DefaultDir` FROM `Directory`' 3) {
    $dirs[$row[0]] = @{ parent = $row[1]; name = $row[2] }
}
function Resolve-Path2([string] $key) {
    $parts = @()
    $seen = @{}
    while ($key -and $dirs.ContainsKey($key) -and -not $seen.ContainsKey($key)) {
        $seen[$key] = $true
        $name = $dirs[$key].name
        if ($name -match '\|') { $name = $name.Split('|')[1] }
        if ($name -ne '.' -and $name -ne 'SourceDir') { $parts = , $name + $parts }
        $key = $dirs[$key].parent
    }
    if ($key) { $parts = , "[$key]" + $parts }
    return ($parts -join '\')
}
foreach ($key in $dirs.Keys | Sort-Object) {
    "  {0,-24} -> {1}" -f $key, (Resolve-Path2 $key)
}

'--- Component destinations ---'
foreach ($row in Read-Table 'SELECT `Component`, `Directory_` FROM `Component`' 2) {
    "  {0,-24} -> {1}" -f $row[0], (Resolve-Path2 $row[1])
}
