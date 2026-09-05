# Sends Flux's global hotkey chord, for the scripts that have to press it.
#
#   . "$PSScriptRoot\lib\hotkey-input.ps1"
#   Send-FluxHotkeyChord
#
# ---------------------------------------------------------------------------
# Why this exists
# ---------------------------------------------------------------------------
#
# `[System.Windows.Forms.SendKeys]::SendWait('^ ')` does not fire a
# `RegisterHotKey` chord on this machine. Measured 2026-09-05: fifty scripted
# invocations in `verify-release.ps1` all timed out at three seconds with the
# overlay never becoming visible, while Flux's own log showed the shortcut
# registered and the app healthy throughout (PA-28, docs/KNOWN-ISSUES.md 6.4).
# `verify-first-keystroke.ps1` used the same call, so PA-32's twenty-run
# acceptance was pressing a key nothing received.
#
# SendKeys' default journal-playback mode posts `WM_KEYDOWN`/`WM_KEYUP` into a
# thread's message queue. `RegisterHotKey` is not fed from there: the hotkey is
# matched by the raw input layer against the keyboard state, and it delivers
# `WM_HOTKEY` itself. A posted message never reaches that layer, so the chord is
# never matched.
#
# `SendInput` is the injection path that does reach it: it enters at the same
# point a physical key does, which is the whole reason the API exists.
#
# **Scan codes, not virtual keys.** With `KEYEVENTF_SCANCODE` the injected event
# carries the hardware code and the layout maps it, exactly as a real keyboard's
# does; a virtual-key-only event is translated later and some layers see a
# different picture of the modifier state. `MapVirtualKey` is what turns the two
# virtual keys into the scan codes for the layout actually loaded, rather than
# writing 0x1D and 0x39 down and hoping.
#
# **Posting `WM_HOTKEY` is not an option and is deliberately not offered here.**
# It would bypass the registration entirely: the test would prove that Flux's
# handler runs when told to, which nobody doubts, and would say nothing about
# whether Windows delivers the chord the user presses. That is the whole
# assertion.
#
# Verification aid, not part of the app; safe to delete with its callers.

if (-not ('FluxHotkeyInput' -as [type])) {
    # 64-bit only, and checked rather than assumed: `INPUT`'s union sits at
    # offset 8 and the structure is 40 bytes on x64, 4 and 28 on x86. A wrong
    # `cbSize` makes `SendInput` return 0 and inject nothing, which would read
    # as "the chord still does not work" rather than as a broken struct.
    if ([IntPtr]::Size -ne 8) {
        throw "hotkey-input.ps1 needs 64-bit PowerShell; this one is $([IntPtr]::Size * 8)-bit."
    }

    Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class FluxHotkeyInput {
    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    // The union of MOUSEINPUT / KEYBDINPUT / HARDWAREINPUT, laid out for x64:
    // the widest member is MOUSEINPUT at 32 bytes, aligned to 8 after the
    // 4-byte type, so the structure is 40 bytes with the union at offset 8.
    [StructLayout(LayoutKind.Explicit, Size = 40)]
    public struct INPUT {
        [FieldOffset(0)] public uint type;
        [FieldOffset(8)] public KEYBDINPUT ki;
    }

    const uint INPUT_KEYBOARD = 1;
    const uint KEYEVENTF_KEYUP = 0x0002;
    const uint KEYEVENTF_SCANCODE = 0x0008;
    const uint MAPVK_VK_TO_VSC = 0;

    [DllImport("user32.dll", SetLastError = true)]
    static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll")]
    static extern uint MapVirtualKeyW(uint uCode, uint uMapType);

    static INPUT Key(ushort scan, bool up) {
        var input = new INPUT();
        input.type = INPUT_KEYBOARD;
        // wVk stays 0: with KEYEVENTF_SCANCODE the scan code is the event, and
        // a virtual key set beside it is the one Windows uses instead.
        input.ki.wScan = scan;
        input.ki.dwFlags = KEYEVENTF_SCANCODE | (up ? KEYEVENTF_KEYUP : 0);
        return input;
    }

    /// <summary>
    /// Presses modifier+key and releases them in the order a person does:
    /// modifier down, key down, key up, modifier up. One SendInput call, so
    /// nothing can be scheduled between the two down events and see a chord
    /// half pressed.
    /// </summary>
    public static void Chord(ushort modifierVk, ushort keyVk) {
        ushort modScan = (ushort)MapVirtualKeyW(modifierVk, MAPVK_VK_TO_VSC);
        ushort keyScan = (ushort)MapVirtualKeyW(keyVk, MAPVK_VK_TO_VSC);
        if (modScan == 0 || keyScan == 0) {
            throw new InvalidOperationException(
                "MapVirtualKey found no scan code for the chord on this layout");
        }
        var inputs = new[] {
            Key(modScan, false), Key(keyScan, false),
            Key(keyScan, true), Key(modScan, true),
        };
        uint sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
        if (sent != inputs.Length) {
            throw new Win32Exception(Marshal.GetLastWin32Error(),
                "SendInput injected " + sent + " of " + inputs.Length + " events");
        }
    }
}
'@
}

# `FluxConfig::default().hotkey` is Ctrl+Space. VK_CONTROL is 0x11 and VK_SPACE
# is 0x20; they are parameters so a rebound chord can be driven by the same
# helper rather than by a second copy of it.
function Send-FluxHotkeyChord {
    [CmdletBinding()]
    param(
        [uint16] $ModifierVk = 0x11,
        [uint16] $KeyVk = 0x20
    )
    [FluxHotkeyInput]::Chord($ModifierVk, $KeyVk)
}
