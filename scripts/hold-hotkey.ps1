# Holds a global shortcut so Flux cannot have it, for PA-35's `taken`
# classification, PA-36's retry and PA-39's "the tray is always a way in".
# Verification aid, not part of the app.
#
#   powershell -ExecutionPolicy Bypass -File scripts\hold-hotkey.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\hold-hotkey.ps1 -Chord Ctrl+Alt+V
#   powershell -ExecutionPolicy Bypass -File scripts\hold-hotkey.ps1 -Seconds 45
#
# It registers the chord through RegisterHotKey and holds it until a key is
# pressed in this window, or until -Seconds have passed when one is given. While
# it holds, Flux's own registration of the same chord fails and
# `get_hotkey_status` reports `taken`; on release, PA-36's retry takes the chord
# back within 35 seconds with no visit to Settings.
#
# Run it BEFORE starting Flux for the startup case, or beside a running Flux to
# watch a rebind lose the race. `scripts\verify-tray.ps1 -HoldHotkey` drives the
# whole sequence.
#
# The registration is bound to this process's message queue, so the window has
# to stay open and pumping: closing it releases the chord, which is the point.

[CmdletBinding()]
param(
    # In the same spelling Flux stores: modifiers first, one key last.
    [string] $Chord = 'Ctrl+Space',
    # 0 waits for a keypress instead.
    [int] $Seconds = 0
)

$src = @'
using System;
using System.Runtime.InteropServices;
public class Hk {
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool UnregisterHotKey(IntPtr hWnd, int id);
  public const uint ALT = 0x1, CTRL = 0x2, SHIFT = 0x4, WIN = 0x8, NOREPEAT = 0x4000;
  public static int LastError() { return Marshal.GetLastWin32Error(); }
}
'@
Add-Type -TypeDefinition $src

# ERROR_HOTKEY_ALREADY_REGISTERED. The one failure this script has to report
# differently: it means something else got there first, so holding the chord
# against Flux proves nothing.
$ALREADY = 1409

$mods = 0
$key = $null
foreach ($token in $Chord.Split('+')) {
    switch ($token.Trim().ToLowerInvariant()) {
        'ctrl'    { $mods = $mods -bor [Hk]::CTRL }
        'control' { $mods = $mods -bor [Hk]::CTRL }
        'alt'     { $mods = $mods -bor [Hk]::ALT }
        'shift'   { $mods = $mods -bor [Hk]::SHIFT }
        'win'     { $mods = $mods -bor [Hk]::WIN }
        'super'   { $mods = $mods -bor [Hk]::WIN }
        default   { $key = $token.Trim() }
    }
}
if (-not $key) { "NO KEY IN CHORD '$Chord'"; exit 2 }

# Virtual-key codes for the keys Flux's own table uses. A letter or a digit is
# its own code; the named keys are spelled the way Flux spells them.
$named = @{
    'space' = 0x20; 'enter' = 0x0D; 'tab' = 0x09; 'escape' = 0x1B; 'esc' = 0x1B;
    'left' = 0x25; 'up' = 0x26; 'right' = 0x27; 'down' = 0x28;
    'bracketleft' = 0xDB; 'bracketright' = 0xDD; 'backquote' = 0xC0;
}
$name = $key.ToLowerInvariant()
if ($named.ContainsKey($name)) {
    $vk = $named[$name]
} elseif ($key.Length -eq 1) {
    $vk = [int][char]$key.ToUpperInvariant()
} elseif ($name -match '^f([1-9]|1[0-9]|2[0-4])$') {
    $vk = 0x70 + [int]$Matches[1] - 1
} else {
    "KEY '$key' IS NOT ONE THIS HARNESS KNOWS"; exit 2
}

# MOD_NOREPEAT, exactly as Flux sets it: without it, holding the chord fires
# repeatedly and the harness looks like it is spamming the app under test.
$flags = $mods -bor [Hk]::NOREPEAT
if (-not [Hk]::RegisterHotKey([IntPtr]::Zero, 1, $flags, $vk)) {
    $err = [Hk]::LastError()
    if ($err -eq $ALREADY) {
        "CHORD ALREADY HELD BY ANOTHER PROCESS: $Chord"
    } else {
        "COULD NOT REGISTER ${Chord}: Win32 error $err"
    }
    exit 1
}

"holding $Chord (modifiers 0x{0:x}, vk 0x{1:x})" -f $flags, $vk
if ($Seconds -gt 0) {
    "releasing in $Seconds seconds"
    Start-Sleep -Seconds $Seconds
} else {
    "press any key in this window to release it"
    while (-not [System.Console]::KeyAvailable) { Start-Sleep -Milliseconds 200 }
    [System.Console]::ReadKey($true) | Out-Null
}

[Hk]::UnregisterHotKey([IntPtr]::Zero, 1) | Out-Null
"released $Chord"
