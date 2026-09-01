use serde::Serialize;
use std::ffi::c_void;
use tauri::{AppHandle, Manager};
use windows::core::{BOOL, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, RECT};
use windows::Win32::Graphics::Dwm::{
    DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS,
};
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetWindowLongPtrW, GetWindowRect, GetWindowTextLengthW, GetWindowTextW,
    GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible, SetForegroundWindow, ShowWindow,
    GWL_EXSTYLE, SW_RESTORE, WS_EX_TOOLWINDOW,
};

// ponytail: icon cards not DWM thumbnails, upgrade path DwmRegisterThumbnail

/// One top-level window. `hwnd` is the identity the frontend hands back to
/// `focus_window`; two windows of the same program are two entries.
#[derive(Serialize, Clone, Debug)]
pub struct ActiveApp {
    pub hwnd: isize,
    pub title: String,
    pub exe: String,
    pub icon: Option<String>,
    /// Minimized windows are listed but never captured — `PrintWindow` has
    /// nothing on screen to copy — so the grid labels them instead.
    pub minimized: bool,
    /// The visible frame as x, y, width, height in virtual-desktop physical
    /// pixels. Meaningless for a minimized window (Windows parks those at
    /// -32000), which the frontend never places spatially anyway.
    pub rect: [i32; 4],
    /// The monitor holding the window, same space and shape as `rect` — its
    /// origin matches what Tauri's `currentMonitor()` reports as `position`.
    pub monitor: [i32; 4],
}

/// Everything the keep/drop decision needs, read off a window in one pass.
/// Split out as plain data so the predicate below is testable without windows.
#[derive(Debug, Clone)]
struct WindowFacts {
    visible: bool,
    tool_window: bool,
    cloaked: bool,
    title: String,
    pid: u32,
}

/// The Alt-Tab-ish filter: a real, on-screen, titled window belonging to some
/// other process. Cloaked windows are the UWP ghosts — suspended store apps keep
/// visible, titled top-level windows around forever and DWM is the only thing
/// that knows they are not on screen.
fn keep_window(facts: &WindowFacts, self_pid: u32) -> bool {
    facts.visible
        && !facts.tool_window
        && !facts.cloaked
        && !facts.title.trim().is_empty()
        && facts.pid != 0
        && facts.pid != self_pid
}

/// Reads the two cheap local flags first and gives up on anything they already
/// rule out. EnumWindows yields several hundred handles every time the overlay
/// opens and most of them are invisible, so the DWM round-trip and the title
/// copy — the only calls here that leave the process — are paid for by the
/// handful of windows that can still survive the filter.
///
/// The cloak query stays ahead of the title fetch: `GetWindowTextW` sends
/// WM_GETTEXT to another process and blocks if that process is hung, so a
/// suspended UWP ghost is better dropped before we ever ask it for its name.
fn window_facts(hwnd: HWND) -> WindowFacts {
    // SAFETY: `hwnd` came straight from EnumWindows. Every call here tolerates a
    // window that died in between, reporting zero/false rather than faulting.
    unsafe {
        let visible = IsWindowVisible(hwnd).as_bool();
        let tool_window = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0 != 0;
        if !visible || tool_window {
            return WindowFacts {
                visible,
                tool_window,
                cloaked: false,
                title: String::new(),
                pid: 0,
            };
        }

        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        WindowFacts {
            visible,
            tool_window,
            cloaked: is_cloaked(hwnd),
            title: window_title(hwnd),
            pid,
        }
    }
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

unsafe fn window_title(hwnd: HWND) -> String {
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

/// Full image path for `pid`, or `None` when the process refuses to be opened —
/// elevated and protected processes do, and they are simply left out of the list.
fn exe_path(pid: u32) -> Option<String> {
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

/// The full rect of the monitor nearest the window — nearest rather than
/// intersecting, so a window straddling two screens still belongs somewhere.
fn monitor_rect(hwnd: HWND) -> [i32; 4] {
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: MONITOR_DEFAULTTONEAREST guarantees a live monitor handle even
    // for a stale hwnd, and the info query only writes to our struct.
    unsafe {
        let mon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        if !GetMonitorInfoW(mon, &mut info).as_bool() {
            return [0, 0, 0, 0];
        }
    }
    let r = info.rcMonitor;
    [r.left, r.top, r.right - r.left, r.bottom - r.top]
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
fn active_windows() -> Result<Vec<ActiveApp>, String> {
    let self_pid = std::process::id();
    let mut out = Vec::new();
    for hwnd in enumerate_hwnds()? {
        let handle = HWND(hwnd as *mut c_void);
        let facts = window_facts(handle);
        if !keep_window(&facts, self_pid) {
            continue;
        }
        let Some(exe) = exe_path(facts.pid) else {
            continue;
        };
        out.push(ActiveApp {
            hwnd,
            title: facts.title,
            exe,
            icon: None,
            // SAFETY: `handle` survived the filter above, so it was live a moment
            // ago; a window closed since reports false rather than faulting.
            minimized: unsafe { IsIconic(handle) }.as_bool(),
            rect: frame_rect(handle),
            monitor: monitor_rect(handle),
        });
    }
    Ok(out)
}

#[tauri::command(async)]
pub fn get_active_apps(app: AppHandle) -> Result<Vec<ActiveApp>, String> {
    let cache = app.path().app_data_dir().map(|dir| dir.join("icons")).ok();
    let mut apps = active_windows()?;
    if let Some(cache) = cache {
        for entry in &mut apps {
            // Shared with the app index, so the second window of a program hits
            // the PNG the first one already extracted.
            entry.icon = crate::apps::cache_icon(&entry.exe, &cache);
        }
    }
    Ok(apps)
}

/// Brings `hwnd` forward, un-minimizing it first.
///
/// `SetForegroundWindow` can be refused outright by the foreground lock and
/// there is no error to report when it is — the window flashes in the taskbar
/// instead. In practice the overlay hides right after this call, which releases
/// the foreground and lets the switch through.
#[tauri::command(async)]
pub fn focus_window(hwnd: isize) -> Result<(), String> {
    let handle = HWND(hwnd as *mut c_void);
    // SAFETY: every call is checked against a live window first; a stale handle
    // fails the `IsWindow` guard rather than reaching user32.
    unsafe {
        if !IsWindow(Some(handle)).as_bool() {
            return Err(format!("window {hwnd} no longer exists"));
        }
        if IsIconic(handle).as_bool() {
            let _ = ShowWindow(handle, SW_RESTORE);
        }
        let _ = SetForegroundWindow(handle);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts(title: &str) -> WindowFacts {
        WindowFacts {
            visible: true,
            tool_window: false,
            cloaked: false,
            title: title.to_string(),
            pid: 1234,
        }
    }

    #[test]
    fn keeps_an_ordinary_visible_titled_window() {
        assert!(keep_window(&facts("Notepad"), 999));
    }

    #[test]
    fn drops_hidden_tool_and_cloaked_windows() {
        let hidden = WindowFacts {
            visible: false,
            ..facts("Notepad")
        };
        let tool = WindowFacts {
            tool_window: true,
            ..facts("Notepad")
        };
        let ghost = WindowFacts {
            cloaked: true,
            ..facts("Mail")
        };

        assert!(!keep_window(&hidden, 999), "invisible windows are not apps");
        assert!(!keep_window(&tool, 999), "tool windows are not apps");
        assert!(!keep_window(&ghost, 999), "cloaked UWP ghosts are not apps");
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

    /// Reads the real desktop, so it is opt-in: `cargo test -- --ignored`.
    #[test]
    #[ignore]
    fn lists_the_real_desktop() {
        let apps = active_windows().unwrap();

        println!("found {} active windows", apps.len());
        for app in &apps {
            println!("  {:#x}  {}  [{}]", app.hwnd, app.title, app.exe);
        }

        assert!(!apps.is_empty(), "some window should be open while testing");
        for app in &apps {
            assert!(!app.title.trim().is_empty(), "every entry needs a title");
            assert!(!app.exe.is_empty(), "every entry needs an exe path");
            assert!(app.hwnd != 0, "every entry needs a real hwnd");
        }
    }
}
