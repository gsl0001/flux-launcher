# 03 — Window Switching & Placement

| | |
| --- | --- |
| **Section** | 03 of the Flux production specification |
| **Date** | 2026-09-03 |
| **Status** | draft |
| **Implements** | Research recommendations 01 (switch-don't-launch) and 08 (keyboard window placement), plus the saved-layout restore paired with 08 |
| **Depends on** | **01 — Platform & Architecture** (WGC capture subsystem and its policy PA-23/PA-24, code signing, `uiAccess`, the elevated helper, and the latency/memory budgets in its §4). **Config & storage conventions** in `src-tauri/src/config.rs`. |
| **Depended on by** | **02 — Search & Indexing** (consumes the window data model and the window store's MRU/z-order signals; owns how windows are scored against a query). **04 — Clipboard, Snippets, Quick Look, Selection Actions & Devices** (its paste and expansion paths return focus through WS-5). **05 — Product Surface, Quality & Release** (owns the keyboard model that binds these verbs, the Settings pages that configure them, and the release gate their budgets feed). |
| **Owns** | The window data model, window enumeration and its refresh mechanism, what happens when a window result is *selected*, keyboard placement, layout profiles and restore. |
| **Does not own** | How windows are ranked or matched against typed text (02). How pixels are captured (01). How the overlay itself is shown/hidden (`src-tauri/src/lib.rs`). |

---

## 0. Summary

Flux already enumerates every visible top-level window once a second, captures a
JPEG of each, and can focus one (`src-tauri/src/windows_list.rs`,
`src-tauri/src/thumbs.rs`, `src/components/LiveWindows.tsx`). Three things are
missing before that is a product:

1. **Selection semantics.** `focus_window` is `ShowWindow(SW_RESTORE)` followed by
   a single unchecked `SetForegroundWindow`. That works in the common case only
   because Flux happens to hold the foreground when it is called, and it reports
   success whether or not the window actually came forward.
2. **Enumeration quality and freshness.** The filter drops cloaked, tool,
   untitled and own-process windows and nothing else; UWP windows are all
   attributed to `ApplicationFrameHost.exe`; the list is a 1 Hz poll that costs
   an `EnumWindows` sweep per second and is up to a second stale.
3. **Placement.** Flux cannot move a window at all.

This section specifies all three, plus layout profiles for the dock/undock and
resume-from-sleep scramble, at the depth needed to build without further
conversation.

Two rules govern everything below.

- **Selection never silently fails.** Every action a user commits to either
  visibly happens or produces a message in the existing red strip
  (`src/lib/notify.tsx`). A `Result::Ok` that did not actually change the
  desktop is a bug, not a degraded success.
- **Flux is a launcher, not a window manager.** Placement is a set of one-shot
  commands the user invokes. Flux never watches the desktop and rearranges it on
  its own, with exactly one exception — layout restore on a topology change,
  which is explicitly opt-in and always undoable.

---

## 1. The window data model

Sections 02 and 03 share one description of a window. It replaces
`windows_list::ActiveApp` and its TypeScript mirror in `src/lib/commands.ts`.

```rust
/// One top-level window as Flux knows it. Produced by the window store, never
/// constructed ad hoc: everything here is either read in one enumeration pass
/// or maintained across passes by the store, and mixing the two sources is how
/// last_focused_at ends up meaning "when we last looked".
#[derive(Serialize, Clone, Debug)]
pub struct WindowInfo {
    /// Identity for the lifetime of the window, and only that. Windows recycles
    /// handles, so nothing outside a single session may key on it — see
    /// `identity_key` for the durable form.
    pub hwnd: isize,
    pub pid: u32,
    /// Full image path of the process that owns the *content*. For a UWP window
    /// this is the app, not ApplicationFrameHost.exe — see WS-17.
    pub exe: String,
    /// Base name without extension: "msedge", "WindowsTerminal". Precomputed
    /// because 02 matches against it on every keystroke.
    pub exe_name: String,
    /// AppUserModelID where the window has one. UWP/packaged apps always do;
    /// desktop apps that set one explicitly do too. The most stable identity
    /// Windows offers, and the first key layout matching tries.
    pub aumid: Option<String>,
    pub title: String,
    /// Win32 class name. Cheap, stable across a window's life, and the only
    /// thing that distinguishes a Terminal window from its find dialog.
    pub class_name: String,
    /// Stable id of the monitor holding the window — the device path from
    /// QueryDisplayConfig, not an HMONITOR (which is not stable across
    /// topology changes). **Interim (2026-09-04):** the shipped build carries
    /// the display *device name* (`\.\DISPLAY2`) from `GetMonitorInfoExW`
    /// instead. That is stable within a session and is enough for SI-32's
    /// `Display 2` badge; it renames itself when monitors are added or
    /// reordered, so it is **not** enough for WS-42's fingerprint, which is the
    /// task that widens it. `TODO(WS-42)` sits at `monitor_facts`.
    pub monitor_id: String,
    /// Visible frame (DWMWA_EXTENDED_FRAME_BOUNDS), x/y/w/h, virtual-desktop
    /// physical pixels. Meaningless while `minimized`.
    pub rect: [i32; 4],
    /// The window rect Win32 actually positions (GetWindowRect), same space.
    /// Kept alongside `rect` because placement math must convert between them
    /// and the delta is per-window, not a constant (WS-24).
    pub window_rect: [i32; 4],
    pub minimized: bool,
    pub maximized: bool,
    /// DWM says it is not on screen: a suspended UWP app, or a window on
    /// another virtual desktop. Cloaked windows are excluded from the switcher
    /// by default (WS-11) but are still stored.
    pub cloaked: bool,
    /// IVirtualDesktopManager::IsWindowOnCurrentVirtualDesktop. `None` when the
    /// interface is unavailable or the call failed — treated as `true`.
    pub on_current_desktop: Option<bool>,
    /// Opaque desktop GUID from GetWindowDesktopId, for grouping only. Flux
    /// never interprets, names, orders or creates these.
    pub desktop_id: Option<String>,
    /// Whether the owning process refused PROCESS_QUERY_LIMITED_INFORMATION,
    /// which in practice means elevated or protected. Drives the pre-emptive
    /// messaging in WS-8 and WS-38, and the `Elevated` badge 02 renders (SI-34).
    pub restricted: bool,
    /// Monitor rect (x/y/w/h, physical pixels) the window is nearest to, for
    /// the strip's per-monitor layout. Added 2026-09-04 for field parity.
    pub monitor: [i32; 4],
    /// True when the window rect intersects no attached monitor — the
    /// wake-scramble case SI-32 badges "Off-screen". Computed backend-side
    /// from EnumDisplayMonitors (amended 2026-09-04).
    pub off_screen: bool,
    /// Monotonic ms since Flux started, of the last EVENT_SYSTEM_FOREGROUND
    /// naming this window. 0 for a window never seen focused this session.
    pub last_focused_at: u64,
    /// 0 = topmost in the current z-order among kept windows, ascending. The
    /// enumeration order EnumWindows already gives, materialised so 02 can use
    /// it as a tiebreak without re-deriving it.
    pub z_order: u32,
    /// Durable identity for layout profiles and cross-session MRU. See WS-41.
    pub identity_key: String,
    pub icon: Option<String>,
}
```

TypeScript mirror in `src/lib/commands.ts` is field-for-field, `isize`/`u32` as
`number`, `Option<T>` as `T | null`.

**WS-1.** `get_active_apps` is renamed `list_windows` and returns
`Vec<WindowInfo>`. The old command name is kept as a deprecated alias for one
release so a stale frontend build does not hard-fail.
*Acceptance:* `list_windows` returns every field above populated for every kept
window on a desk with a UWP app, an Electron app, a maximized window and a
minimized window open; no field is a placeholder default except `icon`,
`aumid`, `desktop_id` and `on_current_desktop`.

**WS-2.** `last_focused_at` is maintained by the window store (WS-21), not
recomputed per call: it is the one field a fresh enumeration cannot produce, and
deriving it per call is precisely how it comes to mean "when we last looked".

`z_order` is **derived**, not maintained: the store keeps its map in z-order —
seeded by each `EnumWindows` sweep, and reordered by `EVENT_SYSTEM_FOREGROUND`,
which moves a window to the front — and stamps `z_order` from a window's
position at snapshot time. Storing it on each entry would mean rewriting every
entry on every foreground change to keep a number that is already implied by the
order, and the two would then be free to disagree. *(Amended 2026-09-04: the
original text said both fields were "maintained by the store"; only the ledger
is.)*

Two consecutive `list_windows` calls with no desktop activity between them
return identical `last_focused_at` values.
*Acceptance:* a test focuses window A, waits 200 ms, focuses B, then asserts
`B.last_focused_at > A.last_focused_at > 0` and that a third call with no
activity changes neither — `two_reads_with_no_activity_return_identical_timestamps`
in `window_store.rs`, against the store's own clock rather than a real one.

---

## 2. Switch, don't launch — selection semantics

### 2.1 The action

**WS-3.** Choosing a window result performs **Switch**: restore if minimized,
bring to the foreground, leave size and position untouched. Launching a new
instance of the same program is a distinct action on the same result, bound to
`Shift+Enter` (section 05's KB-8 owns the binding; section 02's SI-28 specifies
which app is launched) and shown in the result row's action hint. `Ctrl+Enter`
on a window row opens the placement menu (KB-8, WS-29).
*Acceptance:* with Notepad open and minimized, typing "notepad" and pressing
Enter restores and focuses the existing window and opens no new process (asserted
by process count); `Shift+Enter` on the same result starts a second process.

**WS-4.** Switch resolves the *activation target* before doing anything:
`GetAncestor(hwnd, GA_ROOTOWNER)`, then `GetLastActivePopup` on that root. A
window with an open modal dialog activates the dialog, which is what Windows
itself does and the only way the app does not appear frozen.
*Acceptance:* with a modal dialog open over an app window, switching to that app
focuses the dialog; the caret lands in the dialog.

### 2.2 The foreground chain

`SetForegroundWindow` succeeds only for a process that already owns the
foreground, owns a window that was last to receive input, is being debugged, has
been granted permission by `AllowSetForegroundWindow`, or when no window holds
the foreground. Flux is in the first case whenever the overlay is up, which is
why today's single unchecked call usually works — and why it must not be
*relied* on: the overlay is not up when a placement chord or a tray action fires.

**WS-5.** `focus_window` implements this ordered chain, stopping at the first
step that verifies. Every step is attempted on the activation target from WS-4.

**This chain is the only way any part of Flux changes which window has the
foreground.** Section 04's paste and expansion paths return focus to the prior
window through it (FR-2), rather than through a second `AttachThreadInput`
implementation of their own; what is paste-specific — hiding the overlay first,
the 30 ms settle before `Ctrl+V`, clipboard save and restore — stays in 04.

1. **Guard.** `IsWindow` fails → `Err(WindowGone)`. This is the only `Err` the
   frontend treats as "your list is stale".
2. **Un-minimize.** `IsIconic` → `ShowWindow(SW_RESTORE)`. Restore first, always:
   `SetForegroundWindow` on an iconic window is documented to work but leaves
   several app frameworks drawing at the parked -32000 position.
3. **Grant.** `AllowSetForegroundWindow(pid)` for the target process, so an app
   that responds to activation by raising a different one of its own windows
   (Explorer, Teams) is permitted to.
4. **Direct.** `SetForegroundWindow(target)`.
5. **Attach.** If step 4 did not verify: `AttachThreadInput(our_thread,
   GetWindowThreadProcessId(target), TRUE)`, then `BringWindowToTop`,
   `SetForegroundWindow`, `SetFocus`, then `AttachThreadInput(..., FALSE)` on
   every path out including panics. Attachment shares the input queue, which
   makes the two threads look like one to the foreground rules.
6. **SwitchToThisWindow.** `SwitchToThisWindow(target, TRUE)` — the call the
   Alt-Tab UI itself uses. Exported from user32 on every supported build;
   documented as "not intended for general use", which is why it is step 6 and
   not step 4.
7. **Minimize-restore.** `ShowWindow(SW_MINIMIZE)` then `ShowWindow(SW_RESTORE)`.
   Windows always grants the foreground to a window being restored by the shell.
   This flashes visibly, so it is last, and it is skipped entirely if the window
   was already minimized at step 2 (that path has already been tried).

**WS-6.** Verification after each step: poll `GetForegroundWindow()` and compare
against the target *and* its `GA_ROOTOWNER`, up to 3 times, 30 ms apart, before
declaring the step failed. Total worst-case budget for the whole chain is
**450 ms**; the chain aborts and reports at that ceiling regardless of which step
it is on. **450 ms is the single foreground-verification ceiling for the whole
product** — every caller, including section 04's focus return before a paste
(FR-2), uses this number and this poll; there is no second, shorter budget
anywhere.
*Acceptance:* an instrumented build logs which step verified; on a reference
desk (Explorer, Edge, VS Code, Terminal, Settings, an elevated Task Manager)
steps 1–4 verify for every unrestricted window, and no switch exceeds 450 ms at
p99 over 100 trials.

**WS-7.** When Flux is switching *to* a result window, the overlay is hidden
**after** `focus_window` returns, never before —
Flux's ownership of the foreground is what makes step 4 work. This is today's
order in `ActiveApps.tsx` and `LiveWindows.tsx`; it becomes a documented
invariant, with a comment at each call site.
The one deliberate exception is section 04's focus *return* (FR-2), which hides
first: there Flux is relinquishing the foreground to the window it displaced
rather than acquiring it, and the overlay must be gone before the prior window
comes forward or it is drawn over the paste target.
*Acceptance:* a code-level check (review, plus a lint comment) that no call site
calls `hide()` before awaiting `focusWindow`, with `return_focus()` (FR-2) the
single annotated exception.

**WS-8.** `focus_window` returns a typed outcome rather than `Result<(), String>`:

```rust
pub enum SwitchOutcome {
    /// Verified foreground. `steps` records how far the chain went, for telemetry.
    Focused { steps: u8 },
    /// The chain ran out. The window still exists and is probably flashing in
    /// the taskbar; the user needs to be told that, not left guessing.
    Refused { reason: RefusedReason },
    /// WS-6's 450 ms ceiling was reached with the chain still walking. Distinct
    /// from `Refused` because nothing was ruled out — the switch may yet
    /// happen — and the message says so rather than blaming the window.
    /// *(Added 2026-09-04: WS-6 already required the chain to "abort and report
    /// at that ceiling", and reporting it as a `Refused { Unknown }` said
    /// something the chain had not established.)*
    TimedOut { steps: u8 },
}
pub enum RefusedReason {
    /// An elevated or protected process, detected via `restricted`.
    Elevated,
    /// A window that stopped pumping messages (IsHungAppWindow).
    NotResponding,
    /// Verified nothing, no specific cause identified.
    Unknown,
}
// Err(String) is reserved for WindowGone.
```

*Acceptance:* focusing a window belonging to an elevated process from an
unelevated Flux returns `Refused { Elevated }` and the UI shows the WS-38
message; it never returns `Focused`.

### 2.3 Elevated windows

**WS-9.** An unelevated Flux **cannot reliably activate an elevated window** and
must not pretend otherwise. UIPI blocks the synthetic-input and window-message
routes; only the direct `SetForegroundWindow` path has any chance, and it fails
whenever the elevated window is the one currently holding the foreground lock.
Behaviour: attempt steps 1–4 only (5–7 are guaranteed to fail across integrity
levels and 7 would flash for nothing), then return `Refused { Elevated }`.
Section 01 owns the fix — a signed binary in `C:\Program Files\` with
`uiAccess="true"` (PA-13, PA-15) — which ships in Horizon 2 / v0.3 (RL-4); when
that build is running, the full chain is used and this restriction does not
apply. Until then the window is still enumerated and still ranked (WS-10,
SI-34): listed, badged, and refused with a reason, never hidden and never
silently failed.
*Acceptance:* `Refused { Elevated }` on an unelevated build against an elevated
Notepad; `Focused` on the `uiAccess` build against the same window.

**WS-10.** `restricted` windows are still listed and still ranked. Hiding
Task Manager from the switcher because Flux cannot guarantee focusing it would
be worse than showing it and occasionally saying so.
*Acceptance:* an elevated window appears in `list_windows` with
`restricted: true` and `exe` populated (see WS-14).

### 2.4 Virtual desktops

**WS-11.** Flux uses exactly the three documented methods of
`IVirtualDesktopManager` and nothing else:

| Method | Used for |
| --- | --- |
| `IsWindowOnCurrentVirtualDesktop` | `on_current_desktop`, which drives a badge on the result row and a ranking demotion in 02. The badge reads **"Another desktop"**, not "Desktop 2": `GetWindowDesktopId` is an opaque GUID that Flux never interprets or orders, so there is no honest way to *number* a desktop without the undocumented `IVirtualDesktopManagerInternal` this section permanently refuses. *(Wording fixed 2026-09-04.)* |
| `GetWindowDesktopId` | `desktop_id`, used only to group windows that share a desktop |
| `MoveWindowToDesktop` | **Not used.** It is documented to work only on windows owned by the calling process, so it cannot move a user's windows |

Switching *to* a window on another virtual desktop is done by
`SetForegroundWindow` alone: Windows switches desktops as a side effect of
activating a window on another one. That is observed behaviour and not
contractual, so WS-6's verification covers it — if the switch does not happen,
the user gets `Refused { Unknown }` rather than a lie.
*Acceptance:* with a window on virtual desktop 2, selecting it from desktop 1
lands the user on desktop 2 with that window focused; the result row carried a
desktop badge before Enter was pressed.

**WS-12.** Cloaked windows are excluded from the switcher by default. A cloaked
window is either a suspended UWP app (not usefully switchable — it will be
resumed by activation, which is fine) or a window on another virtual desktop
(which *is* useful). The two are told apart by `on_current_desktop`: cloaked and
on another desktop → **kept**, badged; cloaked and on the current desktop →
**dropped** as a UWP ghost. This replaces the blanket `!facts.cloaked` in
`windows_list::keep_window`.
*Acceptance:* a suspended Store app is absent from the list; a Notepad window on
desktop 2 is present and badged. Unit-testable against `WindowFacts` fixtures
with no real windows.

> **Rejected alternative — a virtual desktop feature set.** Creating, naming,
> switching and moving foreign windows between desktops needs the undocumented
> `IVirtualDesktopManagerInternal`, whose interface GUIDs Microsoft changes with
> nearly every feature update; every tool in that space re-vendors
> reverse-engineered GUIDs and breaks two to three times a year. PowerToys #58
> holds 338 👍 and zero maintainer comments in seven years. Non-goal, permanently.

### 2.5 The window that closed under you

**WS-13.** When `focus_window` returns `Err(WindowGone)`, Flux does **not**
immediately report failure. It re-enumerates once and looks for a window whose
`identity_key` (WS-41) matches the one that vanished. A match is focused
silently — a window that was closed and reopened, or an Explorer window whose
handle changed, is the same window as far as the user is concerned. No match
produces the existing red-strip message and a list refresh, which is today's
behaviour in `ActiveApps.tsx` and `LiveWindows.tsx`.
*Acceptance:* an integration test closes a synthetic window between enumeration
and selection and asserts (a) the red strip appears exactly once, (b) the list
no longer contains the window, (c) the overlay stayed open. A second test closes
and immediately reopens a window with the same class and exe and asserts the
reopened window is focused with no message.

---

## 3. Enumeration quality

### 3.1 The filter

Today: `visible && !tool_window && !cloaked && title non-empty && pid != 0 &&
pid != self_pid` (`windows_list::keep_window`). Production adds five rules.

**WS-14.** Keep a window only if it is its own root owner —
`GetAncestor(hwnd, GA_ROOTOWNER) == hwnd` — **or** it has no owner and
`WS_EX_APPWINDOW`. This is the Alt-Tab rule, and it is what drops tool palettes
and satellite windows that happen to be visible and titled.
*Acceptance:* with Photoshop-style owned palettes or a Word "Find" pane open,
only the document windows are listed. Unit test over `WindowFacts` extended with
`root_owner_is_self: bool` and `ex_appwindow: bool`.

**WS-15.** Drop zero- and near-zero-size windows: visible frame width or height
< 8 physical px. Several frameworks park a real, visible, titled 1×1 window
off-screen as a message sink.
*Acceptance:* a synthetic 1×1 titled visible window does not appear in the list.

**WS-16.** Drop a fixed class denylist: `Progman`, `WorkerW`, `Shell_TrayWnd`,
`Shell_SecondaryTrayWnd`, `Windows.UI.Core.CoreWindow` at top level,
`ApplicationManager_DesktopShellWindow`,
`Windows.UI.Composition.DesktopWindowContentBridge`, `EdgeUiInputTopWndClass`,
`MultitaskingViewFrame`. The list lives in one `const` with a comment naming
what each entry is.
*Acceptance:* on a stock Windows 11 desktop with nothing running,
`list_windows` returns an empty list — today it returns Program Manager.

**WS-17.** **UWP frame hosts.** A window of class `ApplicationFrameWindow`
belongs to `ApplicationFrameHost.exe`, not to the app inside it. Resolution:
enumerate its immediate children for class `Windows.UI.Core.CoreWindow` and take
*that* window's pid for `exe`/`icon`, and read `aumid` from the frame window's
`IPropertyStore` `PKEY_AppUserModel_ID`. A suspended app has no CoreWindow
child; in that case fall back to the last `exe` the store recorded for this
hwnd, and if there is none, to the AUMID's display name.
*Acceptance:* the Settings app appears as "Settings" with `exe` ending in
`SystemSettings.exe` (not `ApplicationFrameHost.exe`) and a non-null `aumid`;
after the app is suspended and re-listed, `exe` is unchanged.

**WS-18.** **Multi-window apps stay multiple entries.** Windows Terminal, VS
Code, every Electron app and every browser produce one entry per top-level
window, distinguished by title. Flux never collapses them into one "app" result.
Section 02 owns whether they are *grouped under a parent row* in the result
list; the model here is flat.
*Acceptance:* three VS Code windows produce three `WindowInfo` entries with
distinct `hwnd` and distinct `title`.

**WS-19.** Own windows are excluded by pid, which already covers the overlay and
every widget window (they share one process). Keep the pid rule rather than a
handle list.
*Acceptance:* existing test `drops_our_own_overlay_and_pidless_windows` still
passes; with the widget layer enabled, no widget appears in the list.

**WS-20.** The ordering guarantees in `window_facts` are preserved: the cheap
local flags (`IsWindowVisible`, `WS_EX_TOOLWINDOW`, class name, size) are read
before anything that leaves the process, and the cloak query stays ahead of
`GetWindowTextW`, which blocks on a hung process.
*Acceptance:* a code comment records the reason at each ordering point (it
already does); a benchmark shows a full enumeration on a 400-window desktop
completes in < 25 ms at p99.

### 3.2 Refresh: event-driven, with a reconciliation sweep

**WS-21.** Flux maintains a **window store** in Rust: an ordered map from `hwnd`
to `WindowInfo`, kept current by `SetWinEventHook` and re-checked by a slow
sweep. The 1 Hz poll in `useVisiblePoll` is removed as the source of truth; the
frontend subscribes to a `flux:windows-changed` event, whose payload is the new
list, and `list_windows` is answered from the store rather than by enumerating —
which is what makes SI-6's "no enumeration performed after the keystroke" true.

> **The map is load-bearing, and it was measured** (2026-09-04). A cheaper
> design — mark a dirty bit on any event, re-enumerate on the next 100 ms
> boundary — was built first and rejected on evidence. A full `EnumWindows` pass
> with its DWM round-trips costs a **mean of 10.5–11.9 ms** on the reference
> desk, so the ten passes a second a window drag buys are **10.5–11.9 % of one
> core**, against WS-22's 2 % budget. Applying one event to one window is a
> single `window_for` call: **0.072 ms mean, 0.15 ms worst, 0.07 % of one core**
> for the same drag. The numbers are reproduced by
> `window_store::tests::measures_what_a_five_second_drag_costs`, which is
> `#[ignore]` because they are a property of the machine.
>
> Order *is* z-order: the sweep seeds it from `EnumWindows` and
> `EVENT_SYSTEM_FOREGROUND` moves a window to the front of it (see WS-2).
> The hook callback posts `(event, hwnd)` to a bounded queue and returns —
> reading a window inside it would put a DWM round-trip on a foreign
> application's message pump, which PA-19 forbids. A full queue **drops**, never
> waits, and the sweep below is the documented backstop for exactly that.

Hooks registered (all `WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS`, one
hook per contiguous event range, installed on a dedicated thread that runs its
own message pump — an out-of-context `WinEventProc` is delivered by the message
loop of the installing thread and will simply never fire without one):

| Event | Store action |
| --- | --- |
| `EVENT_OBJECT_CREATE`, `EVENT_OBJECT_SHOW` | Run the filter; insert if kept |
| `EVENT_OBJECT_DESTROY`, `EVENT_OBJECT_HIDE` | Remove |
| `EVENT_OBJECT_CLOAKED` (0x8017), `EVENT_OBJECT_UNCLOAKED` (0x8018) | Re-evaluate WS-12 |
| `EVENT_SYSTEM_FOREGROUND` | Stamp `last_focused_at`, move to z-order 0 |
| `EVENT_OBJECT_NAMECHANGE` | Update `title` (this is how a browser tab change reaches search) |
| `EVENT_SYSTEM_MINIMIZESTART` / `MINIMIZEEND` | Update `minimized` |
| `EVENT_OBJECT_LOCATIONCHANGE` | Update `rect`/`window_rect`/`monitor_id`, **only for hwnds already in the store**, coalesced (WS-22) |

Every handler filters on `idObject == OBJID_WINDOW && idChild == CHILDID_SELF`
before doing anything; without that, a single scrolling list view floods the
callback thousands of times a second.

**WS-22.** `flux:windows-changed` is emitted at most once per **100 ms**, and is
not emitted at all while no Flux window is on screen — the overlay *or* a
desktop widget, both of which subscribe to it and draw the same list.
`EVENT_OBJECT_LOCATIONCHANGE` additionally coalesces per-hwnd on a 100 ms timer,
so dragging a window produces roughly ten store writes a second, not several
hundred. The timer is an interval per window rather than a quiet period after
the drag ends: a window being dragged is one whose rect a subscriber does want
to follow, and a trailing-edge timer would show nothing until the user let go.

**Each event updates the one window it names.** A store mutation is a
`window_for(hwnd)` read, not a re-enumeration — see WS-21's measurement.

*Acceptance:* dragging a window continuously for 5 s with the overlay open
produces ≤ 60 `flux:windows-changed` emissions and keeps Flux's CPU under 2 % of
one core on the reference machine. Both halves are met and measured:
`five_seconds_of_dragging_stays_under_the_budget` pins the emission count at 50
against a 60 ceiling, and `measures_what_a_five_second_drag_costs` reports
**0.072 ms mean / 0.15 ms worst per update, 0.07 % of one core** over the same
5 s.

*Implementation note, run on 2026-09-05 on a Windows 11 26200 desktop: PASS.*
`measures_what_a_five_second_drag_costs` was run from its `#[ignore]` on a real
desktop with 8 windows open and reported **0.169 ms mean / 0.448 ms worst per
update, 0.169 % of one core** over the 5 s, against WS-22's 2 % budget, inside
it by a factor of twelve. The figure is higher than the 0.07 % recorded above
because this run was taken on the **debug** profile, which is the conservative
direction: a release build does the same work faster, so a debug run inside the
budget puts a shipped one inside it too. The same run measured the design the
store replaced, re-enumerating per emission, at **32.10 ms mean, 32.10 % of
one core**, which is what WS-21's "a store mutation is a `window_for(hwnd)`
read, not a re-enumeration" buys.

**WS-23.** A **reconciliation sweep** runs every 5 s while the overlay is
visible and every 60 s while it is hidden: a full `EnumWindows` pass that adds
anything the hooks missed and drops anything whose `IsWindow` now fails. Hooks
are lossy — a hook can be silently dropped when a callback is too slow, and
processes started before Flux under a different desktop or session can be
missed — so the sweep is the correctness backstop, not an optimisation.
*Acceptance:* an integration test unhooks the WinEvent hooks at runtime, opens a
window, and asserts it appears in `list_windows` within 6 s with the overlay open.

> **Rejected alternative — keep the 1 Hz poll.** It is simpler and it works, but
> it costs a full `EnumWindows` plus a DWM round-trip per surviving window every
> second for the entire time the overlay is up, and it cannot produce
> `last_focused_at` at all — a poll only ever knows which window is focused
> *now*, so Section 02's MRU ordering would be limited to one-second resolution
> and would miss any window focused and unfocused between ticks. The
> hooks-plus-sweep design costs nothing at idle and gives 02 the signal it needs.
>
> **Rejected alternative — UI Automation events.** `IUIAutomation` can subscribe
> to window-opened/closed events, but it requires a COM apartment, marshals
> across processes, is well documented as slow to initialise, and forces
> accessibility providers to instantiate in every target app. Too heavy for a
> resident tray app.
>
> **Rejected alternative — `RegisterShellHookWindow`.** Cheaper than WinEvent
> hooks and gives clean `HSHELL_WINDOWCREATED` / `HSHELL_WINDOWDESTROYED` /
> `HSHELL_WINDOWACTIVATED` messages, but it reports only windows the shell
> considers taskbar-worthy and provides nothing for title changes, cloaking, or
> location changes. It would need the WinEvent hooks alongside it anyway.

### 3.3 Preview policy in the switching UI

Section 01 owns the capture subsystem (WGC via
`IGraphicsCaptureItemInterop::CreateForWindow`, replacing the `PrintWindow` path
in `thumbs.rs` that returns black frames on every Chromium and Electron window).
This section owns **when** a preview is taken and shown.

**WS-24.** Previews are **still frames, never live**. Two reasons, both hard: a
DWM live thumbnail renders *above* the destination window's content, so no
label, selection ring, badge or hover state can be drawn over it — which the
removed Mission Control design already documented — and WGC draws a yellow
capture border that cannot be suppressed without the
`graphicsCaptureWithoutBorder` capability, which needs package identity an
unpackaged Tauri app does not have.
*Acceptance:* no code path holds a `GraphicsCaptureSession` open across frames.

**WS-25.** A capture session is created, takes one frame, and closes — it is
never held open across frames. The first-frame timeout is section 01's:
**250 ms per window (PA-23)**, after which the capture is a miss and the ladder
in PA-25 continues. The yellow border is a property of an open session, so a
burst of short sessions flickers a border briefly on the captured window instead
of leaving one painted on it.
*Acceptance:* instrumented timing shows no session outliving its `capture()`
call (PA-24's refcount assertion); a manual check confirms no persistent border
on a window that has been previewed.

**WS-26.** In the **search result list**, only the *selected* row's window is
captured, at most once per 400 ms of selection dwell, and only after the
selection has been stable for 120 ms. Arrowing quickly through twenty results
captures nothing.
*Acceptance:* holding Down through 20 window results issues zero captures;
resting on one issues exactly one.

**WS-27.** In the **active-apps strip** (`LiveWindows.tsx`), every tile paints
immediately from `shotCache.recall(hwnd)`. Continuous refresh follows PA-24
(Section 01 owns capture policy): with the "Live window previews" setting **off**
— the default — a tile is captured once per showing and again only when its
window's foreground state changes; with it **on**, a refresh pass re-captures
only tiles scrolled into view, at 1 Hz, three at a time — today's `CONCURRENCY`
and `REFRESH_MS`, scoped to visibility.
*Acceptance:* with 30 windows open and 6 tiles on screen, one refresh pass
issues ≤ 6 captures.

> **Reconciled 2026-09-04.** PA-24's unconditional 2 s re-capture floor and this
> requirement's 1 Hz refresh cannot both hold for one tile; the floor wins, so
> with live previews on a visible tile refreshes at most every 2 s (~0.5 Hz).
> The 1 Hz figure is the pass cadence, not a per-tile rate.

**WS-28.** Minimized windows are never captured; their tile shows the last
remembered shot with the "Minimized" badge, which is what `shotCache.ts` and
`useShotSweep.ts` already do. The `shotCache` key becomes `hwnd + identity_key`
rather than `hwnd` alone, closing the recycled-handle hazard its own
`ponytail:` note records.
*Acceptance:* a unit test asserts a cache entry written under one identity is
not returned for a different identity at the same hwnd.

---

## 4. Keyboard window placement

### 4.1 The command set

**WS-29.** The commands, each available (a) as a typed command in the overlay and
(b) as a direct chord outside it. All operate on the **target window**: the
foreground window at the moment the chord fired, or — from the overlay — the
window that was foreground immediately before the overlay was shown, which the
window store already knows from `EVENT_SYSTEM_FOREGROUND`.

| Command id | Overlay phrasing (matched by 02's fuzzy matcher) | Zone |
| --- | --- | --- |
| `left-half`, `right-half` | "left half", "right half" | 1/2 of the work area |
| `top-half`, `bottom-half` | "top half", "bottom half" | 1/2 |
| `left-third`, `center-third`, `right-third` | "left third", … | 1/3 columns |
| `left-two-thirds`, `right-two-thirds` | "left two thirds", … | 2/3 columns |
| `top-left`, `top-right`, `bottom-left`, `bottom-right` | "top left quarter", … | quadrants |
| `maximize` | "maximize" | true `SW_MAXIMIZE` |
| `full-work-area` | "fill screen" | work area by bounds, not `WS_MAXIMIZE` |
| `restore` | "restore window" | the rect saved before the last placement (WS-36) |
| `center` | "center window" | current size, centred on the work area |
| `next-monitor`, `prev-monitor` | "move to next monitor" | same relative zone on the neighbour |
| `cycle-size` | "cycle window size" | 1/2 → 1/3 → 2/3 → 1/2 within the current zone's axis |

`maximize` and `full-work-area` are separate on purpose: `WS_MAXIMIZE` is what
apps persist and what the taskbar's own restore expects, while a bounds-fill
leaves the window restorable to a zone and is what a tiling user wants.

**WS-30.** Repeating the same command on the same window within 1.5 s advances
`cycle-size` on that axis. `Ctrl+Alt+Left` pressed three times gives left half,
left third, left two-thirds. After 1.5 s, the cycle resets.
*Acceptance:* unit test on the pure cycle-state machine covering three presses,
a press after the timeout, and a press on a different window resetting state.

### 4.2 Chords and conflicts

**WS-31.** Default chords, all rebindable, and the whole group disableable with
one switch in Settings → Window placement:

| Chord | Command |
| --- | --- |
| `Ctrl+Alt+Left` / `Right` | `left-half` / `right-half` (cycling per WS-30) |
| `Ctrl+Alt+Up` | `maximize` |
| `Ctrl+Alt+Down` | `restore` |
| `Ctrl+Alt+1` … `4` | quadrants, reading order |
| `Ctrl+Alt+5` | `center` |
| `Ctrl+Alt+6` | `full-work-area` |
| `Ctrl+Alt+Shift+Left` / `Right` | `prev-monitor` / `next-monitor` |
| `Ctrl+Alt+Shift+R` | restore the layout profile matching the current topology (WS-44) |

These chords are the placement half of section 05's global-hotkey table (KB-1),
which lists every shortcut Flux registers; the defaults are the same in both
places and neither collides with another Flux binding.

**Conflict policy.** Flux **never registers any `Win+…` combination**, and no
fallback offered for a contended chord may be a `Win+…` one either. Win+Arrow
is Windows Snap, Win+Shift+Arrow is Windows' own move-to-monitor, and both are
in the muscle memory Flux is trading on; shadowing them would be a support
liability and, for `Win+Arrow`, is not reliably possible for an unelevated
process anyway. `Ctrl+Alt+Arrow` is chosen because it is unbound in a stock
Windows install — with one known exception: Intel graphics drivers historically
bind `Ctrl+Alt+Arrow` to screen rotation. Registration failure is therefore
expected on some machines and is handled by WS-32 and section 01's PA-35
classification, not by silently doing nothing.
*Acceptance:* with a chord already held by another process, Settings shows the
row as "unavailable — held by another app" and the group's other chords still work.

**WS-32.** Chord registration reuses the existing `set_hotkey` guarantees in
`src-tauri/src/lib.rs`: parse before unregistering, restore the previous binding
on a failed registration, return `Err` so the UI reverts. `HotkeyState` becomes a
map from a command id to the registered `Shortcut`, and the plugin handler
dispatches by looking the fired shortcut up in that map — an unmatched shortcut
is ignored, never assumed. The handler's two standing rules still apply: **emit
and return; never call `global_shortcut()`, never block**, because it runs
synchronously on the main thread while the plugin's registry lock is held. A
chord therefore posts a placement request to the placement worker thread and
returns immediately.
*Acceptance:* a test registers twelve chords, rebinds one to an already-held
combo, and asserts the previous binding is still live and `set_hotkey` returned
`Err`. Manual: holding a placement chord down does not freeze the tray.

### 4.3 Placement math

**WS-33.** Placement is computed against the **work area** (`MONITORINFO.rcWork`),
not the monitor bounds, so a window never lands under the taskbar. `maximize`
is the exception: `SW_MAXIMIZE` is Windows' own and already respects the work
area.
*Acceptance:* on a monitor with the taskbar on the left, `left-half` produces a
rect whose left edge is the work area's, not 0.

**WS-34.** All Win32 geometry is **physical pixels in virtual-desktop space**;
all frontend geometry is CSS pixels. The process manifest declares
`PerMonitorV2` DPI awareness (verify `src-tauri/tauri.conf.json` /
the embedded manifest; a process that is only system-aware receives *lied-to*
coordinates from `GetWindowRect` on a secondary monitor with a different scale,
which silently corrupts every placement). Conversions happen exactly once, at
the IPC boundary, using each monitor's own scale factor — never a single global
one.
*Acceptance:* a unit test with a two-monitor fixture at 100 % and 150 % asserts
`left-half` on the 150 % monitor produces the same *physical* half regardless of
which monitor Flux's overlay is on. Manual: verify `PerMonitorV2` is present in
the shipped binary's manifest with `mt.exe -inputresource`.

**WS-35.** **The frame inset.** `SetWindowPos` positions the *window rect*, but
the rect a user perceives is `DWMWA_EXTENDED_FRAME_BOUNDS` — the difference is
the invisible resize border, roughly 7 px on three sides, and it varies by
window. Placement computes
`inset = window_rect − frame_rect` (component-wise, negative on left/bottom/right)
per window at placement time and expands the target zone by it. Without this,
every placed window sits ~7 px narrow with a visible gutter between neighbours.
*Acceptance:* after `left-half`, the window's `DWMWA_EXTENDED_FRAME_BOUNDS`
equals the computed zone within ±1 px. This is the single highest-value unit
test in this section.

**WS-36.** **Restore before placing.** A maximized window (`IsZoomed`) is sent
`SW_RESTORE` before `SetWindowPos` — positioning a maximized window either does
nothing or leaves it in a corrupt half-maximized state depending on the
framework. A minimized window is likewise restored first. Before any of this,
the window's current `window_rect` and its maximized flag are saved as its
**pre-placement state**, which is what the `restore` command returns to.
Pre-placement state is per-hwnd, in memory, capped at 200 entries, and is *not*
overwritten by a second placement — the first one is what "restore" means.
*Acceptance:* maximize a window, `left-half` it, `restore` it: it returns
maximized. Placing twice then restoring returns to the original, not the
intermediate.

**WS-37.** **The call.** `SetWindowPos(hwnd, HWND_TOP, x, y, w, h, flags)` with
`SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER`. `SWP_NOACTIVATE` because
placement must not change which window has focus; `SWP_NOOWNERZORDER` so owned
dialogs are not shuffled. `SWP_ASYNCWINDOWPOS` is added **only** when
`IsHungAppWindow(hwnd)` — synchronously positioning a hung window blocks the
calling thread indefinitely, and the placement worker is a dedicated thread
precisely so that this cannot reach the UI. No `SWP_FRAMECHANGED`: Flux never
changes a window's styles.
*Acceptance:* a synthetic hung window is placed without the placement thread
blocking more than 50 ms.

**WS-38.** **Windows that resist.** After `SetWindowPos`, the resulting frame is
read back and compared to the target:

| Case | Detection | Behaviour |
| --- | --- | --- |
| Elevated / protected | `SetWindowPos` returns FALSE, `GetLastError() == ERROR_ACCESS_DENIED` | Red strip: "Windows will not let Flux move *Task Manager* — it runs with administrator rights." No retry. |
| Min/max size constraint | Result differs from target by > 2 px in either dimension | Keep the result, then re-centre it inside the target zone, and announce "*Calculator* placed at its smallest size." Never fight the app. |
| Exclusive fullscreen | `SHQueryUserNotificationState() == QUNS_RUNNING_D3D_FULL_SCREEN`, or the window is `WS_POPUP` without `WS_THICKFRAME` and its rect equals the monitor bounds | Refuse before touching it. Red strip: "*Game* is running fullscreen — leave fullscreen first." |
| Not responding | `IsHungAppWindow` | Place with `SWP_ASYNCWINDOWPOS` and announce "*App* is not responding; it will move when it recovers." |
| No target window | Foreground is the desktop, or the store has no pre-overlay foreground | Red strip: "No window to place." |

*Acceptance:* one manual matrix row per case (Section 8), plus a unit test on the
pure classifier that maps (returned rect, target rect, error code, style bits) to
one of these outcomes.

**WS-39.** **Gap.** A `placement_gap` setting, 0–32, default **0**, expressed in
DIPs at 96 dpi and scaled per monitor at placement time. The gap is applied
between zones *and* at the work-area edge, so a half-screen window with gap 8
sits 8 px from the screen edge and 4 px from its neighbour's edge (each zone
inset by half the gap on shared edges, the full gap on outer edges).
*Acceptance:* unit test: two adjacent halves with gap 8 have exactly 8 px between
their frames and 8 px to each outer edge.

**WS-40.** **Monitors.** `next-monitor` / `prev-monitor` order monitors by
`rcMonitor.left` then `.top`, wrapping. The window keeps its *relative* zone: a
window occupying the left half of monitor A becomes the left half of monitor B,
including when B has a different resolution, orientation or DPI. A window with no
recorded zone keeps its proportional position and size within the work area.
*Acceptance:* unit test moving a 1/3-width window from a 3840×2160 monitor to a
1920×1080 portrait monitor produces a 1/3-width window of the destination's work
area, fully inside it.

---

## 5. Layout profiles and restore

The report documents multi-monitor setups scrambling on wake because Windows
treats sleep as a monitor disconnect, with current workarounds amounting to
disabling Fast Startup and editing the registry; PowerToys #4 (293 👍) asks for
dock/undock profiles.

### 5.1 Identity

**WS-41.** A window's **identity key** — what a saved layout matches against on
restore — is, in order of preference:

1. `aumid` when present, plus the window class.
2. Otherwise `lowercase(exe path) + "|" + class_name`.
3. Plus a **discriminator** for apps that produce several windows of the same
   class: the *ordinal* of the window among same-key windows, ordered by
   `z_order` at capture time.

Title is stored alongside as a **hint**, used only to break ties when several
same-key windows are candidates for the same slot (highest `strsim` similarity
wins), never as part of the key itself.

> **Rejected alternative — exe + title as the key.** It is the obvious choice and
> it is wrong: titles change constantly and for reasons unrelated to identity. A
> browser's title is the current tab, an editor's is the current file, Explorer's
> is the current folder. Keying on it means a layout stops matching the moment
> the user does anything, which is the failure mode users would report as "layout
> restore doesn't work". Class is stable for a window's whole life and is what
> distinguishes a Terminal window from a Terminal find dialog, which is the
> distinction that actually matters here.
>
> **Rejected alternative — a persistent per-window id.** Windows offers none. The
> nearest thing is the window's creation time via `GetWindowThreadProcessId` plus
> process start time, which does not survive an app restart — and surviving an
> app restart is the whole point.

### 5.2 Topology fingerprint

**WS-42.** A **topology fingerprint** identifies a monitor arrangement:
`EnumDisplayMonitors` for the set, then `QueryDisplayConfig` /
`DisplayConfigGetDeviceInfo(DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME)` for each
monitor's stable **device path** and EDID manufacturer/product id. The
fingerprint is `sha256` over the sorted list of
`(device_path, edid_id, x, y, width, height, dpi_scale)`, and the *device paths
alone* are additionally stored as a **loose fingerprint**.

Match rules: an exact fingerprint match restores automatically; a loose match
(same monitors, moved or rescaled) is offered as a manual restore but never
applied automatically, because a rescaled layout is a guess.
*Acceptance:* unit test over three fixture topologies (laptop alone, laptop +
two docked 4K, laptop + one 1080p) asserting distinct exact fingerprints, and
that changing only a monitor's position produces a loose match but not an exact
one.

### 5.3 Capture, restore, storage

**WS-43.** `save_layout(name: Option<String>) -> LayoutProfile` captures every
window currently in the store that passes the switcher filter, plus its
`window_rect`, maximized/minimized state, `monitor_id`, and identity key. Minimized
windows are captured with their pre-minimize restored rect
(`GetWindowPlacement().rcNormalPosition`) so restoring a profile also restores
where a minimized window *will* appear. An unnamed save is named for the
topology ("Docked — 3 displays").
*Acceptance:* saving with a minimized window present, restoring it, then
un-minimizing it puts it in the saved position.

**WS-44.** `restore_layout(id)` applies the profile: for each saved window, find
the best live match by identity key (ordinal, then title similarity), then
restore-before-place per WS-36 and place per WS-37. Windows are placed in saved
z-order, bottom-most first, so the final z-order approximates the saved one
without any window being activated (`SWP_NOACTIVATE` throughout). Restoration is
capped at **8 windows in flight** and yields between batches so the desktop does
not freeze.
*Acceptance:* a 20-window profile restores in under 2 s with no window activated
(the foreground window is unchanged throughout).

**WS-45.** **Conflict handling.**

| Situation | Behaviour |
| --- | --- |
| A saved window is not running | Skipped. Counted and reported in the summary. Flux never launches an app to satisfy a layout — that is a different, much more surprising feature. |
| More live windows than saved slots for a key | Extra windows are left alone. |
| Fewer live windows than saved slots | Remaining slots skipped. |
| A saved window's monitor is missing | The window is placed on the **primary** monitor at the same *proportional* position within the work area, and the summary says so. |
| A window refuses to move (WS-38) | That window is reported; the rest of the restore continues. |

*Acceptance:* an integration test restores a 5-window profile with one app closed
and one monitor removed, and asserts three windows placed exactly, one
proportionally relocated, one skipped, and one summary listing all three
outcomes.

**WS-46.** **Automatic restore.** Opt-in, off by default. Triggers: a hidden
message window receives `WM_DISPLAYCHANGE`, or `WM_POWERBROADCAST` with
`PBT_APMRESUMEAUTOMATIC` / `PBT_APMRESUMESUSPEND`, or
`WM_WTSSESSION_CHANGE` / `WTS_SESSION_UNLOCK`. Handling: **debounce 4 s** (a dock
event produces a burst of `WM_DISPLAYCHANGE` as each monitor is enumerated),
then compute the fingerprint, then restore **only on an exact match** with a
saved profile. Anything else does nothing.
*Acceptance:* docking and undocking a laptop on the reference rig restores the
matching profile exactly once per event, no more than 6 s after the desktop
settles.

**WS-47.** Every automatic restore shows a **toast with Undo** for 8 s (the
existing `notify` strip, extended with an action button — the one place in Flux
that surface carries an action, and it earns it: an automatic restore is the
only thing Flux does that the user did not ask for at that moment). Undo replays
the pre-restore rects, which are captured as an implicit profile immediately
before applying.
*Acceptance:* Undo after an automatic restore returns every moved window to
where it was, within ±1 px.

**WS-48.** **Limits and storage.** At most **16 saved profiles**, at most **200
windows per profile**. Storage is a separate file, `layouts.json`, in the app
data directory beside `flux.config.json` — not inside it, because layouts churn
on every save and are large enough (a few KB per profile) to make the config file
unpleasant to hand-edit, which `config.rs` treats as a supported activity. Same
atomic-write and `#[serde(default)]` conventions as `config.rs`, so a file from a
newer build loads with unknown fields dropped rather than failing.

```jsonc
{
  "version": 1,
  "profiles": [{
    "id": "01J…",                  // ULID, stable across renames
    "name": "Docked — 3 displays",
    "fingerprint": "sha256:…",     // exact
    "monitors": ["\\\\?\\DISPLAY#…"],  // loose fingerprint, ordered
    "saved_at": 1756900000,
    "windows": [{
      "identity_key": "c:\\program files\\…\\code.exe|Chrome_WidgetWin_1",
      "ordinal": 0,
      "title_hint": "spec.md — contol-hud",
      "aumid": null,
      "monitor_id": "\\\\?\\DISPLAY#…",
      "rect": [0, 0, 1920, 1040],  // window_rect, physical px, monitor-relative
      "maximized": false,
      "minimized": false,
      "z": 3
    }]
  }]
}
```

Rects are stored **monitor-relative** so a profile survives a monitor being
re-positioned in Display Settings without its content changing.
*Acceptance:* saving a 17th profile fails with a clear message naming the limit;
a `layouts.json` with an unknown top-level field still loads.

---

## 6. Focus-stealing defence — **out of scope**

PowerToys #65 (165 👍) asks for a "don't let apps steal focus" toggle. It is a
**non-goal for Flux**, and this is the reasoning, recorded so it is not
relitigated:

- The actual mechanism is `SPI_SETFOREGROUNDLOCKTIMEOUT`, a **system-wide user
  setting**. Flux writing it would be an unrequested change to the user's system
  configuration that outlives Flux's own process and is invisible in Flux's UI —
  precisely the class of change a launcher must not make silently. If a user
  wants it, the honest product is a Settings *result* that deep-links to the
  place it is configured, which Section 02 gives for free.
- Genuinely preventing a determined app from taking the foreground requires
  either a global CBT hook (`WH_CBT` / `WH_SHELL`) injected into every process,
  or hooking `SetForegroundWindow` — both out of scope for a Tauri app, both
  fatal to the antivirus posture Section 01 is already managing, and both
  incompatible with an unelevated process (a hook cannot be injected into
  elevated processes anyway, so it would fail exactly where focus theft is most
  annoying).
- The remaining implementable behaviour — noticing a foreground change Flux did
  not cause and yanking it back — is a focus fight, visible as flicker, and
  breaks legitimate activations (UAC prompts, incoming calls, crash dialogs).

**WS-49.** Flux ships **no** focus-stealing defence. It ships one adjacent thing
it can honestly do: Flux itself never takes the foreground except when the user
invokes it, and never calls `SystemParametersInfo` with
`SPI_SETFOREGROUNDLOCKTIMEOUT` on any code path.
*Acceptance:* a source-level grep for `SPI_SETFOREGROUNDLOCKTIMEOUT` returns
nothing outside this document; a CI check enforces it.

---

## 7. Non-goals

1. **Virtual desktop creation, switching, naming, or moving foreign windows.**
   Undocumented COM, GUIDs that change nearly every feature update, tools in that
   space breaking 2–3× a year, and PowerToys #58 sitting at 338 👍 with zero
   maintainer comments in seven years. The three documented
   `IVirtualDesktopManager` methods are the entire surface Flux touches (WS-11).
2. **An automatic tiling window manager.** komorebi (15,122 ★) and GlazeWM
   (12,721 ★) exist and are good. A launcher that continuously rearranges the
   desktop is a different product with a different failure mode; Flux places a
   window when asked and otherwise never moves anything, with the single
   explicitly opt-in exception of layout restore.
3. **Tabs for arbitrary windows.** Requires reparenting foreign windows
   (`SetParent` across processes), which is unsupported, breaks input routing and
   DPI handling, and produces exactly the class of instability that gets a
   utility uninstalled.
4. **Minimize-to-tray of foreign windows.** Same reparenting/subclassing hazards,
   plus it leaves windows in a state no other tool can recover if Flux crashes.
5. **A separate Mission Control view.** Tried and removed
   (`docs/superpowers/specs/2026-08-21-mission-control-design.md`). Windows
   belong in the one search pool, not behind a second hotkey and a second mental
   model. The tile and grid work from that spec survives as the active-apps strip
   and `WindowTile.tsx`; the *view* does not come back.
6. **Closing windows from Flux.** Enumerating and switching is safe; a
   destructive action on a foreign window from a fuzzy search result is not, and
   `WM_CLOSE` on the wrong row loses work.
7. **Placement of windows on non-current virtual desktops.** They cannot be
   reliably measured while cloaked, and moving one blind is worse than declining.

---

## 8. Accessibility and feedback

**WS-50.** Every switch and every placement produces a **screen-reader
announcement** through a single `aria-live="polite"` region owned by the overlay
shell. Wording is fixed:

| Action | Announcement |
| --- | --- |
| Switch succeeded | "Switched to *Visual Studio Code*, spec.md." |
| Switch succeeded, restored from minimized | "Restored and switched to *Notepad*." |
| Placement succeeded | "*Edge* moved to the left half of *Display 2*." |
| Placement partially succeeded | "*Calculator* placed at its smallest size." |
| Layout restored | "Layout *Docked — 3 displays* restored. 12 windows placed, 2 apps not running." |

Announcements fire before the overlay hides, because a live region on an unmounted
tree announces nothing.

*Implemented 2026-09-05, T16, in its switch half.* The two switch wordings are
announced through the overlay's polite region (`src/components/SearchBar.tsx`).
The three placement and layout wordings have no verb in this build, because
WS-29 and the layout profiles are Horizon 2, and they land with them.
*Acceptance:* NVDA and Narrator each read the announcement for a switch, a
placement and a layout restore.

**WS-51.** **Visual confirmation for placement**, which happens with the overlay
hidden and would otherwise be silent: a zone outline is drawn on the target
monitor for 320 ms — a click-through, non-activating, `WS_EX_TRANSPARENT |
WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW` layered window — matching the accent colour.
Suppressed under `prefers-reduced-motion` (the outline appears and disappears
without the fade, per `MotionProvider`'s existing contract) and disableable in
Settings.
*Acceptance:* the outline never takes focus (the placed window remains
foreground) and never appears in `list_windows` (it is own-process, so WS-19
covers it).

**WS-52.** **Failure is visible.** Every `Refused` outcome, every `WindowGone`
with no re-resolution, every refused placement and every layout conflict routes
to the existing red strip in `src/lib/notify.tsx` — the app's single channel for
"that did not work", already used by the active-apps strip. Failures that happen
while the overlay is hidden (a placement chord) show the strip by briefly
presenting the overlay in a *message-only* mode for 3 s: no search field, no
results, dismissible with Esc.
*Acceptance:* pressing `Ctrl+Alt+Left` with an elevated window focused shows the
message within 400 ms and dismisses itself; the desktop is otherwise untouched.

**WS-53.** Background failures do **not** route to the strip: reconciliation
sweeps, capture failures, and hook re-registration all stay `console.error` /
`eprintln!`, matching the rule `notify.tsx` already documents. A user-initiated
action always reports; a background one never does.
*Acceptance:* unplugging a monitor with automatic restore **off** produces no
user-visible message.

---

## 9. Testing

### 9.1 Unit — pure functions, no windows

The placement math is extracted into a `placement` module of pure functions over
`Rect`, so all of it is testable with no desktop:

```rust
pub fn zone_rect(zone: Zone, work: Rect, gap: i32) -> Rect;
pub fn apply_inset(target: Rect, inset: Inset) -> Rect;
pub fn relative_zone(window: Rect, work: Rect) -> Option<Zone>;
pub fn transpose_to_monitor(window: Rect, from: Rect, to: Rect) -> Rect;
pub fn cycle(zone: Zone, presses: u8) -> Zone;
pub fn classify_result(target: Rect, actual: Rect, err: Option<u32>, style: u32) -> PlacementOutcome;
```

**WS-54.** Fixture set, used by every test above: 100 % 1920×1080 primary with
bottom taskbar; 150 % 3840×2160 with left taskbar; 100 % 1080×1920 portrait;
125 % 2560×1440 secondary at negative x. Cases: every zone on every fixture; gap
0, 8 and 32; the frame inset (WS-35) at each scale; a window smaller than its
zone; a window larger than the monitor; a window straddling two monitors.
*Acceptance:* ≥ 40 cases, all passing, and every arithmetic branch in
`placement` covered.

**WS-55.** Filter tests extend the existing `WindowFacts` pattern in
`windows_list.rs` (which already covers hidden/tool/cloaked/untitled/own-pid) with
root-owner, `WS_EX_APPWINDOW`, zero-size, denylisted class, and the cloaked-plus-
other-desktop split from WS-12.
*Acceptance:* one test per new rule; the existing four still pass unchanged.

**WS-56.** Fingerprint and identity-key tests: three topology fixtures produce
distinct exact fingerprints and the expected loose matches; identity keys are
stable across a title change and distinct across a class change.

### 9.2 Integration — a synthetic window harness

**WS-57.** A test binary `flux-testwin.exe` (a `[[bin]]` in `src-tauri`, built
only under `cfg(test)`/a dev feature) spawns windows to order:

```
flux-testwin --class <name> --title <text> --size WxH --at X,Y
             [--tool] [--owned-by <hwnd>] [--min-size WxH] [--hang-after <ms>]
             [--minimized] [--maximized]
```

It prints each created hwnd to stdout and exits on stdin EOF, so a test can
create a known desktop, act on it, and tear it down deterministically.

*Implementation note (2026-09-05).* The harness is an **unconditional
`[[bin]]`**, not one gated on `cfg(test)` or a dev feature. Cargo cannot gate a
binary on a test profile at all, and the feature-flag version of this was
considered and rejected: a flag CI has to remember to pass is a job that
silently tests nothing the first time somebody copies the workflow without it,
and the failure mode is a green tick. So `cargo build --release` emits
`flux-testwin.exe` beside `flux.exe`. Two consequences are handled rather than
tolerated: PA-30's installed-footprint step excludes it from the `*.exe` glob
**by name**, so the 40 MB ceiling is not charged for bytes nobody receives, and
`tauri.conf.json` declares no `externalBin`, so the MSI carries the main binary
and nothing else and the harness never reaches an installed machine.

*Correction (2026-09-05).* The second half of that sentence is false, and was
written before any MSI existed to check it against. `externalBin` is about
sidecars; it has no bearing on the crate's own `[[bin]]` targets, and Tauri's
WiX template emits a component for **every** binary in the manifest. The first
MSI ever built carries `flux-testwin.exe` as the component `flux_testwin` and
installs it into `%ProgramFiles%\Flux\` beside `flux.exe`. So WS-57's harness
does reach an installed machine, it is 290,816 bytes of the installed footprint,
and PA-30's step excluding it by name was excluding bytes users do receive. The
step now weighs the MSI's own file table instead. Keeping the harness out of the
bundle needs the binary moved to a separate crate or behind a mechanism Tauri's
bundler respects, which is a manifest change and is not made here; the deviation
is recorded in `docs/KNOWN-ISSUES.md`. PA-62's reproducibility gate does not compare it either, for the same
reason: it is not an artefact anyone is given.

**WS-58.** Integration tests built on the harness, gated on `FLUX_INTEGRATION=1` (they need a
real desktop, like the existing `lists_the_real_desktop`) and run in a dedicated
CI job on a Windows runner with an interactive session:

| Test | Asserts |
| --- | --- |
| enumerate | Exactly the harness windows that should be kept are kept |
| switch | Focus verified within 450 ms; `last_focused_at` advanced |
| switch a minimized window | Restored and foreground |
| stale handle | Harness window killed between list and focus → one red strip, list refreshed (WS-13) |
| re-resolution | Killed and recreated with the same class/exe → focused silently |
| place | `left-half` lands the *frame* on the work-area half within ±1 px (WS-35) |
| min-size window | Placed as large as allowed, centred in the zone, correct announcement |
| hung window | Placed asynchronously; the placement thread never blocks > 50 ms |
| monitor move | Zone preserved across a scale change (needs a two-monitor runner; skipped with a recorded reason otherwise) |
| layout round-trip | Save → scramble → restore returns every window within ±1 px |
| layout with a gone window | Skipped and reported; the rest restored |
| hook loss | Hooks removed at runtime; the reconciliation sweep recovers within 6 s |

*Implementation note (2026-09-04).* The rows are **not** `#[ignore]`d. They
are gated on `FLUX_INTEGRATION=1` instead, because CI has to run exactly
this set as a job of its own and `--ignored` also selects the
benchmark-shaped tests that print machine numbers. They live in-module
(`window_store`, `window_focus`, `windows_list`, each under `mod
integration`) rather than in `tests/`, because those modules are private on
the library and the hook-loss row needs internals no other crate can see —
`shutdown` posts `WM_QUIT` to a thread id, and `EVENT_TX` is what makes
"the hooks are really gone" observable rather than assumed. One CI job,
`integration`, runs `cargo test integration:: -- --test-threads=1` on a
GitHub-hosted `windows-latest` runner, which provides the interactive
desktop these need; the fallback if that proves flaky is a self-hosted
label, recorded in `docs/KNOWN-ISSUES.md` rather than left to be
rediscovered.

*Owner ruling, 2026-09-05, on the six rows that do not run.* Place, min-size
window, hung window, monitor move, layout round-trip and layout with a gone
window are **deferred with the code they test**, not dropped: every one of them
exercises `placement.rs` or `layouts.rs`, and those are Horizon 2. They stay in
the table above at full weight.

*Corrected 2026-09-04 (T18).* This ruling said the harness already carried
every flag those rows need, naming `--hang-after` among them. It does not:
`--hang-after` had neither a row nor a caller and was deleted at T16, and it
was the only way the harness's message pump could be stopped deliberately. Five
of the six rows are a test to write against `--min-size`, `--at` and the `move`
command; the **hung window** row also needs that flag built back, alongside
`placement.rs`. The estimate is still hours rather than a work item.

*Corrected 2026-09-05 (T3-W4).* `--hang-after` is built back, and it is a
**per-window** flag rather than a mode of the harness. The window it names is
created on a thread of its own, with its own message pump, and that thread
stops pumping at the deadline and sleeps for good. The main thread — which
pumps every other window and reads the command channel — is untouched, so a
test can create a hung window, assert over it, and go on driving the harness,
which is what WS-57's "exits on stdin EOF" teardown depends on. The hang is in
the pump rather than in the window procedure deliberately: a procedure that
slept would only stop the thread once a message happened to arrive after the
deadline, so a hang nobody sent a message to would never start. `close`,
`retitle` and `move` aimed at a hung window are refused with a message, because
`DestroyWindow` only works from the creating thread and
`SetWindowTextW`/`SetWindowPos` wait on it; the window goes when the process
does. WS-58's own **hung window** row is a *placement* row and still waits on
`placement.rs`, so it stays deferred with the other five; what the flag now has
is a caller in section 02's enumeration —
`windows_list::tests::integration::a_hung_window_is_marked_hung_and_is_still_listed`,
which asserts that a window that has stopped pumping reads as hung via
`IsHungAppWindow` and is still enumerated with a readable title (WS-20, SI-34)
within a 20 s budget. Twenty seconds and not `APPEAR_MS`: Windows calls a
thread hung after about five seconds without a pump, and `IsHungAppWindow`
answers on that rule. The integration job's row count is 15.

*Corrected 2026-09-04 (T19).* `--no-taskbar` went the same way and at the same
time: it had neither a row nor a caller, T16 deleted it beside `--hang-after`,
and until now the WS-57 signature block above still advertised it. It is
removed from that block. Unlike `--hang-after` nothing is waiting on it — no
row of the twelve needs a window kept off the taskbar — so it is not owed by
any deferred test, and it should be built back only if a row that needs it is
written.

The rule that follows from that, stated so it cannot be read as optional: **a
build that ships placement with fewer than twelve rows passing has broken
WS-58.** The six are not a lower bar that 0.2 met; they are the whole
requirement, and six of them are simply not yet due. The other six run today,
and SI-94's two-windows-one-process case runs beside them.


**WS-59.** A **performance gate** in the same job: enumeration p99 < 25 ms on a
400-window synthetic desktop; switch p99 < 450 ms; a 20-window layout restore
< 2 s; idle CPU with hooks installed and the overlay hidden < 0.5 % of one core
over 60 s. Regressions fail the build — Section 05 makes these numbers a public
claim, so they are tested, not aspired to.

*Implementation note, 2026-09-04 (T18) - which of the four are gated, and how.*

- **(a) Enumeration p99 < 25 ms** is measured by `flux_bench` in `src-tauri/src/perf/bench.rs` on a 400-window synthetic desktop, written to `perf-report.json` as `window_enumeration_p99`, and gated by `scripts/perf-gate.mjs` against the ceiling and against the previously promoted number (SI-95).
- **(b) Switch p99 < 450 ms** is gated by the WS-58 integration row `switch_focuses_a_harness_window_inside_the_budget` in `src-tauri/src/window_focus.rs`, which times real switches to a `flux-testwin` window on the interactive desktop the `integration` job provides. It takes the **median of five attempts** and fails when that median is over 450 ms, printing all five. *Corrected 2026-09-04 (T19): it was the best of three.* A minimum is the wrong statistic to gate on — it passes whenever any one attempt gets a clean run, so a chain that had become slow for most users would still be green off its one lucky attempt. A median of five needs three of the five inside the budget, which is a claim about the typical switch rather than about the best one the machine can produce, and it still tolerates two attempts landing while something else on a shared runner is compiling. The Rust bench's `switch_chain_modelled_ms` is **not** this number and is not in the budget table: it is a model of the waiting the chain would do, driven against a fake desktop and a fake clock, and it is asserted against `VERIFY_POLLS` and `VERIFY_INTERVAL_MS` by `the_switch_chain_bench_matches_its_two_constants` alone. *Corrected 2026-09-04 (T19):* until now `flux_bench` also asserted that modelled constant against a 450 ms ceiling, which read as a second gated switch budget and was not one — the fake clock produces the same number on every run, so it could not fail for any reason a code change would cause. That assertion is removed; the model has exactly one check, and the budget has exactly one gate.
- **(c) A 20-window layout restore < 2 s** is **unmeasured in 0.2**. `layouts.rs` is Horizon 2, so there is nothing to time; see `docs/KNOWN-ISSUES.md`.
- **(d) Idle CPU < 0.5 % of one core over 60 s** is **unmeasured in 0.2**. It needs a quiet machine left running, which neither CI nor the release script has, and a figure taken beside anything else is a measurement of that other thing; see `docs/KNOWN-ISSUES.md`.

### 9.3 Manual matrix

**WS-60.** Run before each release; recorded in the release checklist. Cases the
harness cannot produce:

| Case | Expected |
| --- | --- |
| Elevated Task Manager, unelevated Flux | Listed; switch → `Refused { Elevated }` with the WS-38 message; placement refused with the same message |
| Elevated Task Manager, `uiAccess` build | Switch and placement both succeed |
| UWP: Settings, Calculator, Store | Correct `exe`, correct icon, correct `aumid`; suspended and resumed each still correct (WS-17) |
| Suspended UWP ghost | Absent from the list |
| Window on virtual desktop 2 | Listed and badged; Enter switches desktop and focuses |
| Fullscreen game (exclusive) | Placement refused with the fullscreen message; no crash, no minimize |
| Borderless fullscreen game | Placement works (it is an ordinary window); the outline is drawn |
| Chromium/Electron preview | A real thumbnail, not black — the defect this build fixes via Section 01's WGC path |
| WGC border | No persistent yellow border on any previewed window (WS-25) |
| Dock / undock | Exact-match profile restores once, toast with working Undo |
| Sleep / resume | Same, and no restore when no profile matches |
| Multi-DPI drag | A window placed on a 150 % monitor is correct after being dragged there from 100 % |
| Intel driver conflict | `Ctrl+Alt+Arrow` unavailable → Settings shows it as held; other chords work |
| Screen readers | NVDA and Narrator read all five WS-50 announcements |

*Implementation note (2026-09-04).* The table above ships as
`docs/release/manual-matrix.md`, and `scripts/verify-release.ps1` prints it
as a numbered checklist at the end of its run, so the person doing the
release has it in front of them. That file also records which rows are N/A
in 0.2 — every placement and layout row, and the `uiAccess` row, which needs
a signed binary in a trusted location.


---

## 10. Files that change

| Path | Change |
| --- | --- |
| `src-tauri/src/windows_list.rs` | `ActiveApp` → `WindowInfo`; filter rules WS-14–WS-20; `focus_window` becomes the WS-5 chain returning `SwitchOutcome` |
| `src-tauri/src/window_store.rs` | **New.** WinEvent hooks, the hook thread and its pump, the store, `flux:windows-changed`, MRU and z-order |
| `src-tauri/src/placement.rs` | **New.** Pure zone math (WS-54) plus the `SetWindowPos` driver and the placement worker thread |
| `src-tauri/src/layouts.rs` | **New.** Topology fingerprint, capture, restore, `layouts.json` |
| `src-tauri/src/thumbs.rs` | Capture backend replaced by Section 01's WGC path; the capture *policy* of WS-24–WS-28 lands here |
| `src-tauri/src/lib.rs` | `HotkeyState` becomes a command-id map (WS-32); new commands registered; the display/power message window |
| `src-tauri/src/config.rs` | `placement_chords`, `placement_gap`, `placement_outline`, `auto_restore_layouts` |
| `src/lib/commands.ts` | `WindowInfo`, `SwitchOutcome`, placement and layout command wrappers |
| `src/components/LiveWindows.tsx` | Event subscription instead of `useVisiblePoll`; visible-tile capture scoping (WS-27) |
| `src/components/ActiveApps.tsx` | `SwitchOutcome` handling; WS-7 comment |
| `src/components/WindowTile.tsx` | Desktop and restricted badges |
| `src/lib/shotCache.ts` | Key becomes `hwnd + identity_key` (WS-28) |
| `src/lib/useShotSweep.ts` | Sweep driven by the store's change events rather than a bare 60 s interval |
| `src/lib/notify.tsx` | Optional action button, for the restore Undo (WS-47) |

---

## 11. Open questions

Only genuine product-owner calls remain; everything else above is decided.

1. **Are placement chords on by default, or opt-in?** They are the feature's main
   surface, and a launcher that quietly claims eight chords on install is the
   behaviour users complain about in every competitor. The spec assumes **on by
   default with a single visible switch in Settings and a first-run mention**;
   the alternative is off-by-default with the overlay commands still working,
   which is safer and less discoverable.
2. **Does `restore` (`Ctrl+Alt+Down`) also un-maximize a window Flux never
   placed?** Treating it as a general "un-maximize" is more useful and less
   predictable; the spec currently restores only Flux's own pre-placement state
   and does nothing otherwise.
3. **Should automatic layout restore ever be on by default after the user has
   saved at least one profile?** The spec says no — Flux moving windows
   unprompted is the largest trust cost in this section — but a user who has
   saved a docked profile arguably asked for exactly that.
