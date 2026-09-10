use serde::Serialize;
use std::ffi::c_void;
use tauri::AppHandle;
use windows::core::{BOOL, PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, RECT};
use windows::Win32::Graphics::Dwm::{
    DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS,
};
use windows::Win32::Graphics::Gdi::{
    EnumDisplayMonitors, GetMonitorInfoW, MonitorFromWindow, HDC, HMONITOR, MONITORINFO,
    MONITORINFOEXW, MONITOR_DEFAULTTONEAREST,
};
use windows::Win32::Storage::EnhancedStorage::PKEY_AppUserModel_ID;
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::Shell::PropertiesSystem::{IPropertyStore, SHGetPropertyStoreForWindow};
use windows::Win32::UI::Shell::{IVirtualDesktopManager, VirtualDesktopManager};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, FindWindowExW, GetAncestor, GetClassNameW, GetWindowLongPtrW, GetWindowRect,
    GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
    IsZoomed, GA_ROOTOWNER, GWL_EXSTYLE, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
};

// ponytail: icon cards not DWM thumbnails, upgrade path DwmRegisterThumbnail

/// One top-level window as Flux knows it (WS-1).
///
/// Two halves, and the split is load-bearing. `row` is everything a *reading*
/// of the window produces and everything the frontend draws; `last_focused_at`
/// and `z_order` are maintained by the window store across passes — mixing the
/// two sources is how `last_focused_at` ends up meaning "when we last looked".
///
/// The split is also what makes "did this window change?" a derive rather than a
/// hand-written field list: `window_store::same_row` is `a.row == b.row`, and a
/// field added to `Row` is compared from the moment it exists. The hand-written
/// list this replaces had silently omitted `icon`, so a window whose icon had
/// just been extracted was never announced.
///
/// `#[serde(flatten)]` keeps the wire shape flat: the frontend's `WindowInfo`
/// sees one object with every field at the top level, exactly as before.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct WindowInfo {
    #[serde(flatten)]
    pub row: Row,
    /// Monotonic ms since Flux started, of the last `EVENT_SYSTEM_FOREGROUND`
    /// naming this window. 0 for a window never seen focused this session.
    pub last_focused_at: u64,
    /// 0 = topmost in the current z-order among kept windows, ascending. The
    /// enumeration order `EnumWindows` already gives, materialised so 02 can
    /// use it as a tiebreak without re-deriving it (SI-10).
    pub z_order: u32,
}

/// Everything a single reading of a window says about it — which is exactly
/// what a row draws. See `WindowInfo` for why this is its own struct.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct Row {
    /// Identity for the lifetime of the window, and only that. Windows recycles
    /// handles, so nothing outside a single session may key on it — see
    /// `identity_key` for the durable form.
    pub hwnd: isize,
    pub pid: u32,
    /// Full image path of the process that owns the *content*. For a UWP window
    /// this is the app, not ApplicationFrameHost.exe (WS-17). Empty for a
    /// restricted process whose image path could not be read (SI-34).
    pub exe: String,
    /// Base name without extension: "msedge", "WindowsTerminal". Precomputed
    /// because 02 matches against it on every keystroke (SI-23).
    pub exe_name: String,
    /// AppUserModelID where the window has one. The most stable identity
    /// Windows offers, and the first key layout matching tries.
    pub aumid: Option<String>,
    pub title: String,
    /// Win32 class name. Cheap, stable across a window's life, and the only
    /// thing that distinguishes a Terminal window from its find dialog.
    pub class_name: String,
    /// Stable id of the monitor holding the window. WS-1 specifies the device
    /// path from `QueryDisplayConfig`; this interim carries the display device
    /// name (`\\.\DISPLAY2`), which is stable enough for SI-32's badge and is
    /// *not* stable enough for WS-42's topology fingerprint — see the
    /// `TODO(WS-42)` at `monitor_facts`, which is where the widening lands.
    pub monitor_id: String,
    /// Visible frame (DWMWA_EXTENDED_FRAME_BOUNDS), x/y/w/h, virtual-desktop
    /// physical pixels. Meaningless while `minimized`.
    pub rect: [i32; 4],
    /// The window rect Win32 actually positions (GetWindowRect), same space.
    /// Kept alongside `rect` because placement math must convert between them
    /// and the delta is per-window, not a constant (WS-35).
    pub window_rect: [i32; 4],
    /// The full rect of the monitor holding the window, same space and shape as
    /// `rect` — the active-apps strip lays tiles out against it.
    pub monitor: [i32; 4],
    /// The visible frame intersects no attached monitor (SI-32): the
    /// multi-monitor wake scramble, where a window is stranded outside the
    /// virtual desktop. Never true of a minimized window, which Windows parks
    /// off-screen by design.
    pub off_screen: bool,
    pub minimized: bool,
    pub maximized: bool,
    /// DWM says it is not on screen: a suspended UWP app, or a window on
    /// another virtual desktop. The two are told apart by `on_current_desktop`
    /// (WS-12).
    pub cloaked: bool,
    /// `IVirtualDesktopManager::IsWindowOnCurrentVirtualDesktop`. `None` when
    /// the interface is unavailable or the call failed — treated as `true`.
    pub on_current_desktop: Option<bool>,
    /// Opaque desktop GUID from `GetWindowDesktopId`, for grouping only. Flux
    /// never interprets, names, orders or creates these.
    pub desktop_id: Option<String>,
    /// The owning process refused `PROCESS_QUERY_LIMITED_INFORMATION`, which in
    /// practice means elevated or protected. Drives WS-9's refusal and the
    /// `Elevated` badge 02 renders (SI-34).
    pub restricted: bool,
    /// Durable identity for layout profiles and cross-session MRU (WS-41).
    pub identity_key: String,
    pub icon: Option<String>,
}

/// Reads reach through to the reading: `w.title` rather than `w.row.title`, so
/// the split above costs nothing at every call site that only wants a field.
/// Writes go through `w.row` explicitly, which is the half of the distinction
/// worth being loud about.
impl std::ops::Deref for WindowInfo {
    type Target = Row;

    fn deref(&self) -> &Row {
        &self.row
    }
}

/// Everything the keep/drop decision needs, read off a window in one pass.
/// Split out as plain data so the predicate below is testable without windows.
#[derive(Debug, Clone)]
pub struct WindowFacts {
    pub visible: bool,
    pub tool_window: bool,
    /// `WS_EX_APPWINDOW` — the style that puts an owned window in Alt-Tab
    /// anyway (WS-14).
    pub ex_appwindow: bool,
    /// `GetAncestor(hwnd, GA_ROOTOWNER) == hwnd` (WS-14).
    pub root_owner_is_self: bool,
    pub cloaked: bool,
    /// `None` when `IVirtualDesktopManager` is unavailable — treated as `true`.
    pub on_current_desktop: Option<bool>,
    pub class_name: String,
    pub title: String,
    pub pid: u32,
    /// Visible frame size in physical px (WS-15).
    pub width: i32,
    pub height: i32,
}

/// Classes that are never a switchable window (WS-16). One `const`, each entry
/// named, because a denylist without provenance is a list nobody dares change.
pub const CLASS_DENYLIST: &[&str] = &[
    "Progman",                                           // the desktop's Program Manager window
    "WorkerW",                    // the wallpaper host the desktop spawns beside it
    "Shell_TrayWnd",              // the taskbar
    "Shell_SecondaryTrayWnd",     // the taskbar on every other monitor
    "Windows.UI.Core.CoreWindow", // a UWP core window promoted to top level
    "ApplicationManager_DesktopShellWindow", // the shell's app manager surface
    "Windows.UI.Composition.DesktopWindowContentBridge", // XAML islands in shell surfaces
    "EdgeUiInputTopWndClass",     // the legacy edge-gesture input sink
    "MultitaskingViewFrame",      // Task View
];

/// The class UWP apps are hosted in, whose owning process is
/// `ApplicationFrameHost.exe` rather than the app (WS-17).
pub const UWP_FRAME_CLASS: &str = "ApplicationFrameWindow";

/// The child of a UWP frame that belongs to the app's own process (WS-17).
pub const UWP_CORE_CLASS: &str = "Windows.UI.Core.CoreWindow";

/// The Alt-Tab filter: a real, on-screen, titled window belonging to some other
/// process, that is its own root owner (WS-14–WS-20).
///
/// Cloaked is not a blanket drop any more (WS-12): a cloaked window on the
/// current desktop is a suspended UWP ghost and is dropped, while a cloaked
/// window on *another* virtual desktop is a real window the user can switch to
/// and is kept, badged. `None` from the virtual-desktop interface means "we do
/// not know", which is treated as the current desktop and therefore a ghost —
/// the pre-WS-12 behaviour, so a machine without the interface loses nothing it
/// had.
pub fn keep_window(facts: &WindowFacts, self_pid: u32) -> bool {
    if !facts.visible || facts.tool_window {
        return false;
    }
    // WS-14: its own root owner, or an owned window that asked for Alt-Tab.
    if !facts.root_owner_is_self && !facts.ex_appwindow {
        return false;
    }
    if CLASS_DENYLIST.contains(&facts.class_name.as_str()) {
        return false;
    }
    // WS-15: a 1x1 message sink is visible and titled and is not a window.
    if facts.width < MIN_WINDOW_PX || facts.height < MIN_WINDOW_PX {
        // A minimized window has no meaningful frame, so the size rule cannot
        // apply to it — Windows parks those at -32000 with a zero-ish rect.
        if !(facts.width == 0 && facts.height == 0) {
            return false;
        }
    }
    if facts.cloaked && facts.on_current_desktop.unwrap_or(true) {
        return false;
    }
    facts.pid != 0 && facts.pid != self_pid && !facts.title.trim().is_empty()
}

/// Below this, in either dimension, a window is a message sink (WS-15).
pub const MIN_WINDOW_PX: i32 = 8;

/// The durable identity a layout profile matches against (WS-41), without the
/// ordinal discriminator — that is the store's, because it needs the whole set.
pub fn identity_key(aumid: Option<&str>, exe: &str, class_name: &str) -> String {
    match aumid {
        Some(id) if !id.is_empty() => format!("{id}|{class_name}"),
        _ => format!("{}|{class_name}", exe.to_lowercase()),
    }
}

/// `C:\Program Files\...\Code.exe` → `Code`. Base name, extension dropped —
/// SI-24 matches on this and never on the path, so `local` must not find Slack.
pub fn exe_base_name(exe: &str) -> String {
    let base = exe.rsplit(['\\', '/']).next().unwrap_or(exe);
    // A name with no dot keeps every character: WS-17's UWP fallback returns a
    // bare display name, not a filename, and must pass through unchanged.
    base.rsplit_once('.')
        .map_or(base, |(stem, _)| stem)
        .to_string()
}

/// Reads the two cheap local flags first and gives up on anything they already
/// rule out. EnumWindows yields several hundred handles every time the overlay
/// opens and most of them are invisible, so the DWM round-trip and the title
/// copy — the only calls here that leave the process — are paid for by the
/// handful of windows that can still survive the filter (WS-20).
///
/// The cloak query stays ahead of the title fetch: `GetWindowTextW` sends
/// WM_GETTEXT to another process and blocks if that process is hung, so a
/// suspended UWP ghost is better dropped before we ever ask it for its name.
fn window_facts(hwnd: HWND, desktops: Option<&IVirtualDesktopManager>) -> WindowFacts {
    // SAFETY: `hwnd` came straight from EnumWindows. Every call here tolerates a
    // window that died in between, reporting zero/false rather than faulting.
    unsafe {
        let visible = IsWindowVisible(hwnd).as_bool();
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        let tool_window = ex & WS_EX_TOOLWINDOW.0 != 0;
        let ex_appwindow = ex & WS_EX_APPWINDOW.0 != 0;
        if !visible || tool_window {
            return WindowFacts {
                visible,
                tool_window,
                ex_appwindow,
                root_owner_is_self: false,
                cloaked: false,
                on_current_desktop: None,
                class_name: String::new(),
                title: String::new(),
                pid: 0,
                width: 0,
                height: 0,
            };
        }

        // Class name next: still local, and it is what drops the denylist and
        // routes the UWP frame resolution below.
        let class_name = window_class(hwnd);
        let root_owner_is_self = GetAncestor(hwnd, GA_ROOTOWNER) == hwnd;
        let frame = frame_rect(hwnd);

        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        let cloaked = is_cloaked(hwnd);
        WindowFacts {
            visible,
            tool_window,
            ex_appwindow,
            root_owner_is_self,
            cloaked,
            // Only asked for when it can change the answer: the interface is a
            // COM call and every non-cloaked window is on some desktop anyway.
            on_current_desktop: if cloaked {
                on_current_desktop(hwnd, desktops)
            } else {
                None
            },
            class_name,
            title: window_title(hwnd),
            pid,
            width: frame[2],
            height: frame[3],
        }
    }
}

/// The class name, or an empty string for a window that has just died.
///
/// Safe: `GetClassNameW` imposes no precondition a caller could violate — any
/// handle value is tolerated and reports zero — so marking it `unsafe` asked
/// callers to promise something that was never required.
fn window_class(hwnd: HWND) -> String {
    let mut buf = [0u16; 256];
    // SAFETY: writes at most `buf.len()` u16s into `buf` and returns how many.
    let len = unsafe { GetClassNameW(hwnd, &mut buf) };
    String::from_utf16_lossy(&buf[..len.max(0) as usize])
}

/// A failed DWM query means "not cloaked" — the attribute is unsupported on some
/// window classes, and treating those as ghosts would hide real windows.
unsafe fn is_cloaked(hwnd: HWND) -> bool {
    let mut cloaked = 0u32;
    let queried = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            (&raw mut cloaked).cast::<c_void>(),
            size_of::<u32>() as u32,
        )
    };
    queried.is_ok() && cloaked != 0
}

/// The one virtual-desktop surface Flux touches (WS-11): the two documented
/// read-only methods, and never `MoveWindowToDesktop`.
///
/// One instance per *pass*, threaded through `window_for_with`: the manager is
/// apartment-bound, so it cannot be a process-wide singleton, but activating it
/// once per window was a `CoCreateInstance` for every handle `EnumWindows`
/// yielded.
pub fn virtual_desktop_manager() -> Option<IVirtualDesktopManager> {
    // SAFETY: CoCreateInstance either yields a live interface or an error; the
    // caller may be on a thread with no apartment, which is an error, not UB.
    unsafe { CoCreateInstance(&VirtualDesktopManager, None, CLSCTX_ALL).ok() }
}

fn on_current_desktop(hwnd: HWND, desktops: Option<&IVirtualDesktopManager>) -> Option<bool> {
    let manager = desktops?;
    // SAFETY: `hwnd` is a live top-level window; the call writes only its out
    // parameter and reports a failure for a window that died in between.
    unsafe { manager.IsWindowOnCurrentVirtualDesktop(hwnd).ok() }.map(|b| b.as_bool())
}

fn desktop_id(hwnd: HWND, desktops: Option<&IVirtualDesktopManager>) -> Option<String> {
    let manager = desktops?;
    // SAFETY: as above — an opaque GUID out parameter, or an error.
    let guid = unsafe { manager.GetWindowDesktopId(hwnd).ok()? };
    if guid == windows::core::GUID::zeroed() {
        return None;
    }
    Some(format!("{guid:?}"))
}

/// The window's title, or an empty string. Safe for the same reason
/// `window_class` is: neither call has a precondition beyond a handle value.
fn window_title(hwnd: HWND) -> String {
    let len = unsafe { GetWindowTextLengthW(hwnd) };
    if len <= 0 {
        return String::new();
    }
    // The length is a hint, not a guarantee — a title can grow between the two
    // calls, so the copy's own return value decides how much is valid.
    let mut buf = vec![0u16; len as usize + 1];
    let copied = unsafe { GetWindowTextW(hwnd, &mut buf) };
    String::from_utf16_lossy(&buf[..copied.max(0) as usize])
}

/// [`window_title`] for a raw handle — FR-1's read of the prior window's name.
pub fn title_for(hwnd: isize) -> String {
    window_title(HWND(hwnd as *mut c_void))
}

/// Full image path for `pid`, or `None` when the process refuses to be opened.
/// Elevated and protected processes do; SI-34 keeps those windows anyway, with
/// `restricted: true` and an empty `exe`.
pub fn exe_path(pid: u32) -> Option<String> {
    // SAFETY: the handle is closed on every path out, including the failed query.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = vec![0u16; 32768]; // the long-path ceiling, not MAX_PATH
        let mut len = buf.len() as u32;
        let queried = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            PWSTR(buf.as_mut_ptr()),
            &mut len,
        );
        let _ = CloseHandle(handle);
        queried.ok()?;
        Some(String::from_utf16_lossy(&buf[..len as usize]))
    }
}

/// The AUMID a window declares, from its shell property store (WS-17).
fn window_aumid(hwnd: HWND) -> Option<String> {
    // SAFETY: the store is released by `Drop`; both calls report an error for a
    // window that has no property store rather than faulting.
    unsafe {
        let store: IPropertyStore = SHGetPropertyStoreForWindow(hwnd).ok()?;
        let value = store.GetValue(&PKEY_AppUserModel_ID).ok()?;
        let text = value.to_string();
        if text.is_empty() || text == "Empty" {
            return None;
        }
        Some(text)
    }
}

/// The pid that owns a UWP frame's *content* (WS-17).
///
/// `ApplicationFrameWindow` belongs to ApplicationFrameHost.exe; the app itself
/// lives in a `Windows.UI.Core.CoreWindow` child. A suspended app has no such
/// child, which is the caller's cue to keep whatever `exe` it already had.
fn uwp_content_pid(frame: HWND) -> Option<u32> {
    // SAFETY: FindWindowExW tolerates a dead parent and returns an error; the
    // pid query writes only to our local.
    unsafe {
        let mut class: Vec<u16> = UWP_CORE_CLASS.encode_utf16().collect();
        class.push(0);
        let child = FindWindowExW(Some(frame), None, PCWSTR(class.as_ptr()), None).ok()?;
        let mut pid = 0u32;
        GetWindowThreadProcessId(child, Some(&mut pid));
        (pid != 0).then_some(pid)
    }
}

/// The window's visible frame. DWM's answer first, because `GetWindowRect`
/// includes the invisible resize borders — about 7px of nothing on each side —
/// and a spatial layout built on those would draw every window slightly wider
/// than it looks on screen.
fn frame_rect(hwnd: HWND) -> [i32; 4] {
    let mut r = RECT::default();
    // SAFETY: both calls tolerate a window that died in between, leaving the
    // zeroed default rather than faulting.
    unsafe {
        if DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            (&raw mut r).cast::<c_void>(),
            size_of::<RECT>() as u32,
        )
        .is_err()
        {
            let _ = GetWindowRect(hwnd, &mut r);
        }
    }
    [r.left, r.top, r.right - r.left, r.bottom - r.top]
}

/// The rect Win32 positions, which is not the one the user perceives (WS-35).
fn positioned_rect(hwnd: HWND) -> [i32; 4] {
    let mut r = RECT::default();
    // SAFETY: tolerates a dead window, leaving the zeroed default.
    unsafe {
        let _ = GetWindowRect(hwnd, &mut r);
    }
    [r.left, r.top, r.right - r.left, r.bottom - r.top]
}

/// The full rect of the monitor nearest the window — nearest rather than
/// intersecting, so a window straddling two screens still belongs somewhere —
/// and that monitor's device name.
///
// TODO(WS-42): `monitor_id` is specified as the device path from
// `QueryDisplayConfig` / `DisplayConfigGetDeviceInfo(GET_TARGET_NAME)`, which
// is what survives a dock/undock and what the topology fingerprint hashes.
// `szDevice` here is `\\.\DISPLAY2` — an *index* into the current arrangement,
// so it is stable within a session and renames itself when monitors are added
// or reordered. Good enough for SI-32's badge, not good enough for a saved
// layout, and the layouts task is where the widening belongs.
fn monitor_facts(hwnd: HWND) -> ([i32; 4], String) {
    let mut info = MONITORINFOEXW {
        monitorInfo: MONITORINFO {
            cbSize: size_of::<MONITORINFOEXW>() as u32,
            ..Default::default()
        },
        ..Default::default()
    };
    // SAFETY: MONITOR_DEFAULTTONEAREST guarantees a live monitor handle even
    // for a stale hwnd, and the info query only writes to our struct. The cast
    // is the documented MONITORINFOEX contract: `cbSize` says which it is.
    unsafe {
        let mon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        if !GetMonitorInfoW(mon, (&raw mut info).cast::<MONITORINFO>()).as_bool() {
            return ([0, 0, 0, 0], String::new());
        }
    }
    let r = info.monitorInfo.rcMonitor;
    let name_len = info
        .szDevice
        .iter()
        .position(|&c| c == 0)
        .unwrap_or(info.szDevice.len());
    (
        [r.left, r.top, r.right - r.left, r.bottom - r.top],
        String::from_utf16_lossy(&info.szDevice[..name_len]),
    )
}

/// Every attached monitor's full rect, in virtual-desktop physical pixels.
///
/// SI-32 needs the *set* rather than the nearest one: `MonitorFromWindow` with
/// `MONITOR_DEFAULTTONEAREST` always names a live monitor, so it can never say
/// "this window is on none of them", which is exactly what the wake scramble
/// produces and exactly what the `Off-screen` badge is for.
pub fn monitor_rects() -> Vec<[i32; 4]> {
    let mut out: Vec<[i32; 4]> = Vec::new();
    // SAFETY: the callback only writes to `out`, which outlives this call, and
    // `EnumDisplayMonitors` is synchronous.
    unsafe {
        let _ = EnumDisplayMonitors(
            None,
            None,
            Some(push_monitor),
            LPARAM((&raw mut out) as isize),
        );
    }
    out
}

unsafe extern "system" fn push_monitor(
    monitor: HMONITOR,
    _dc: HDC,
    _clip: *mut RECT,
    lparam: LPARAM,
) -> BOOL {
    // SAFETY: `lparam` is the pointer `monitor_rects` passed in.
    let out = unsafe { &mut *(lparam.0 as *mut Vec<[i32; 4]>) };
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: writes only to our struct; a monitor detached mid-enumeration
    // reports false rather than faulting.
    if unsafe { GetMonitorInfoW(monitor, &mut info) }.as_bool() {
        let r = info.rcMonitor;
        out.push([r.left, r.top, r.right - r.left, r.bottom - r.top]);
    }
    BOOL(1)
}

/// Whether `rect` (x, y, w, h) overlaps any of `screens` by at least one pixel.
///
/// Pure, so SI-32's badge is testable against a fixture arrangement rather than
/// against whatever monitors the test machine has. A zero-area rect overlaps
/// nothing, which is the right answer: it is not on a screen.
pub fn intersects_any(rect: [i32; 4], screens: &[[i32; 4]]) -> bool {
    let [x, y, w, h] = rect;
    if w <= 0 || h <= 0 {
        return false;
    }
    screens
        .iter()
        .any(|&[mx, my, mw, mh]| x < mx + mw && mx < x + w && y < my + mh && my < y + h)
}

/// WS-17's fallback chain for a UWP frame whose `CoreWindow` child is gone.
///
/// A suspended Store app leaves its frame window behind with no child to take a
/// pid from, and the frame's own pid is ApplicationFrameHost.exe — which is how
/// every UWP row ends up called "Application Frame Host". In order: what the
/// store last saw this frame's content be, then a name derived from the AUMID.
///
/// The AUMID form is `PackageFamilyName!ApplicationId`, e.g.
/// `Microsoft.WindowsCalculator_8wekyb3d8bbwe!App`; the readable part is the
/// family name's last dotted segment with the publisher hash dropped. It is a
/// name, not a path — there is no image path to be had for a suspended app
/// without a package-manifest lookup — so it is returned as a bare base name
/// that `exe_base_name` passes through unchanged.
pub fn uwp_fallback_exe(remembered: Option<String>, aumid: Option<&str>) -> Option<String> {
    if let Some(exe) = remembered.filter(|e| !e.is_empty()) {
        return Some(exe);
    }
    let family = aumid?.split('!').next()?;
    let name = family.split('_').next().unwrap_or(family);
    let leaf = name.rsplit('.').next().unwrap_or(name);
    (!leaf.is_empty()).then(|| leaf.to_string())
}

/// EnumWindows hands each top-level window to this; `lparam` is the `Vec` below.
unsafe extern "system" fn push_hwnd(hwnd: HWND, lparam: LPARAM) -> BOOL {
    // SAFETY: `lparam` is the pointer `enumerate_hwnds` passed in, and EnumWindows
    // is synchronous, so the Vec is alive and exclusively ours for this call.
    let out = unsafe { &mut *(lparam.0 as *mut Vec<isize>) };
    out.push(hwnd.0 as isize);
    BOOL(1) // keep enumerating
}

fn enumerate_hwnds() -> Result<Vec<isize>, String> {
    let mut out: Vec<isize> = Vec::new();
    // SAFETY: the callback only ever writes to `out`, which outlives this call.
    unsafe { EnumWindows(Some(push_hwnd), LPARAM((&raw mut out) as isize)) }
        .map_err(|e| format!("EnumWindows failed: {e}"))?;
    Ok(out)
}

/// The list without icons. Kept separate so it can be exercised in a test that
/// has no `AppHandle` (and therefore no icon cache directory).
pub fn active_windows() -> Result<Vec<WindowInfo>, String> {
    // `IVirtualDesktopManager` (WS-11) and `SHGetPropertyStoreForWindow` (WS-17)
    // are both COM, and this runs on a Tauri command thread and on the store's
    // pump thread — neither of which has an apartment of its own. Without this
    // both calls come back `CO_E_NOTINITIALIZED`, which is indistinguishable
    // from "this window has no AUMID and is on this desktop": the enumeration
    // would still succeed and quietly lose two fields.
    let _com = crate::actions::ComGuard::new();
    // SI-32: the real screen set, read once per pass rather than per window.
    let screens = monitor_rects();
    // WS-11: likewise one activation per pass rather than one per window.
    let desktops = virtual_desktop_manager();
    let mut out: Vec<WindowInfo> = enumerate_hwnds()?
        .into_iter()
        .filter_map(|hwnd| window_for(hwnd, &screens, desktops.as_ref()))
        .collect();
    // WS-2 / SI-5: `EnumWindows` order is z-order, so the index is the rank.
    for (i, entry) in out.iter_mut().enumerate() {
        entry.z_order = i as u32;
    }
    Ok(out)
}

/// One window, read the same way a full pass reads it (WS-21).
///
/// The store's per-event path calls this for the single hwnd an event named,
/// which is the whole reason the store exists: a full `EnumWindows` pass costs
/// ~10 ms on a working desktop, and paying that ten times a second for a window
/// drag is five times WS-22's CPU budget. `z_order` and `last_focused_at` are
/// left at zero — those are the store's, not a reading's.
///
/// `None` when the window does not survive the WS-14–WS-20 filter, which is
/// also the answer for a window that has just been destroyed.
///
/// `desktops` is threaded in rather than activated here: a full pass asks the
/// interface about hundreds of windows and the manager is one
/// `CoCreateInstance` per ask, so one activation per *pass* is the difference.
/// `None` is the machine where the interface is unavailable, which WS-12 reads
/// as "on the current desktop".
pub fn window_for(
    hwnd: isize,
    screens: &[[i32; 4]],
    desktops: Option<&IVirtualDesktopManager>,
) -> Option<WindowInfo> {
    let self_pid = std::process::id();
    let handle = HWND(hwnd as *mut c_void);
    let facts = window_facts(handle, desktops);
    if !keep_window(&facts, self_pid) {
        return None;
    }

    let aumid = window_aumid(handle);
    let uwp = facts.class_name == UWP_FRAME_CLASS;
    // WS-17: a UWP frame's content belongs to the app, not the host, and a
    // *suspended* app has no CoreWindow child to ask.
    let content_pid = if uwp {
        uwp_content_pid(handle)
    } else {
        Some(facts.pid)
    };
    let live_exe = content_pid.and_then(exe_path);
    // SI-34: an unreadable image path is elevated or protected, and the window
    // is kept rather than dropped. A UWP frame whose child is simply gone is not
    // restricted — it is suspended, and WS-17's fallback chain answers for it.
    let restricted = live_exe.is_none() && content_pid.is_some();
    let exe = live_exe
        .clone()
        .or_else(|| {
            uwp.then(|| uwp_fallback_exe(crate::window_store::recall_exe(hwnd), aumid.as_deref()))
                .flatten()
        })
        .unwrap_or_default();
    // The memory the fallback above reads, written only from a live answer so a
    // fallback can never become its own source of truth.
    if uwp {
        if let Some(live) = &live_exe {
            crate::window_store::remember_exe(hwnd, live);
        }
    }
    let (monitor, monitor_id) = monitor_facts(handle);
    let rect = frame_rect(handle);
    // SAFETY: `handle` survived the filter above, so it was live a moment ago;
    // a window closed since reports false rather than faulting. Read once —
    // `off_screen` and `minimized` are two readings of the same fact and must
    // not be able to disagree.
    let minimized = unsafe { IsIconic(handle) }.as_bool();

    Some(WindowInfo {
        row: Row {
            hwnd,
            // The frame's own pid when the content's could not be had: it is
            // the only live handle there is, and `restricted`/`exe` already say
            // the content is somewhere else (WS-17).
            pid: content_pid.unwrap_or(facts.pid),
            exe_name: exe_base_name(&exe),
            identity_key: identity_key(aumid.as_deref(), &exe, &facts.class_name),
            exe,
            aumid,
            title: facts.title,
            class_name: facts.class_name,
            monitor_id,
            rect,
            window_rect: positioned_rect(handle),
            monitor,
            // SI-32: measured against the real screen set. `monitor` cannot
            // answer this — `MONITOR_DEFAULTTONEAREST` always names a live
            // monitor, so a window stranded off the virtual desktop by a wake
            // scramble is reported as being on the nearest screen it is not on.
            off_screen: !minimized && !intersects_any(rect, screens),
            minimized,
            // SAFETY: as above.
            maximized: unsafe { IsZoomed(handle) }.as_bool(),
            cloaked: facts.cloaked,
            on_current_desktop: facts.on_current_desktop,
            desktop_id: if facts.cloaked {
                desktop_id(handle, desktops)
            } else {
                None
            },
            restricted,
            icon: None,
        },
        // Maintained by the store, which stamps them over this snapshot (WS-2);
        // an enumeration on its own knows neither.
        last_focused_at: 0,
        z_order: 0,
    })
}

/// The icon a row draws, filled in once per window rather than per emission:
/// `cache_icon` touches the disk, and the store emits ten times a second while
/// a window is being dragged.
pub fn fill_icon(entry: &mut WindowInfo, app: &AppHandle) {
    if entry.exe.is_empty() || entry.icon.is_some() {
        return;
    }
    entry.row.icon = icon_for(&entry.exe, app);
}

/// The icon itself, so the store can extract one with no lock held: this is the
/// call that reaches the disk, and the store's mutex is on the event path of
/// every window on the desktop.
pub fn icon_for(exe: &str, app: &AppHandle) -> Option<String> {
    // Shared with the app index, so the second window of a program hits the PNG
    // the first one already extracted.
    crate::apps::cache_icon(exe, &crate::datastore::icon_cache_dir(app)?)
}

/// A full sweep with icons — the reconciliation pass (WS-23) and the answer for
/// a `list_windows` that arrives before the store has been populated.
pub fn list_windows_for(app: &AppHandle) -> Result<Vec<WindowInfo>, String> {
    let mut windows = active_windows()?;
    crate::window_store::stamp_from_store(&mut windows);
    for entry in &mut windows {
        fill_icon(entry, app);
    }
    Ok(windows)
}

/// SI-6: answered from the store, so a keystroke never pays for an enumeration.
///
/// The store is populated by the sweep that runs at startup and every 5 s while
/// anything is watching; an empty store means the first sweep has not landed
/// yet, and that one call enumerates rather than answering "no windows".
#[tauri::command(async)]
pub fn list_windows(
    app: AppHandle,
    // PA-33: absent for the store's own sweeps, present for a keystroke.
    generation: Option<u64>,
) -> Result<Vec<WindowInfo>, String> {
    let search = crate::search_gen::Search::begin(generation);
    match crate::window_store::snapshot() {
        // The store already has the answer, so there is nothing to abandon:
        // refusing a free result would cost the keystroke its windows for no
        // saving at all.
        Some(windows) => Ok(windows),
        // The fallback enumerates every top-level window and extracts an icon
        // per process. That is the call PA-33 is about, so the check is here.
        None => {
            search.bail_if_stale()?;
            list_windows_for(&app)
        }
    }
}

/// The pre-WS-1 name, kept as a deprecated alias for one release so a stale
/// frontend build does not hard-fail (WS-1).
#[tauri::command(async)]
#[deprecated(note = "WS-1: remove after 0.3")]
pub fn get_active_apps(app: AppHandle, generation: Option<u64>) -> Result<Vec<WindowInfo>, String> {
    list_windows(app, generation)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The opening of the line the elevated integration row prints when it
    /// finds nothing to assert over, and the string CI's `integration` job
    /// greps its output for to raise the annotation that says the row was
    /// vacuous. Written once, because the two halves are useless apart: a
    /// reworded message and an unchanged grep is a permanently vacuous row
    /// passing quietly, which is the exact thing the annotation exists to stop.
    const ELEVATED_SKIP: &str = "skipped: no elevated window";

    /// So the pair above cannot drift. `include_str!` rather than a read, so a
    /// moved or renamed workflow is a compile error rather than a test that
    /// quietly stops checking anything.
    #[test]
    fn ci_greps_for_the_line_the_elevated_row_prints() {
        const CI: &str = include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../.github/workflows/ci.yml"
        ));
        assert!(
            CI.contains(&format!("grep -q '{ELEVATED_SKIP}'")),
            "the integration job no longer greps for `{ELEVATED_SKIP}`, so a vacuous \
             SI-34 row would pass without its annotation"
        );
    }

    /// Counts the `#[test]` functions inside every `mod integration` block.
    ///
    /// Line-based, and deliberately: a `find` over the whole text would match
    /// the string literals in the test below before it reached a real module
    /// header. A line whose trimmed form ends in `mod integration {` opens a
    /// block — `pub(crate) mod integration {` in `window_store.rs` included —
    /// and the block ends at the first later line that is that header's own
    /// indentation followed by a lone `}`. Brace counting would be the general
    /// answer and is the wrong one here: a `{` inside a format string would
    /// throw it off, and rustfmt guarantees the closing brace's column.
    fn integration_rows(name: &str, source: &str) -> usize {
        let mut close: Option<String> = None;
        let mut blocks = 0usize;
        let mut rows = 0usize;
        for line in source.lines() {
            match &close {
                None => {
                    if line.trim_end().ends_with("mod integration {") {
                        let pad = &line[..line.len() - line.trim_start().len()];
                        close = Some(format!("{pad}}}"));
                        blocks += 1;
                    }
                }
                Some(end) => {
                    if line.trim_end() == end {
                        close = None;
                    } else if line.trim() == "#[test]" {
                        rows += 1;
                    }
                }
            }
        }
        assert!(blocks > 0, "{name} no longer has a `mod integration` block");
        assert!(
            close.is_none(),
            "{name}'s `mod integration` block has no closing brace at its own \
             indentation, so this count would run to the end of the file"
        );
        rows
    }

    /// The `integration` job's floor and the rows that exist, held equal.
    ///
    /// The floor is what stops a mistyped `integration::` filter from leaving
    /// the job green having driven no window at all, and it is a hand-written
    /// number in a workflow file, so it drifts the moment somebody adds a row
    /// and forgets the line. It had drifted: fifteen rows existed against a
    /// floor of 14. Counting the rows here makes adding one a failing test
    /// until the workflow is raised to match.
    ///
    /// `include_str!` for the same reason as the test above — a moved or
    /// renamed file is a compile error rather than a check that quietly stops
    /// checking. Including this very file is intentional: `include_str!` reads
    /// bytes, so there is no recursion, and leaving `windows_list.rs` out would
    /// leave ten of the fifteen rows uncounted.
    #[test]
    fn the_integration_floor_in_ci_matches_the_rows_that_exist() {
        const CI: &str = include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../.github/workflows/ci.yml"
        ));
        const SOURCES: [(&str, &str); 3] = [
            ("window_store.rs", include_str!("window_store.rs")),
            ("window_focus.rs", include_str!("window_focus.rs")),
            ("windows_list.rs", include_str!("windows_list.rs")),
        ];

        let rows: usize = SOURCES
            .iter()
            .map(|(name, source)| integration_rows(name, source))
            .sum();

        let expected = CI
            .lines()
            .find_map(|line| line.trim().strip_prefix("expected=").map(str::to_owned))
            .expect("the integration job no longer sets `expected=`");
        assert_eq!(
            expected,
            rows.to_string(),
            "ci.yml's integration floor is {expected} and {rows} rows exist; raise or \
             lower the floor in the workflow in the same change that moves the rows"
        );
    }

    pub fn facts(title: &str) -> WindowFacts {
        WindowFacts {
            visible: true,
            tool_window: false,
            ex_appwindow: false,
            root_owner_is_self: true,
            cloaked: false,
            on_current_desktop: None,
            class_name: "Notepad".to_string(),
            title: title.to_string(),
            pid: 1234,
            width: 800,
            height: 600,
        }
    }

    /// The wire shape the frontend's `WindowInfo` is typed against.
    ///
    /// `#[serde(flatten)]` is the only thing keeping `Row`'s fields at the top
    /// level of the object, and nothing else would notice it being dropped:
    /// Rust still compiles, the store still works, and the frontend simply
    /// stops finding `title` — one nesting level down, under `row`. So the
    /// assertion is on the JSON, field by field, rather than on a round trip.
    #[test]
    fn the_row_serializes_flat_rather_than_nested() {
        let window = WindowInfo {
            row: Row {
                hwnd: 66,
                pid: 1234,
                exe: "C:/Windows/notepad.exe".into(),
                exe_name: "notepad".into(),
                aumid: None,
                title: "Untitled - Notepad".into(),
                class_name: "Notepad".into(),
                monitor_id: "\\\\.\\DISPLAY1".into(),
                rect: [0, 0, 800, 600],
                window_rect: [-7, 0, 814, 607],
                monitor: [0, 0, 1920, 1080],
                off_screen: false,
                minimized: false,
                maximized: false,
                cloaked: false,
                on_current_desktop: Some(true),
                desktop_id: None,
                restricted: false,
                identity_key: "notepad|Notepad".into(),
                icon: None,
            },
            last_focused_at: 4_200,
            z_order: 2,
        };

        let json = serde_json::to_value(&window).expect("a WindowInfo serializes");
        let object = json
            .as_object()
            .expect("one object, not a tuple or an array");
        assert!(
            !object.contains_key("row"),
            "the reading must not be nested under `row`: {json}"
        );
        assert_eq!(object["hwnd"], 66);
        assert_eq!(object["title"], "Untitled - Notepad");
        assert_eq!(object["exe_name"], "notepad");
        assert_eq!(object["rect"], serde_json::json!([0, 0, 800, 600]));
        assert_eq!(object["on_current_desktop"], true);
        assert_eq!(object["identity_key"], "notepad|Notepad");
        // The store's own two fields sit beside them, as they always did.
        assert_eq!(object["last_focused_at"], 4_200);
        assert_eq!(object["z_order"], 2);
        // Every field of both halves, and nothing else.
        assert_eq!(object.len(), 22, "unexpected wire shape: {json}");
    }

    #[test]
    fn keeps_an_ordinary_visible_titled_window() {
        assert!(keep_window(&facts("Notepad"), 999));
    }

    #[test]
    fn drops_hidden_and_tool_windows() {
        let hidden = WindowFacts {
            visible: false,
            ..facts("Notepad")
        };
        let tool = WindowFacts {
            tool_window: true,
            ..facts("Notepad")
        };

        assert!(!keep_window(&hidden, 999), "invisible windows are not apps");
        assert!(!keep_window(&tool, 999), "tool windows are not apps");
    }

    #[test]
    fn drops_untitled_windows_including_whitespace_only_titles() {
        assert!(!keep_window(&facts(""), 999));
        assert!(!keep_window(&facts("   "), 999));
    }

    #[test]
    fn drops_our_own_overlay_and_pidless_windows() {
        assert!(
            !keep_window(&facts("Flux"), 1234),
            "the overlay must not list itself"
        );
        let orphan = WindowFacts {
            pid: 0,
            ..facts("Odd")
        };
        assert!(!keep_window(&orphan, 999));
    }

    /// WS-14: the Alt-Tab rule. An owned palette is dropped unless it asked to
    /// be in Alt-Tab itself.
    #[test]
    fn drops_owned_satellite_windows_unless_they_ask_for_alt_tab() {
        let palette = WindowFacts {
            root_owner_is_self: false,
            ..facts("Tools")
        };
        assert!(!keep_window(&palette, 999));

        let promoted = WindowFacts {
            ex_appwindow: true,
            ..palette
        };
        assert!(
            keep_window(&promoted, 999),
            "WS_EX_APPWINDOW is the documented opt back in"
        );
    }

    /// WS-15: a framework's 1x1 message sink is visible, titled and not a window.
    #[test]
    fn drops_zero_and_near_zero_size_windows() {
        let sink = WindowFacts {
            width: 1,
            height: 1,
            ..facts("Sink")
        };
        assert!(!keep_window(&sink, 999));

        let thin = WindowFacts {
            width: 400,
            height: 4,
            ..facts("Strip")
        };
        assert!(!keep_window(&thin, 999));

        let minimized = WindowFacts {
            width: 0,
            height: 0,
            ..facts("Parked")
        };
        assert!(
            keep_window(&minimized, 999),
            "a minimized window has no frame to measure and must survive"
        );
    }

    /// WS-16: the shell's own windows are visible and titled forever.
    #[test]
    fn drops_the_denylisted_shell_classes() {
        for class in CLASS_DENYLIST {
            let shell = WindowFacts {
                class_name: (*class).to_string(),
                ..facts("Program Manager")
            };
            assert!(
                !keep_window(&shell, 999),
                "{class} is not a switchable window"
            );
        }
    }

    /// WS-12: cloaked is no longer a blanket drop. The split is by desktop.
    #[test]
    fn cloaked_on_this_desktop_is_a_ghost_and_on_another_is_a_window() {
        let ghost = WindowFacts {
            cloaked: true,
            on_current_desktop: Some(true),
            ..facts("Mail")
        };
        assert!(
            !keep_window(&ghost, 999),
            "a suspended UWP app is not switchable"
        );

        let elsewhere = WindowFacts {
            cloaked: true,
            on_current_desktop: Some(false),
            ..facts("Notepad")
        };
        assert!(
            keep_window(&elsewhere, 999),
            "a window on desktop 2 is switchable and badged"
        );

        let unknown = WindowFacts {
            cloaked: true,
            on_current_desktop: None,
            ..facts("Mail")
        };
        assert!(
            !keep_window(&unknown, 999),
            "no answer from the interface means the pre-WS-12 behaviour"
        );
    }

    /// SI-34: an elevated window's exe is unreadable, and it is still listed.
    /// The filter never sees the exe at all, which is the point — the drop used
    /// to happen after it, in `active_windows`.
    #[test]
    fn the_filter_does_not_depend_on_a_readable_exe() {
        assert!(keep_window(&facts("Task Manager"), 999));
    }

    #[test]
    fn identity_prefers_the_aumid_and_falls_back_to_the_lowercased_exe() {
        assert_eq!(
            identity_key(
                Some("Microsoft.WindowsTerminal_8wekyb"),
                "C:\\X.exe",
                "CASCADIA"
            ),
            "Microsoft.WindowsTerminal_8wekyb|CASCADIA"
        );
        assert_eq!(
            identity_key(None, "C:\\Program Files\\Code.exe", "Chrome_WidgetWin_1"),
            "c:\\program files\\code.exe|Chrome_WidgetWin_1"
        );
        // WS-41: stable across a title change, distinct across a class change.
        assert_ne!(
            identity_key(None, "C:\\X.exe", "Cascadia"),
            identity_key(None, "C:\\X.exe", "CascadiaFind")
        );
    }

    /// WS-17: a suspended UWP app has no CoreWindow child, and the answer must
    /// not be ApplicationFrameHost.exe. The store's memory first, then a name
    /// derived from the AUMID, then nothing at all.
    #[test]
    fn a_suspended_uwp_frame_falls_back_to_the_store_then_the_aumid() {
        let aumid = Some("Microsoft.WindowsCalculator_8wekyb3d8bbwe!App");

        assert_eq!(
            uwp_fallback_exe(Some("C:\\Windows\\Calculator.exe".into()), aumid).as_deref(),
            Some("C:\\Windows\\Calculator.exe"),
            "what the store last saw wins: it is a real path"
        );
        assert_eq!(
            uwp_fallback_exe(None, aumid).as_deref(),
            Some("WindowsCalculator"),
            "the AUMID's readable half, publisher hash and app id dropped"
        );
        assert_eq!(
            uwp_fallback_exe(Some(String::new()), aumid).as_deref(),
            Some("WindowsCalculator"),
            "an empty memory is no memory"
        );
        assert_eq!(uwp_fallback_exe(None, None), None);
        assert_eq!(uwp_fallback_exe(None, Some("")), None);
        // An AUMID with no publisher hash and no dots is its own name.
        assert_eq!(
            uwp_fallback_exe(None, Some("Terminal!App")).as_deref(),
            Some("Terminal")
        );
    }

    /// SI-32: measured against the screen set, which is the only thing that can
    /// say "on none of them". Fixture monitors, so the answer does not depend
    /// on what the test machine has plugged in.
    #[test]
    fn off_screen_is_an_intersection_with_the_real_monitor_set() {
        let screens = [[0, 0, 1920, 1080], [1920, -200, 2560, 1440]];

        assert!(
            intersects_any([100, 100, 800, 600], &screens),
            "on the primary"
        );
        assert!(
            intersects_any([2000, 0, 800, 600], &screens),
            "on the second"
        );
        assert!(
            intersects_any([1800, 100, 400, 600], &screens),
            "straddling the two is still on screen"
        );
        assert!(
            !intersects_any([-4000, -4000, 800, 600], &screens),
            "the wake scramble: stranded off the virtual desktop"
        );
        assert!(
            !intersects_any([1920, 2000, 400, 300], &screens),
            "below every screen"
        );
        // Edges touch but do not overlap: a window exactly at the right edge of
        // the primary is on the *second* monitor, not on both.
        assert!(!intersects_any([1920, 0, 0, 1080], &[[0, 0, 1920, 1080]]));
        assert!(
            !intersects_any([0, 0, 0, 0], &screens),
            "a zero rect is nowhere"
        );
        assert!(
            !intersects_any([0, 0, 800, 600], &[]),
            "no monitors, nowhere"
        );
    }

    #[test]
    fn exe_base_name_drops_the_directory_and_the_extension() {
        assert_eq!(exe_base_name("C:\\Program Files\\Code.exe"), "Code");
        assert_eq!(exe_base_name("chrome.exe"), "chrome");
        assert_eq!(exe_base_name(""), "");
    }

    /// WS-58's enumeration rows and SI-94's, driven by WS-57's harness.
    ///
    /// Gated on `FLUX_INTEGRATION=1`; see `window_store::tests::integration`
    /// for why the gate is an environment variable rather than `#[ignore]`.
    mod integration {
        use crate::window_focus::{Live, Win32};
        use crate::window_store::tests::{
            find, integration_gate, listed, poll, unique, Harness, APPEAR_MS,
        };
        use crate::windows_list::WindowInfo;

        /// Every listed window is well formed, and SI-94's ordering clause
        /// holds across the whole real desktop: `z_order` is the enumeration's
        /// own rank, so it is strictly increasing across the vector and never
        /// merely non-decreasing. Two windows sharing a rank would make the
        /// front-most one ambiguous, which is the tie the ranking exists to
        /// break. No other row asserts the ordering.
        ///
        /// This was `lists_the_real_desktop`, an `#[ignore]` row that asserted
        /// "some window should be open while testing" and could only be run by
        /// hand. It opens a harness window of its own now, so the list is never
        /// empty on a machine with a bare desktop, and that is what lets it run
        /// beside the rest of WS-58 rather than waiting for someone to
        /// remember it.
        #[test]
        fn every_listed_window_is_well_formed_and_z_order_is_strict() {
            if !integration_gate() {
                return;
            }
            let mut harness = Harness::start();
            let mine = harness.create(&unique("zorder"), "");

            let windows = listed();
            assert!(
                windows.iter().any(|w| w.hwnd == mine),
                "the harness window this row opened is listed"
            );

            for w in &windows {
                assert!(!w.title.trim().is_empty(), "every entry needs a title");
                assert!(w.hwnd != 0, "every entry needs a real hwnd");
                assert!(!w.class_name.is_empty(), "every entry needs a class name");
                assert!(!w.identity_key.is_empty(), "every entry needs an identity");
                assert!(
                    w.restricted || !w.exe.is_empty(),
                    "only a restricted window may have no exe"
                );
            }

            for pair in windows.windows(2) {
                assert!(
                    pair[0].z_order < pair[1].z_order,
                    "SI-94: z_order must increase across the list; {} ({}) then {} ({})",
                    pair[0].z_order,
                    pair[0].title,
                    pair[1].z_order,
                    pair[1].title
                );
            }
        }

        /// How long a window that has stopped pumping is given to *read* as
        /// hung.
        ///
        /// Not `APPEAR_MS`: Windows does not call a thread hung the moment it
        /// stops pumping, it calls it hung once it has gone about five seconds
        /// without doing so, and `IsHungAppWindow` answers on that rule. This
        /// is that five seconds with room for a loaded runner on top, and it is
        /// still far inside the harness's own `COMMAND_MS`.
        const HUNG_MS: u64 = 20_000;

        /// "Exactly the harness windows that should be kept are kept": an
        /// ordinary top-level window is listed, a `WS_EX_TOOLWINDOW` one is
        /// not, and a minimized one is — WS-15's size rule must not drop a
        /// window Windows has parked off-screen at -32000.
        #[test]
        fn enumerate_keeps_exactly_the_harness_windows_that_should_be_kept() {
            if !integration_gate() {
                return;
            }
            let mut harness = Harness::start();
            let ordinary = harness.create(&unique("ordinary"), "");
            let minimized = harness.create(&unique("minimized"), "--minimized");
            let tool = harness.spawn(&unique("tool"), "--tool");

            let windows = listed();
            let held = |hwnd: isize| windows.iter().any(|w| w.hwnd == hwnd);
            assert!(held(ordinary), "an ordinary top-level window is listed");
            assert!(held(minimized), "WS-15 does not drop a minimized window");
            assert!(!held(tool), "WS-14 drops a tool window");

            let row = windows
                .iter()
                .find(|w| w.hwnd == ordinary)
                .expect("asserted above");
            assert!(!row.title.trim().is_empty(), "a listed window has a title");
            assert!(!row.identity_key.is_empty(), "and a durable identity");
            assert_eq!(
                row.class_name, "FluxTestWin",
                "the harness class survives the read"
            );
        }

        /// SI-94: "two windows of one process produce two entries with distinct
        /// HWNDs and the same `app_key`" — `identity_key` in this build's
        /// vocabulary (WS-41).
        #[test]
        fn two_windows_of_one_process_are_two_entries_with_one_identity() {
            if !integration_gate() {
                return;
            }
            let mut harness = Harness::start();
            let one = harness.create(&unique("pair-a"), "--class FluxPair");
            let two = harness.create(&unique("pair-b"), "--class FluxPair");
            assert_ne!(one, two);

            let a = find(one).expect("the first is listed");
            let b = find(two).expect("the second is listed");
            assert_eq!(a.pid, b.pid, "one process");
            assert_eq!(a.identity_key, b.identity_key, "one identity");
            assert_ne!(a.title, b.title, "two rows the user can tell apart");
        }

        // —- The harness's own flags and commands ————————————————
        //
        // WS-58's min-size and monitor-move rows wait on `placement.rs`, which
        // is Horizon 2, so the harness features they were built on had nothing
        // driving them. A flag no row uses is a flag nobody has run, and two of
        // these did not work: `--min-size` recorded the minimum after Windows
        // had already asked for it, and `retitle` re-keyed its map whether or
        // not the window took the new title. The rows below are about the
        // harness rather than about `placement.rs`, which is what lets them
        // exist while the product rows are still deferred.

        /// `--min-size`. The window is asked for at 200x150 and comes back far
        /// larger, which nothing but the minimum can account for. Sizes rather
        /// than exact pixels: the assertion has to survive whatever DPI the
        /// runner's desktop is on.
        #[test]
        fn a_min_size_window_is_bigger_than_the_size_it_was_asked_for() {
            if !integration_gate() {
                return;
            }
            let mut harness = Harness::start();
            let hwnd = harness.create(&unique("minsize"), "--size 200x150 --min-size 520x420");

            let rect = find(hwnd).expect("listed").window_rect;
            assert!(
                rect[2] > 300 && rect[3] > 250,
                "the minimum was applied: {rect:?} is not much bigger than the 200x150 asked for"
            );
        }

        /// `--maximized`, the other half of WS-15's pair: a minimized window is
        /// kept and so is a window filling its monitor, and the second had no
        /// row at all.
        #[test]
        fn a_maximized_window_is_listed_filling_more_than_it_asked_for() {
            if !integration_gate() {
                return;
            }
            let mut harness = Harness::start();
            let hwnd = harness.create(&unique("maximized"), "--size 320x240 --maximized");

            let row = find(hwnd).expect("listed");
            assert!(!row.minimized, "maximized is not minimized");
            assert!(
                row.window_rect[2] > 320,
                "it fills its monitor rather than the size it was created at: {:?}",
                row.window_rect
            );
        }

        /// `--owned-by`. WS-14 drops an owned window unless it asks for
        /// Alt-Tab, and the flag adds `WS_EX_APPWINDOW` for exactly the kept
        /// half of that rule. Both windows belong to one process, so the owner
        /// is also what makes the pair distinguishable from two unrelated ones.
        #[test]
        fn an_owned_window_that_asks_for_the_taskbar_is_kept() {
            if !integration_gate() {
                return;
            }
            let mut harness = Harness::start();
            let owner = harness.create(&unique("owner"), "");
            let owned = harness.create(&unique("owned"), &format!("--owned-by {owner}"));

            assert_ne!(owner, owned, "two windows, not one");
            assert!(find(owner).is_some(), "the owner is listed");
            assert!(
                find(owned).is_some(),
                "WS-14 keeps an owned window that asked for the taskbar"
            );
        }

        /// `retitle`, read back through the enumeration rather than through the
        /// harness's own bookkeeping — which is the half that was wrong.
        #[test]
        fn a_retitled_window_is_read_back_under_its_new_title() {
            if !integration_gate() {
                return;
            }
            let mut harness = Harness::start();
            let before = unique("retitle-before");
            let after = unique("retitle-after");
            let hwnd = harness.create(&before, "");
            assert_eq!(find(hwnd).expect("listed").title, before);

            harness.command(&format!("retitle {before} {after}"));
            assert!(
                poll(APPEAR_MS, || find(hwnd).filter(|w| w.title == after)).is_some(),
                "the new title reaches the list: {:?}",
                find(hwnd).map(|w| w.title.clone())
            );
        }

        /// `move`. WS-58's own move row is about moving a window between
        /// monitors, which needs two of them and `placement.rs`; this is the
        /// harness command that row will be built on, and it asserts the
        /// direction rather than the coordinates so it does not depend on the
        /// runner's DPI.
        #[test]
        fn a_moved_window_is_read_back_where_it_was_put() {
            if !integration_gate() {
                return;
            }
            let mut harness = Harness::start();
            let title = unique("move");
            let hwnd = harness.create(&title, "--size 400x300 --at 120,140");
            let before = find(hwnd).expect("listed").window_rect;

            harness.command(&format!("move {title} 420,380"));
            let after = poll(APPEAR_MS, || {
                find(hwnd).filter(|w| w.window_rect[0] != before[0])
            })
            .map(|w| w.window_rect);
            assert!(
                after.is_some_and(|r| r[0] > before[0] && r[1] > before[1]),
                "the window moved down and to the right: {before:?} then {after:?}"
            );
        }

        /// `--hang-after`. A window that has stopped pumping is marked as such
        /// and is still enumerated.
        ///
        /// WS-58's own "hung window" row is a placement row and waits on
        /// `placement.rs` with the rest of Horizon 2. What does not wait is the
        /// enumeration's half: WS-20 orders `window_facts` so that nothing
        /// which blocks on a hung process runs before the cheap local flags,
        /// and SI-34's rule is that an unreadable window is kept and marked
        /// rather than dropped. Both claims are about a window that has stopped
        /// answering, and until `--hang-after` was built back there was no way
        /// to produce one to order.
        ///
        /// The mark is `IsHungAppWindow` — the same call that produces
        /// `RefusedReason::NotResponding` in the focus chain — reached through
        /// `window_focus::Live` rather than through a field on `WindowInfo`,
        /// because the enumeration has no `hung` column: neither SI-34 nor
        /// WS-16 names one, and a column no requirement asks for is not one
        /// this row may invent.
        #[test]
        fn a_hung_window_is_marked_hung_and_is_still_listed() {
            if !integration_gate() {
                return;
            }
            let mut harness = Harness::start();
            let title = unique("hung");
            let hwnd = harness.create(&title, "--hang-after 200");

            let win = Live::new();
            assert!(
                poll(HUNG_MS, || win.is_hung(hwnd).then_some(())).is_some(),
                "the window stopped pumping, so IsHungAppWindow says so within {HUNG_MS} ms"
            );

            let row = find(hwnd).expect("a hung window is enumerated, not dropped");
            assert_eq!(row.title, title, "and its title is still readable");
            assert!(!row.identity_key.is_empty(), "and it still has an identity");

            // The hang is one window's, not the harness's: `--hang-after` gives
            // that window a pump of its own, so the command channel is still
            // answering — which is also what lets this row tear down cleanly.
            let neighbour = unique("hung-neighbour");
            assert_ne!(
                harness.create(&neighbour, ""),
                0,
                "the harness's other windows keep pumping"
            );
        }

        /// SI-34's elevated window, as far as a harness can reach it.
        ///
        /// An unelevated harness cannot be refused
        /// `PROCESS_QUERY_LIMITED_INFORMATION` by itself, so `restricted`
        /// cannot be produced to order — the harness has no flag for it, and the row says so rather than
        /// pretending. What is asserted instead is the invariant SI-34 changed,
        /// over whatever elevated windows the machine happens to have: such a
        /// window is *kept*, with an empty `exe` and `restricted` set, rather
        /// than dropped for having no readable image path. The case where one
        /// is deliberately on screen is WS-60's manual matrix.
        #[test]
        fn an_elevated_window_is_kept_and_marked_rather_than_dropped() {
            if !integration_gate() {
                return;
            }
            let restricted: Vec<WindowInfo> =
                listed().into_iter().filter(|w| w.restricted).collect();
            if restricted.is_empty() {
                println!(
                    "{} on this desktop. SI-34's live case is WS-60's manual matrix row \
                     `Elevated Task Manager, unelevated Flux`.",
                    super::ELEVATED_SKIP
                );
                return;
            }
            for window in restricted {
                assert!(
                    window.exe.is_empty(),
                    "SI-34: a restricted window's image path is not readable, so it is empty"
                );
                assert!(
                    !window.title.trim().is_empty(),
                    "it survived the filter because its title is readable"
                );
                assert!(
                    !window.identity_key.is_empty(),
                    "and it still has an identity, keyed on the class"
                );
            }
        }
    }
}
