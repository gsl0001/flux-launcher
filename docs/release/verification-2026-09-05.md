# Live verification, 2026-09-05

The manual matrix and the three accessibility requirements that need a
running app, run once, on a real desktop, and written down. Every row below
was executed on the date in the title. Nothing here is a reading of the code:
where a row says PASS there is a measurement or a screenshot under
`docs/release/evidence/` behind it, and where it says BLOCKED there is a
reason a person can act on.

## The machine

| | |
| --- | --- |
| OS | Windows 11 Home, 10.0.26200 (build 26200) |
| GPU | NVIDIA GeForce RTX 5060 Ti, driver 32.0.16.1088. No Intel graphics stack. |
| Displays | Primary 3840x2160 panel, Windows desktop bounds 2560x1440; second display 2560x1080 at x=3840 |
| Scaling | `AppliedDPI` 144 (150 %). Flux's fullscreen webview reported a 2099x1181 CSS viewport at `devicePixelRatio` 1.83. |
| Build | `feat/production-h1` at `b5a719d`, debug (`npm run tauri dev`). Two other agent sessions were working on this machine at the same time, so the debug build was used deliberately: no release `flux.exe` was running at any point, and none was started. |
| Driver | WebView2 started with `--remote-debugging-port=9222`; every measurement and every screenshot is CDP against the live webview, so the numbers are the app's own layout rather than a jsdom stand-in |

Two fix commits landed between the first and second measurement:
`718fa76` (AX-9 target sizes) and `a2c2518` (AX-11 rail, AX-6 tokens).
"before" numbers are `b5a719d`; "after" numbers are `a2c2518`.

### One measurement artefact, named once

At `devicePixelRatio` 1.83 a box whose CSS height is exactly 24 px measures
23.992 px, because layout snaps to device pixels and rounds down by a
fraction. Every sweep below therefore fails a box at **23.5 px**, not 24.
The gap between that tolerance and the smallest real shortfall found (20 px)
is wide enough that nothing borderline is hiding in it.

---

## Manual matrix (WS-60)

| # | Case | Result | Evidence |
| --- | --- | --- | --- |
| 1 | Elevated Task Manager, unelevated Flux | **BLOCKED** | Needs one interactive UAC consent, which this session cannot give |
| 2 | Elevated Task Manager, `uiAccess` build | N/A (0.2) | Needs a signed binary in a trusted location |
| 3 | UWP: Settings, Calculator, Store | **PASS** | Below |
| 4 | Suspended UWP ghost | **PASS** | Below |
| 5 | Window on virtual desktop 2 | **PASS** | `row5-another-desktop-badge.png` |
| 6 | Fullscreen game (exclusive) | N/A (0.2) | Placement is Horizon 2 |
| 7 | Borderless fullscreen game | N/A (0.2) | Placement is Horizon 2 |
| 8 | Chromium/Electron preview | **PASS** | `row8-chromium-preview.jpg` |
| 9 | WGC border | **PASS** (wording) | `row9-previews-wording.png` |
| 10 | Dock / undock | N/A (0.2) | Layout profiles are Horizon 2 |
| 11 | Sleep / resume | N/A (0.2) | Layout profiles are Horizon 2 |
| 12 | Multi-DPI drag | N/A (0.2) | Placement is Horizon 2 |
| 13 | Intel driver conflict | **BLOCKED** | This desk has no Intel graphics stack |
| 14 | Screen readers | **PARTIAL** | Below |

### Row 1, elevated Task Manager. BLOCKED

Task Manager was started (`Start-Process taskmgr`) and Flux listed it, but
`list_windows` returned `restricted: false` for it: started from an
unelevated shell it runs at medium integrity, so its exe path reads and
Flux is right not to badge it. Producing a genuinely elevated window means
consenting to a UAC prompt, which this session may not do. Nothing else on
the desktop was elevated: `restricted` was false for all 15 windows.

To close it, a person needs one action: right-click Task Manager, "Run as
administrator", consent, then search for it in Flux and press Enter. The
row passes when the row reads `, elevated`, the switch is refused, and the
refusal carries WS-38's message.

### Row 3, UWP identity. PASS

Calculator, Microsoft Store and Settings were launched from
`shell:AppsFolder`. `list_windows` resolved all three through the
`ApplicationFrameWindow` shell to the real package process:

| Title | `exe_name` | `aumid` | icon |
| --- | --- | --- | --- |
| Calculator | `CalculatorApp` | `Microsoft.WindowsCalculator_8wekyb3d8bbwe!App` | `7d791913efd613e9.png` |
| Microsoft Store | `WinStore.App` | `Microsoft.WindowsStore_8wekyb3d8bbwe!App` | `eb19e9a46fcc2cfb.png` |
| Settings | `SystemSettings` | `windows.immersivecontrolpanel_cw5n1h2txyewy!microsoft.windows.immersivecontrolpanel` | `ac9d7edf59958bfc.png` |

None of them reported `ApplicationFrameHost`, which is what the row exists
to catch, and the three AUMIDs match the app index's own entries for the
same apps.

WS-17's suspend and resume half was run twice. Calculator was minimized,
left for 25 seconds until Windows suspended and terminated it, and
restored: same `exe_name`, same AUMID, same icon hash. It was also
relaunched after a full termination, with the same result.

### Row 4, the suspended UWP ghost. PASS

A raw `EnumWindows` pass over the same desktop found two cloaked
`Windows.UI.Core.CoreWindow` entries, "Microsoft Store" and "Windows Input
Experience", which are exactly the ghosts the row names. Neither appeared
in Flux's `list_windows` output, which listed the live
`ApplicationFrameWindow` for the Store and nothing else for it.

### Row 5, a window on virtual desktop 2. PASS

`Win+Ctrl+D` made a second desktop, Notepad was opened on it, and
`Win+Ctrl+Left` returned to desktop 1. Flux then listed the Notepad window
with `cloaked: true`, `on_current_desktop: false` and a real
`desktop_id` GUID, and the overlay row read:

> `*palette.txt, window, Notepad · Another desktop`

Activating that row switched to desktop 2 and focused the window:
`GetForegroundWindow()` returned the Notepad handle immediately after.
The extra desktop was closed again with `Win+Ctrl+F4`.

Worth recording because it looks like a defect and is not: with only one
virtual desktop, `on_current_desktop` and `desktop_id` are both `null` for
every window, because `IVirtualDesktopManager` has nothing to answer. The
filter treats `null` as "on the current desktop", which is correct, and the
fields populate the moment a second desktop exists.

### Row 8, Chromium/Electron preview. PASS

`capture_window` on the Claude window (`Chrome_WidgetWin_1`) returned a
320x136 JPEG with 60 distinct colours and a per-channel range of 201, that
is, a real frame and not a flat one. The image itself is
`row8-chromium-preview.jpg`.

A second Chromium window, ChatGPT, returned `null`. It was minimized, and
Flux never captures a minimized window by design, so that is the documented
behaviour rather than a black tile.

### Row 9, the WGC border. PASS on the wording

Per the row's own note this is a wording check, not a border check.
Settings, Windows, "Live window previews" reports `aria-checked="false"`,
so it is off by default as PA-24 says, and its description reads:

> "Keeps refreshing each window's thumbnail about once a second instead of
> taking one still per showing. Windows draws a yellow border around any
> window while it is being captured, so leaving this off is the quiet
> default."

That names the border, names the cause, and explains the default, which is
what PA-24 commits to. The on-demand still taken for row 8 left no
persistent border on the captured window.

### Row 13, the Intel driver conflict. BLOCKED

`Win32_VideoController` lists one adapter, an NVIDIA GeForce RTX 5060 Ti,
and no `Intel*Graphics` PnP device exists on the machine. The row needs a
desk with an Intel graphics stack holding `Ctrl+Alt+Arrow`.

### Row 14, screen readers. PARTIAL

03's own note says only two of WS-50's five wordings have a verb in this
build; the placement and layout three land with Horizon 2. Both built
wordings were observed live, by watching the overlay's
`aria-live="polite"` region with a `MutationObserver` while a real switch
was performed against the real window list:

| Action | Announced |
| --- | --- |
| Switch to a normal window | `Switched to claude, Claude.` |
| Switch to a minimized window | `Restored and switched to This PC - File Explorer.` |

The accessible names the same rows carried:

| Row | Accessible name |
| --- | --- |
| Live window | `Claude, window, claude` |
| Minimized group | `This PC - File Explorer, window, Windows Software Development Kit · Minimized · 2 windows, minimized, 2 windows` |
| Another desktop | `*palette.txt, window, Notepad · Another desktop` |

What stays open is the listening: nobody heard NVDA or Narrator read these.
That half is deliberately not claimed. Narrator seizes speech and focus for
the whole desktop, which two other agent sessions were using at the time,
and it emits no transcript that could be captured as evidence, so running
it would have produced disruption and no record. The DOM above is what a
screen reader reads, and it is recorded so the listening pass has something
to check against.

---

## AX-9, the 24 px target-size measurement

The overlay sweeps ran under the `sheet` layout, which is what this desk had
configured, and were repeated under `workbench` with identical counts.

The sweep walks every element in the rendered DOM, keeps the ones that are
interactive (a React `onClick`, `onPointerDown` or `onMouseDown` off the
fibre props, or a native control, or an ARIA widget role, or a non-negative
`tabindex`), and measures `getBoundingClientRect`. It ran over the overlay
at rest, the overlay with results, the Quick Look panel, the clipboard
consent sheet, the seven onboarding steps and all ten Settings pages.

Counts are of *rendered boxes*, so a list of nine pins contributes sixteen
reorder buttons rather than one. Both columns use the 23.5 px tolerance.

| Surface | Interactive boxes | Under bar before | Under bar after |
| --- | --- | --- | --- |
| Overlay, at rest | 17 | 1 | 0 |
| Overlay, with results | 33 | 1 | 0 |
| Overlay, Quick Look open | 20 | 1 | 0 |
| Clipboard consent sheet | 19 | 1 | 0 |
| What's new sheet | 3 | 0 | 0 |
| Onboarding, 7 steps | 89 | 2 | 2 (both exempt) |
| Settings, 10 pages | 294 | 30 | 4 (all exempt) |
| **Total** | **475** | **36** | **6, all exempt** |

Deduplicated to distinct controls that is **nine**: six were real and are
fixed in `718fa76`, three are exempt and are recorded rather than changed.
The full list, with what each measured, is `docs/a11y/target-sizes.md`.
The "View all" button accounts for four of the before sightings, being the
same control on four overlay surfaces; the pin reorder buttons account for
sixteen and the workspace remove buttons for eight.

Evidence: `ax9-overlay-quicklook.png` (before), `ax9-overlay-after.png`.

## AX-6, high contrast

Two paths, both exercised.

**`forced-colors: active`**, emulated in the webview. Before the fix the
CSS block did not win: `--accent` still computed to `#f59e0b` and
`--panel-blur` to glass's 8px, because the block is written on a bare
`:root` and App selects the accent and surface with attributes on `<html>`,
which outranks it. `--dim` stayed at 0.85 because App writes it inline.
After `a2c2518`:

| Token | Before | After |
| --- | --- | --- |
| `--accent` | `#f59e0b` | `Highlight` |
| `--panel-blur` | `8px` | `0px` |
| `--panel-bg` | glass | `Canvas` |
| `--dim` | `0.85` | `1` |

Elements still carrying a real `backdrop-filter`: 2 before, 0 after.
Interactive elements without a 2 px border: 0. Every text token reads on
`Canvas`; the app icons keep their own colours, which is correct, they are
pictures.

**`[data-high-contrast="always"]`**, the config path, applied to the live
document the same way `applyHighContrast` applies it. Same tokens, same
zero counts.

One failure was found by looking at the screenshots rather than the
numbers. The rule that paints every `button` `Canvas` was also erasing
every selected state: the Settings rail showed ten identical entries with
no current page, and the accent, surface, motion and high-contrast option
groups showed no chosen option. `aria-pressed`, `aria-current`,
`aria-selected` and `aria-checked` now take `Highlight`/`HighlightText`,
which is what AX-6's own "no colour-only distinction" asks for. Verified:
the current rail entry computes `rgb(0, 120, 212)` and each selected option
button the same.

Evidence: `ax6-forced-colors-settings.png`,
`ax6-forced-colors-overlay.png` (before), `ax6-forced-colors-overlay-after.png`,
`ax6-always-on-settings.png` (before), `ax6-always-on-settings-after.png`,
`ax6-always-on-appearance-after.png`, `ax6-always-on-overlay-after.png`.

**What is not claimed.** The four Windows high-contrast themes were not
applied at the OS level. Two other agent sessions were driving the same
live desktop, and a theme switch repaints every window on it; the emulated
`forced-colors` path exercises the same CSS but resolves the system colour
keywords against Chromium's default palette rather than each of the four
themes. AX-6's acceptance says "across the four Windows high-contrast
themes", so that part of the row stays open, and `docs/KNOWN-ISSUES.md`
says so.

## AX-11, 200 % text

Emulated at 683x384 CSS px with a device scale factor of 2, which is
1366x768 at 200 %.

**Overlay: PASS, both layouts.** With the config's `layout` set explicitly to
each in turn: `scrollWidth` equals `clientWidth`, and no element's box extends
past the viewport in x. The content fits, with the search field, the pin strip
and the Recent card all rendered, and Recent scrolling inside itself rather
than clipping. Evidence: `ax11-overlay-200pct-workbench.png`,
`ax11-overlay-200pct-sheet.png`.

**Settings: FAIL, then fixed.** The rail is `self-start`, so its ten
entries were taller than the row and ran past the bottom of a page whose
`body` is `overflow: hidden`. Focusing About scrolled it into view, so a
keyboard could reach it; a wheel event over the rail moved nothing, so a
mouse could not. Diagnostics and About were pointer-unreachable.
`a2c2518` gives the rail `max-h-full` and its own scroller. After: a wheel
event scrolls it (`scrollTop` 129) and About sits fully inside the rail's
box. At the full 2099x1181 viewport the rail is still 412.8 px tall and
does not scroll, so the `self-start` behaviour the code comment is about is
unchanged. Evidence: `ax11-settings-200pct-before.png`,
`ax11-settings-200pct-after.png`.

The config's `layout` was `sheet` when the run began and was returned to it
afterwards, along with `high_contrast`, which the AX-6 pass had set to
`always`. Nothing else in the config differs from the copy taken before the
run.

## ST-1, the rail at 1366x768 and 125 %

Emulated at 1093x614 CSS px, which is 1366x768 at 125 % scaling.

The rail is exactly ST-1's ten entries in ST-1's order: General, Search,
Windows, Clipboard, Snippets, Commands, Appearance, Privacy, Diagnostics,
About.

| Measurement | Value |
| --- | --- |
| Rail height | 412.8 px, starting at y=76 |
| Rail `scrollHeight` vs `clientHeight` | 412 vs 412, that is, no scroll |
| Bottom of the About entry | y=480.3, inside a 614 px viewport |
| `scrollWidth` vs `clientWidth` | 1093 vs 1093, no horizontal scroll |

PASS. Evidence: `st1-settings-1366x768-125.png`.

---

## Found in passing, not part of any row

**An Explorer window is labelled with the wrong app.** The minimized
File Explorer group's row read `This PC - File Explorer, window, Windows
Software Development Kit · Minimized · 2 windows`. The window's app name
resolved to the Windows SDK, presumably because an SDK Start Menu shortcut
points at `explorer.exe` and the index matched on the executable. Repro:
have the Windows SDK installed, open File Explorer, open Flux, type
`explorer`. It is in `docs/KNOWN-ISSUES.md` now.

## Desktop state afterwards

Restored. The second virtual desktop was closed with `Win+Ctrl+F4`.
Notepad was closed; its Windows 11 session tabs survive, verified by
reopening it once, seeing the restored tab and closing it again. Task
Manager, Calculator, the Microsoft Store and Settings, all of which this
run opened, were closed. No Windows theme, display resolution or scaling
setting was changed at any point: the high-contrast and 1366x768 passes
were done by emulating the media query and the device metrics inside the
webview, which is recorded above where it matters. The release `flux.exe`
two other agents were driving was never touched, and the debug build this
run drove was its own process on its own port.
