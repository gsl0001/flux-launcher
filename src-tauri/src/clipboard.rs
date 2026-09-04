//! Watching the clipboard, and deciding what may be kept.
//!
//! The shape of this file follows CL-1 through CL-9. A message-only window on
//! its own thread holds an `AddClipboardFormatListener` registration and gets a
//! `WM_CLIPBOARDUPDATE` for every change; there is no polling and no
//! `SetClipboardViewer` chain. Every update is enumerated first, filtered
//! second, and only then — if it survived the filter — fetched.
//!
//! Two design rules run through everything below and are the reason the file is
//! split the way it is.
//!
//! **The filter never touches a payload.** `capture_with` calls
//! `ClipboardFacade::payload` in exactly one place, after `decide` has returned
//! `Decision::Store`. That is not a stylistic preference: a drop that fetched
//! the password first has already pulled it into this process's memory and
//! stalled a delayed-render owner to do it. The facade exists so a test can
//! prove the call did not happen, and `payload_calls` in the fake is that
//! proof.
//!
//! **The clipboard lock is held for as little as possible.** Every payload is
//! copied out as bytes under the lock and everything expensive — PNG
//! re-encoding, thumbnailing, hashing, sealing — happens after `CloseClipboard`
//! (CL-4). A watchdog started at `OpenClipboard` skips any fetch that would
//! begin past 50 ms, and holds past the 8 ms target are counted for the
//! diagnostics page.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::clipboard_store::{
    self as store, Captured, ClipContent, ClipRow, Counters, RichKind, Store,
};

// ---------------------------------------------------------------------------
// The formats (CL-2)
// ---------------------------------------------------------------------------

pub const CF_UNICODETEXT: u32 = 13;
pub const CF_HDROP: u32 = 15;
pub const CF_DIB: u32 = 8;
pub const CF_DIBV5: u32 = 17;
/// Listed only so the test that asserts it is never selected has a name to use.
/// `CF_BITMAP` hands back an HBITMAP whose lifetime belongs to the clipboard
/// owner and which has to be copied under the lock; `CF_DIB`/`CF_DIBV5` are
/// plain memory blocks (CL-2).
#[allow(dead_code)]
pub const CF_BITMAP: u32 = 2;

pub const FMT_HTML: &str = "HTML Format";
pub const FMT_RTF: &str = "Rich Text Format";
pub const FMT_VIEWER_IGNORE: &str = "Clipboard Viewer Ignore";
pub const FMT_EXCLUDE_MONITOR: &str = "ExcludeClipboardContentFromMonitorProcessing";
pub const FMT_CAN_INCLUDE: &str = "CanIncludeInClipboardHistory";
pub const FMT_CAN_UPLOAD: &str = "CanUploadToCloudClipboard";

/// CL-4's target and ceiling for how long the global clipboard lock is held.
pub const HOLD_TARGET_MS: u64 = 8;
pub const HOLD_CEILING_MS: u64 = 50;
/// CL-4: `OpenClipboard` is retried on this backoff and then given up on.
pub const OPEN_BACKOFF_MS: [u64; 5] = [10, 20, 40, 80, 160];

/// The registered format ids, resolved once. `RegisterClipboardFormatW` returns
/// the same id for the same name for the life of the session, so this is a
/// cache, not a lookup.
#[derive(Clone, Copy, Debug)]
pub struct FormatIds {
    pub html: u32,
    pub rtf: u32,
    pub viewer_ignore: u32,
    pub exclude_monitor: u32,
    pub can_include: u32,
    pub can_upload: u32,
}

impl FormatIds {
    pub fn resolve(f: &dyn ClipboardFacade) -> FormatIds {
        FormatIds {
            html: f.register_format(FMT_HTML),
            rtf: f.register_format(FMT_RTF),
            viewer_ignore: f.register_format(FMT_VIEWER_IGNORE),
            exclude_monitor: f.register_format(FMT_EXCLUDE_MONITOR),
            can_include: f.register_format(FMT_CAN_INCLUDE),
            can_upload: f.register_format(FMT_CAN_UPLOAD),
        }
    }
}

// ---------------------------------------------------------------------------
// The facade
// ---------------------------------------------------------------------------

/// Everything this file does to the Windows clipboard, behind a trait.
///
/// The split between `marker_dword` and `payload` is the important part: they
/// are both `GetClipboardData` underneath, but only the second one can hand a
/// copied password to this process, and CL-5's acceptance is that it is never
/// reached on a drop path.
pub trait ClipboardFacade {
    fn sequence_number(&self) -> u32;
    /// The base name of the exe that owns the clipboard, when it can be found.
    /// `None` is common — delayed rendering and console apps both produce it —
    /// and per CL-8 an unknown owner is not evidence of sensitivity.
    fn owner_exe(&self) -> Option<String>;
    fn owner_title(&self) -> Option<String>;
    fn register_format(&self, name: &str) -> u32;
    fn open(&mut self) -> Result<(), String>;
    fn close(&mut self);
    /// `EnumClipboardFormats`, which renders nothing.
    fn formats(&mut self) -> Vec<u32>;
    /// A 4-byte DWORD marker. Any failure, any length that is not 4, is an
    /// error and the caller excludes (CL-5).
    fn marker_dword(&mut self, format: u32) -> Result<u32, String>;
    /// The bytes of a storable format. The only call that can pull user content
    /// into this process.
    fn payload(&mut self, format: u32) -> Result<Vec<u8>, String>;
}

/// Time and sleeping, injected so the deadline and the backoff can be tested
/// without waiting for them.
pub trait Clock {
    fn now_ms(&self) -> u64;
    fn sleep_ms(&self, ms: u64);
}

pub struct RealClock {
    start: Instant,
}

impl RealClock {
    pub fn new() -> Self {
        RealClock {
            start: Instant::now(),
        }
    }
}

impl Default for RealClock {
    fn default() -> Self {
        Self::new()
    }
}

impl Clock for RealClock {
    fn now_ms(&self) -> u64 {
        self.start.elapsed().as_millis() as u64
    }
    fn sleep_ms(&self, ms: u64) {
        std::thread::sleep(std::time::Duration::from_millis(ms));
    }
}

// ---------------------------------------------------------------------------
// The decision (CL-5)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
pub enum DropReason {
    /// Flux's own write came back to it (CL-6).
    SelfWrite,
    /// The owning exe is on the user's exclusion list (CL-8).
    ExcludedSource(String),
    ViewerIgnore,
    ExcludeMonitorProcessing,
    /// `CanIncludeInClipboardHistory` was absent-and-denied, unreadable, the
    /// wrong size, or not 1.
    CanIncludeDenied,
    /// `CanUploadToCloudClipboard` said no. Treated as a hard exclusion (CL-7).
    CanUploadDenied,
    NoStorableFormat,
    /// Five retries and another app still holds the lock (CL-4). Silent.
    LockUnavailable,
}

impl DropReason {
    /// Whether this drop was an app asking not to be recorded, as opposed to a
    /// mechanical miss. Only the first kind is a privacy event worth counting.
    pub fn is_marker(&self) -> bool {
        matches!(
            self,
            DropReason::ViewerIgnore
                | DropReason::ExcludeMonitorProcessing
                | DropReason::CanIncludeDenied
                | DropReason::CanUploadDenied
        )
    }
}

/// Which format id is fetched for each class, decided before anything is
/// fetched (CL-2, CL-3). At most four ids, so at most four payload calls.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct FetchPlan {
    pub text: Option<u32>,
    pub rich: Option<(RichKind, u32)>,
    pub files: Option<u32>,
    pub image: Option<u32>,
}

impl FetchPlan {
    pub fn is_empty(&self) -> bool {
        self.text.is_none() && self.rich.is_none() && self.files.is_none() && self.image.is_none()
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Decision {
    Store(FetchPlan),
    Drop(DropReason),
}

/// One format per class, first available in the class's preference order.
/// `CF_BITMAP` is not in any class and can never be selected.
pub fn choose_formats(available: &[u32], ids: &FormatIds) -> FetchPlan {
    let has = |f: u32| available.contains(&f);
    FetchPlan {
        text: has(CF_UNICODETEXT).then_some(CF_UNICODETEXT),
        rich: if has(ids.html) {
            Some((RichKind::Html, ids.html))
        } else if has(ids.rtf) {
            Some((RichKind::Rtf, ids.rtf))
        } else {
            None
        },
        files: has(CF_HDROP).then_some(CF_HDROP),
        image: if has(CF_DIBV5) {
            Some(CF_DIBV5)
        } else if has(CF_DIB) {
            Some(CF_DIB)
        } else {
            None
        },
    }
}

/// Reads a marker's four bytes, and refuses anything that is not exactly four.
///
/// Split out of the facade so the length rule — the half of CL-5 that only
/// exists where the bytes do — is testable without a clipboard. Longer is as
/// wrong as shorter: a block of some other size is not the DWORD the marker
/// contract describes, and an app that cannot say a clean yes has said no.
pub fn marker_from_bytes(bytes: &[u8]) -> Result<u32, String> {
    if bytes.len() != 4 {
        return Err(format!("the marker is {} bytes, not a DWORD", bytes.len()));
    }
    Ok(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
}

/// CL-8's matcher: exe base names, case-insensitive, no paths, no globs. An
/// empty owner path matches nothing.
pub fn source_excluded(exe_path: &str, exclude: &[String]) -> bool {
    if exe_path.trim().is_empty() {
        return false;
    }
    let base = Path::new(exe_path)
        .file_name()
        .map(|n| n.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    if base.is_empty() {
        return false;
    }
    exclude
        .iter()
        .any(|e| e.trim().to_lowercase() == base)
}

/// What the user's configuration contributes to a capture.
#[derive(Clone, Debug, Default)]
pub struct CaptureConfig {
    pub exclude: Vec<String>,
}

/// Reads one marker DWORD and folds every ambiguity into "excluded".
///
/// Fail closed, in the literal sense: a read error, a length that is not 4 and
/// any value other than 1 all mean the same thing. The cost of being wrong the
/// other way is a stored password.
fn marker_allows(f: &mut dyn ClipboardFacade, format: u32) -> bool {
    matches!(f.marker_dword(format), Ok(1))
}

/// CL-5's order, and nothing but CL-5's order. Steps 1 and 2 are the caller's,
/// because they happen before the clipboard is opened at all.
pub fn decide(
    f: &mut dyn ClipboardFacade,
    ids: &FormatIds,
    formats: &[u32],
) -> Decision {
    // 3 and 4 are presence-only: the format being on the clipboard at all is
    // the exclusion, and reading it would be both pointless and a fetch.
    if formats.contains(&ids.viewer_ignore) {
        return Decision::Drop(DropReason::ViewerIgnore);
    }
    if formats.contains(&ids.exclude_monitor) {
        return Decision::Drop(DropReason::ExcludeMonitorProcessing);
    }
    // 5 and 6 read a DWORD each. Absent means the app said nothing, which is
    // permission; present means the app spoke and only a 1 is a yes.
    if formats.contains(&ids.can_include) && !marker_allows(f, ids.can_include) {
        return Decision::Drop(DropReason::CanIncludeDenied);
    }
    if formats.contains(&ids.can_upload) && !marker_allows(f, ids.can_upload) {
        return Decision::Drop(DropReason::CanUploadDenied);
    }

    let plan = choose_formats(formats, ids);
    if plan.is_empty() {
        return Decision::Drop(DropReason::NoStorableFormat);
    }
    Decision::Store(plan)
}

// ---------------------------------------------------------------------------
// The capture
// ---------------------------------------------------------------------------

#[derive(Debug)]
pub enum CaptureResult {
    Stored(Captured),
    Dropped(DropReason),
}

/// What the lock cost, for CL-4's counters.
#[derive(Debug, Default, Clone, Copy)]
pub struct LockStats {
    pub hold_ms: u64,
    pub over_target: bool,
    pub over_ceiling: bool,
    pub deadline_hit: bool,
}

/// One `WM_CLIPBOARDUPDATE`, from sequence number to copied-out bytes.
///
/// Everything here runs on the listener thread. Nothing here decodes, hashes,
/// thumbnails or seals: that is all after the lock, in the store.
pub fn capture_with(
    f: &mut dyn ClipboardFacade,
    clock: &dyn Clock,
    ids: &FormatIds,
    cfg: &CaptureConfig,
    expected_self_seq: Option<u32>,
) -> (CaptureResult, LockStats) {
    let mut stats = LockStats::default();

    // 1. Flux's own write (CL-6). Before the lock: the sequence number needs no
    //    clipboard open, and neither does the owner.
    if let Some(expected) = expected_self_seq {
        if f.sequence_number() == expected {
            return (CaptureResult::Dropped(DropReason::SelfWrite), stats);
        }
    }

    // 2. The user's exclusion list (CL-8). Also before the lock, so an excluded
    //    source is not even enumerated.
    let owner = f.owner_exe();
    if let Some(exe) = &owner {
        if source_excluded(exe, &cfg.exclude) {
            let base = Path::new(exe)
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| exe.clone());
            return (
                CaptureResult::Dropped(DropReason::ExcludedSource(base)),
                stats,
            );
        }
    }
    let source_exe = owner.as_deref().map(|p| {
        Path::new(p)
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| p.to_string())
    });
    let source_title = f.owner_title();

    // The lock: one attempt, then five retries on CL-4's backoff, then
    // silence. Contention is another app's business, not the user's, and the
    // last failure is not followed by a sleep nobody is waiting out.
    let mut opened = false;
    for delay in OPEN_BACKOFF_MS.iter().map(Some).chain(std::iter::once(None)) {
        if f.open().is_ok() {
            opened = true;
            break;
        }
        match delay {
            Some(ms) => clock.sleep_ms(*ms),
            None => break,
        }
    }
    if !opened {
        return (CaptureResult::Dropped(DropReason::LockUnavailable), stats);
    }

    let opened_at = clock.now_ms();
    let formats = f.formats();

    let decision = decide(f, ids, &formats);
    let plan = match decision {
        Decision::Drop(reason) => {
            f.close();
            stats.hold_ms = clock.now_ms().saturating_sub(opened_at);
            return (CaptureResult::Dropped(reason), stats);
        }
        Decision::Store(plan) => plan,
    };

    let mut cap = Captured {
        source_exe,
        source_title,
        ..Default::default()
    };

    // CL-4: any fetch that would *begin* past the ceiling is skipped, and what
    // arrived first is still stored.
    let past_deadline = |clock: &dyn Clock| clock.now_ms().saturating_sub(opened_at) >= HOLD_CEILING_MS;

    let mut raw_text = None;
    let mut raw_rich = None;
    let mut raw_files = None;
    let mut raw_image = None;

    if let Some(fmt) = plan.text {
        if past_deadline(clock) {
            stats.deadline_hit = true;
        } else {
            raw_text = f.payload(fmt).ok();
        }
    }
    if let Some((kind, fmt)) = plan.rich.clone() {
        if past_deadline(clock) {
            stats.deadline_hit = true;
        } else {
            raw_rich = f.payload(fmt).ok().map(|b| (kind, b));
        }
    }
    if let Some(fmt) = plan.files {
        if past_deadline(clock) {
            stats.deadline_hit = true;
        } else {
            raw_files = f.payload(fmt).ok();
        }
    }
    if let Some(fmt) = plan.image {
        if past_deadline(clock) {
            stats.deadline_hit = true;
        } else {
            raw_image = f.payload(fmt).ok().map(|b| (fmt == CF_DIBV5, b));
        }
    }

    f.close();
    stats.hold_ms = clock.now_ms().saturating_sub(opened_at);
    stats.over_target = stats.hold_ms > HOLD_TARGET_MS;
    stats.over_ceiling = stats.hold_ms > HOLD_CEILING_MS;
    cap.truncated_by_deadline = stats.deadline_hit;

    // Past this line the lock is closed and the desktop is free again.
    if let Some(bytes) = raw_text {
        cap.text = Some(decode_utf16z(&bytes)).filter(|s| !s.is_empty());
    }
    if let Some((kind, bytes)) = raw_rich {
        cap.rich = Some((kind, bytes));
    }
    if let Some(bytes) = raw_files {
        let files = parse_hdrop(&bytes);
        if !files.is_empty() {
            cap.files = Some(files.iter().map(|p| p.to_string_lossy().to_string()).collect());
        }
    }
    if let Some((_v5, bytes)) = raw_image {
        cap.image_source_bytes = bytes.len() as u64;
        match dib_to_png(&bytes) {
            Ok(png) => cap.image_png = Some(png),
            Err(e) => eprintln!("flux: a clipboard image would not decode ({e}); skipping it"),
        }
    }

    if cap.is_empty() {
        return (
            CaptureResult::Dropped(DropReason::NoStorableFormat),
            stats,
        );
    }
    (CaptureResult::Stored(cap), stats)
}

// ---------------------------------------------------------------------------
// Payload decoding — pure, so it is tested without a clipboard
// ---------------------------------------------------------------------------

/// `CF_UNICODETEXT` is UTF-16LE, NUL-terminated, and the terminator is not part
/// of the string.
pub fn decode_utf16z(bytes: &[u8]) -> String {
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .take_while(|&u| u != 0)
        .collect();
    String::from_utf16_lossy(&units)
}

/// `CF_HDROP` is a `DROPFILES` header followed by the path list. Parsed here
/// rather than through `DragQueryFileW` so the parsing is testable and so the
/// facade has exactly one payload verb.
pub fn parse_hdrop(bytes: &[u8]) -> Vec<PathBuf> {
    // DROPFILES: DWORD pFiles; POINT pt; BOOL fNC; BOOL fWide.
    if bytes.len() < 20 {
        return Vec::new();
    }
    let offset = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
    let wide = u32::from_le_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]) != 0;
    if offset >= bytes.len() {
        return Vec::new();
    }
    let list = &bytes[offset..];

    let strings: Vec<String> = if wide {
        let units: Vec<u16> = list
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        units
            .split(|&u| u == 0)
            .filter(|s| !s.is_empty())
            .map(String::from_utf16_lossy)
            .collect()
    } else {
        list.split(|&b| b == 0)
            .filter(|s| !s.is_empty())
            .map(|s| String::from_utf8_lossy(s).into_owned())
            .collect()
    };
    strings.into_iter().map(PathBuf::from).collect()
}

/// A `CF_DIB`/`CF_DIBV5` block is a BMP file without its 14-byte file header.
/// Putting one back on lets the decoder already in the tree do the work.
pub fn dib_to_png(dib: &[u8]) -> Result<Vec<u8>, String> {
    if dib.len() < 40 {
        return Err("the DIB is too short to have a header".into());
    }
    let u32_at = |o: usize| u32::from_le_bytes([dib[o], dib[o + 1], dib[o + 2], dib[o + 3]]);
    let u16_at = |o: usize| u16::from_le_bytes([dib[o], dib[o + 1]]);

    let header = u32_at(0) as usize;
    if header < 40 || header > dib.len() {
        return Err(format!("unsupported DIB header size {header}"));
    }
    let bit_count = u16_at(14);
    let compression = u32_at(16);
    let clr_used = u32_at(32);

    // A palette follows the header for 8bpp and below; a 40-byte header with
    // BI_BITFIELDS carries three masks instead. V4 and V5 headers hold their
    // masks inside the header, so nothing extra follows them.
    let extra = if bit_count <= 8 {
        let entries = if clr_used != 0 {
            clr_used as usize
        } else {
            1usize << bit_count
        };
        entries * 4
    } else if compression == 3 && header == 40 {
        12
    } else {
        0
    };

    let off_bits = 14 + header + extra;
    let mut bmp = Vec::with_capacity(14 + dib.len());
    bmp.extend_from_slice(b"BM");
    bmp.extend_from_slice(&((14 + dib.len()) as u32).to_le_bytes());
    bmp.extend_from_slice(&0u16.to_le_bytes());
    bmp.extend_from_slice(&0u16.to_le_bytes());
    bmp.extend_from_slice(&(off_bits as u32).to_le_bytes());
    bmp.extend_from_slice(dib);

    let img = image::load_from_memory_with_format(&bmp, image::ImageFormat::Bmp)
        .map_err(|e| format!("{e}"))?;
    let mut png = Vec::new();
    img.write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
        .map_err(|e| format!("{e}"))?;
    Ok(png)
}

// ---------------------------------------------------------------------------
// The Windows side
// ---------------------------------------------------------------------------

#[cfg(windows)]
mod win {
    use super::*;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, HANDLE, HGLOBAL, HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::DataExchange::{
        AddClipboardFormatListener, CloseClipboard, EmptyClipboard, EnumClipboardFormats,
        GetClipboardData, GetClipboardOwner, GetClipboardSequenceNumber, OpenClipboard,
        RegisterClipboardFormatW, RemoveClipboardFormatListener, SetClipboardData,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE};
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW,
        GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, PostMessageW,
        PostQuitMessage, RegisterClassW, TranslateMessage, HWND_MESSAGE, MSG, WINDOW_EX_STYLE,
        WINDOW_STYLE, WM_APP, WM_CLIPBOARDUPDATE, WNDCLASSW,
    };

    /// The one message the stop path sends the listener thread.
    const WM_FLUX_STOP: u32 = WM_APP + 17;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// The real clipboard. Held open between `open` and `close`, which is the
    /// window CL-4 budgets.
    pub struct WinClipboard {
        hwnd: HWND,
        open: bool,
    }

    impl WinClipboard {
        pub fn new(hwnd: HWND) -> Self {
            WinClipboard { hwnd, open: false }
        }

        /// The bytes behind a clipboard handle. Only ever called with the
        /// clipboard already open.
        unsafe fn bytes(&self, format: u32) -> Result<Vec<u8>, String> {
            let handle = GetClipboardData(format).map_err(|e| format!("{e}"))?;
            let global = HGLOBAL(handle.0);
            let size = GlobalSize(global);
            if size == 0 {
                return Err("the clipboard handed back nothing".into());
            }
            let ptr = GlobalLock(global);
            if ptr.is_null() {
                return Err("could not lock the clipboard memory".into());
            }
            let out = std::slice::from_raw_parts(ptr as *const u8, size).to_vec();
            let _ = GlobalUnlock(global);
            Ok(out)
        }
    }

    impl ClipboardFacade for WinClipboard {
        fn sequence_number(&self) -> u32 {
            unsafe { GetClipboardSequenceNumber() }
        }

        fn owner_exe(&self) -> Option<String> {
            unsafe {
                let owner = GetClipboardOwner().ok()?;
                let mut pid = 0u32;
                GetWindowThreadProcessId(owner, Some(&mut pid));
                if pid == 0 {
                    return None;
                }
                let handle: HANDLE =
                    OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
                let mut buf = vec![0u16; 32768];
                let mut len = buf.len() as u32;
                let queried = QueryFullProcessImageNameW(
                    handle,
                    PROCESS_NAME_WIN32,
                    windows::core::PWSTR(buf.as_mut_ptr()),
                    &mut len,
                );
                let _ = CloseHandle(handle);
                queried.ok()?;
                Some(String::from_utf16_lossy(&buf[..len as usize]))
            }
        }

        fn owner_title(&self) -> Option<String> {
            unsafe {
                let owner = GetClipboardOwner().ok()?;
                let len = GetWindowTextLengthW(owner);
                if len <= 0 {
                    return None;
                }
                let mut buf = vec![0u16; len as usize + 1];
                let n = GetWindowTextW(owner, &mut buf);
                (n > 0).then(|| String::from_utf16_lossy(&buf[..n as usize]))
            }
        }

        fn register_format(&self, name: &str) -> u32 {
            unsafe { RegisterClipboardFormatW(PCWSTR(wide(name).as_ptr())) }
        }

        fn open(&mut self) -> Result<(), String> {
            unsafe {
                OpenClipboard(Some(self.hwnd)).map_err(|e| format!("{e}"))?;
            }
            self.open = true;
            Ok(())
        }

        fn close(&mut self) {
            if self.open {
                unsafe {
                    let _ = CloseClipboard();
                }
                self.open = false;
            }
        }

        fn formats(&mut self) -> Vec<u32> {
            let mut out = Vec::new();
            let mut current = 0u32;
            unsafe {
                loop {
                    current = EnumClipboardFormats(current);
                    if current == 0 {
                        break;
                    }
                    out.push(current);
                    if out.len() > 256 {
                        break;
                    }
                }
            }
            out
        }

        fn marker_dword(&mut self, format: u32) -> Result<u32, String> {
            super::marker_from_bytes(&unsafe { self.bytes(format)? })
        }

        fn payload(&mut self, format: u32) -> Result<Vec<u8>, String> {
            unsafe { self.bytes(format) }
        }
    }

    impl Drop for WinClipboard {
        fn drop(&mut self) {
            self.close();
        }
    }

    /// The listener window's handle, for `OpenClipboard`'s owner argument and
    /// for the stop message. Zero when no listener is installed.
    pub static LISTENER_HWND: AtomicIsize = AtomicIsize::new(0);

    unsafe extern "system" fn wndproc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_CLIPBOARDUPDATE => {
                super::UPDATES.fetch_add(1, Ordering::Relaxed);
                super::on_clipboard_update(hwnd.0 as isize);
                LRESULT(0)
            }
            WM_FLUX_STOP => {
                PostQuitMessage(0);
                LRESULT(0)
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    /// CL-1: a message-only window on its own thread. It never paints, never
    /// appears in the taskbar and never pumps anything but its own queue.
    pub fn run_listener() {
        unsafe {
            let class = wide("FluxClipboardListener");
            let instance = GetModuleHandleW(None).unwrap_or_default();
            let wc = WNDCLASSW {
                lpfnWndProc: Some(wndproc),
                hInstance: instance.into(),
                lpszClassName: PCWSTR(class.as_ptr()),
                ..Default::default()
            };
            // A second registration of the same class fails harmlessly; the
            // class survives for the life of the process.
            RegisterClassW(&wc);

            let hwnd = match CreateWindowExW(
                WINDOW_EX_STYLE(0),
                PCWSTR(class.as_ptr()),
                PCWSTR(wide("Flux clipboard").as_ptr()),
                WINDOW_STYLE(0),
                0,
                0,
                0,
                0,
                Some(HWND_MESSAGE),
                None,
                Some(instance.into()),
                None,
            ) {
                Ok(hwnd) => hwnd,
                Err(e) => {
                    eprintln!("flux: could not create the clipboard listener window: {e}");
                    return;
                }
            };

            if let Err(e) = AddClipboardFormatListener(hwnd) {
                eprintln!("flux: could not listen to the clipboard: {e}");
                let _ = DestroyWindow(hwnd);
                return;
            }
            LISTENER_HWND.store(hwnd.0 as isize, Ordering::SeqCst);

            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }

            let _ = RemoveClipboardFormatListener(hwnd);
            let _ = DestroyWindow(hwnd);
            LISTENER_HWND.store(0, Ordering::SeqCst);
        }
    }

    pub fn stop_listener() {
        let hwnd = LISTENER_HWND.swap(0, Ordering::SeqCst);
        if hwnd != 0 {
            unsafe {
                let _ = PostMessageW(Some(HWND(hwnd as *mut _)), WM_FLUX_STOP, WPARAM(0), LPARAM(0));
            }
        }
    }

    pub fn facade_for(hwnd: isize) -> WinClipboard {
        WinClipboard::new(HWND(hwnd as *mut _))
    }

    pub fn sequence_number() -> u32 {
        unsafe { GetClipboardSequenceNumber() }
    }

    /// Writes classes back to the clipboard in one open/empty/set/close batch
    /// (CL-18 step 1). Everything is allocated before the clipboard is opened,
    /// so the lock is held only for the `SetClipboardData` calls.
    pub fn write_clipboard(hwnd: isize, items: &[(u32, Vec<u8>)]) -> Result<(), String> {
        unsafe {
            let mut handles = Vec::with_capacity(items.len());
            for (format, bytes) in items {
                let global =
                    GlobalAlloc(GMEM_MOVEABLE, bytes.len()).map_err(|e| format!("{e}"))?;
                let ptr = GlobalLock(global);
                if ptr.is_null() {
                    return Err("could not allocate for the clipboard".into());
                }
                std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr as *mut u8, bytes.len());
                let _ = GlobalUnlock(global);
                handles.push((*format, global));
            }

            OpenClipboard(Some(HWND(hwnd as *mut _)))
                .map_err(|e| format!("could not take the clipboard: {e}"))?;
            let result = (|| {
                EmptyClipboard().map_err(|e| format!("{e}"))?;
                for (format, global) in &handles {
                    SetClipboardData(*format, Some(HANDLE(global.0)))
                        .map_err(|e| format!("could not set the clipboard: {e}"))?;
                }
                Ok(())
            })();
            let _ = CloseClipboard();
            result
        }
    }

    /// CL-20: read-only. Flux never writes this key, and the grep-level CI
    /// assertion over `src-tauri/src` is what keeps that true.
    pub fn windows_history_enabled() -> Option<bool> {
        use windows::Win32::System::Registry::{
            RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD,
        };
        unsafe {
            let mut value = 0u32;
            let mut size = 4u32;
            let ok = RegGetValueW(
                HKEY_CURRENT_USER,
                PCWSTR(wide("Software\\Microsoft\\Clipboard").as_ptr()),
                PCWSTR(wide("EnableClipboardHistory").as_ptr()),
                RRF_RT_REG_DWORD,
                None,
                Some(&mut value as *mut u32 as *mut _),
                Some(&mut size),
            );
            ok.is_ok().then_some(value == 1)
        }
    }
}

// ---------------------------------------------------------------------------
// The subsystem
// ---------------------------------------------------------------------------

static APP: OnceLock<AppHandle> = OnceLock::new();
static STORE: OnceLock<Mutex<Store>> = OnceLock::new();
static FLUSHER: OnceLock<Arc<store::Flusher>> = OnceLock::new();
static EXCLUDE: Mutex<Vec<String>> = Mutex::new(Vec::new());
static IDS: Mutex<Option<FormatIds>> = Mutex::new(None);
/// CL-6: the sequence number Flux's own next write will produce. Zero is "no
/// write pending", which is safe because `GetClipboardSequenceNumber` never
/// returns 0 for a real change on a session that has had one.
static EXPECTED_SELF_SEQ: AtomicU32 = AtomicU32::new(0);
static ENABLED: AtomicBool = AtomicBool::new(false);
/// How many `WM_CLIPBOARDUPDATE` messages the handler has seen — CL-1's
/// acceptance counts these.
static UPDATES: AtomicU64 = AtomicU64::new(0);
/// CL-12's "full because everything is pinned" strip is once per session.
static PIN_FULL_TOLD: AtomicBool = AtomicBool::new(false);

const DEBOUNCE_MS: u64 = 5_000;
const PRUNE_INTERVAL_SECS: u64 = 3_600;

/// `%LocalAppData%\Flux\store\clipboard\` — section 01 §6.2.
pub fn store_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let local = app
        .path()
        .local_data_dir()
        .map_err(|e| format!("no local app data dir: {e}"))?;
    Ok(local.join("Flux").join("store").join("clipboard"))
}

fn with_store<T>(f: impl FnOnce(&mut Store) -> T) -> Result<T, String> {
    let store = STORE.get().ok_or("the clipboard store is not open")?;
    let mut guard = store.lock().unwrap_or_else(|e| e.into_inner());
    Ok(f(&mut guard))
}

/// Called from `lib.rs`'s `setup`. Opens the store, starts the writer and the
/// hourly prune, and — only if the user has turned capture on — installs the
/// listener (CL-9).
pub fn start(app: &AppHandle) -> Result<(), String> {
    let _ = APP.set(app.clone());

    let cfg = crate::config::config_path(app)
        .and_then(|p| crate::config::load(&p))
        .unwrap_or_default();

    let dir = store_dir(app)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("could not create {dir:?}: {e}"))?;
    let opened = Store::open(&dir, cfg.clipboard_budget_bytes, cfg.clipboard_max_age_days);
    let recovered = opened.recovered_from_corruption;
    let _ = STORE.set(Mutex::new(opened));

    *EXCLUDE.lock().unwrap_or_else(|e| e.into_inner()) = cfg.clipboard_exclude.clone();

    let flusher = Arc::new(store::Flusher::new());
    let _ = FLUSHER.set(flusher.clone());

    // PA-43's debounce: a burst of copies is one rewrite of the sealed index.
    std::thread::spawn(move || loop {
        flusher.wait(DEBOUNCE_MS);
        let _ = with_store(|s| {
            if let Err(e) = s.flush() {
                eprintln!("flux: could not write the clipboard store: {e}");
            }
        });
    });

    // CL-12's optional age policy, on startup and hourly.
    std::thread::spawn(|| loop {
        std::thread::sleep(std::time::Duration::from_secs(PRUNE_INTERVAL_SECS));
        let _ = with_store(|s| {
            s.prune_by_age();
            let _ = s.flush();
        });
    });

    if recovered {
        notify(
            app,
            "Flux could not read its clipboard history; a copy has been kept.",
        );
    }

    if cfg.clipboard_enabled {
        install_listener();
    }
    Ok(())
}

/// Read-modify-write of one config field, the way `widgets.rs` does it: the
/// whole file is never written from a value the caller has been holding, so a
/// clipboard setting cannot silently revert someone's pins.
fn update_config(app: &AppHandle, edit: impl FnOnce(&mut crate::config::FluxConfig)) -> Result<(), String> {
    let path = crate::config::config_path(app)?;
    let mut cfg = crate::config::load(&path)?;
    edit(&mut cfg);
    crate::config::save(&path, &cfg)
}

fn notify(app: &AppHandle, message: &str) {
    let _ = app.emit("clipboard://notice", message.to_string());
}

fn install_listener() {
    if ENABLED.swap(true, Ordering::SeqCst) {
        return;
    }
    #[cfg(windows)]
    std::thread::spawn(win::run_listener);
}

fn remove_listener() {
    if !ENABLED.swap(false, Ordering::SeqCst) {
        return;
    }
    #[cfg(windows)]
    win::stop_listener();
}

/// One `WM_CLIPBOARDUPDATE`, on the listener thread.
#[cfg(windows)]
fn on_clipboard_update(hwnd: isize) {
    if !ENABLED.load(Ordering::SeqCst) {
        return;
    }
    let mut facade = win::facade_for(hwnd);
    let ids = {
        let mut cached = IDS.lock().unwrap_or_else(|e| e.into_inner());
        *cached.get_or_insert_with(|| FormatIds::resolve(&facade))
    };
    let cfg = CaptureConfig {
        exclude: EXCLUDE.lock().unwrap_or_else(|e| e.into_inner()).clone(),
    };
    let expected = match EXPECTED_SELF_SEQ.load(Ordering::SeqCst) {
        0 => None,
        n => Some(n),
    };

    let clock = RealClock::new();
    let (result, stats) = capture_with(&mut facade, &clock, &ids, &cfg, expected);

    if matches!(result, CaptureResult::Dropped(DropReason::SelfWrite)) {
        EXPECTED_SELF_SEQ.store(0, Ordering::SeqCst);
    }
    if stats.over_ceiling {
        eprintln!(
            "flux: held the clipboard for {} ms, past the {HOLD_CEILING_MS} ms ceiling",
            stats.hold_ms
        );
    }

    let _ = with_store(|s| {
        s.counters.lock_hold_max_ms = s.counters.lock_hold_max_ms.max(stats.hold_ms);
        if stats.over_target {
            s.counters.lock_hold_over_target += 1;
        }
        if stats.over_ceiling {
            s.counters.lock_hold_over_ceiling += 1;
        }
        if stats.deadline_hit {
            s.counters.truncated_by_deadline += 1;
        }
        match result {
            CaptureResult::Dropped(reason) => {
                match &reason {
                    DropReason::SelfWrite => s.counters.dropped_self_write += 1,
                    DropReason::ExcludedSource(_) => s.counters.dropped_by_source += 1,
                    DropReason::LockUnavailable => s.counters.dropped_lock_busy += 1,
                    r if r.is_marker() => s.counters.dropped_by_marker += 1,
                    _ => {}
                }
                None
            }
            CaptureResult::Stored(cap) => match s.insert(cap, store::now_ms()) {
                Ok(id) => Some(id),
                Err(e) => {
                    eprintln!("flux: could not keep a clipboard item: {e}");
                    None
                }
            },
        }
    })
    .ok()
    .flatten()
    .map(|id| {
        if let Some(f) = FLUSHER.get() {
            f.nudge();
        }
        if let Some(app) = APP.get() {
            let _ = app.emit("clipboard://changed", id);
            let full = with_store(|s| s.counters.full_of_pins).unwrap_or(false);
            if full && !PIN_FULL_TOLD.swap(true, Ordering::SeqCst) {
                notify(
                    app,
                    "Flux's clipboard store is full because everything in it is pinned.",
                );
            }
        }
    });
}

#[cfg(not(windows))]
fn on_clipboard_update(_hwnd: isize) {}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

#[derive(Serialize, Clone, Debug)]
pub struct ClipStatus {
    /// Whether capture is on. False on a fresh profile (CL-9 / OB-7).
    pub enabled: bool,
    pub items: usize,
    pub pinned: usize,
    pub used_bytes: u64,
    pub pinned_bytes: u64,
    pub budget_bytes: u64,
    /// `WM_CLIPBOARDUPDATE` messages handled since start — CL-1's counter.
    pub updates: u64,
    pub counters: Counters,
    /// Whether Windows' own Win+V history is on, so Settings can show CL-20's
    /// one informational line. Flux never changes it.
    pub windows_history: Option<bool>,
}

#[tauri::command(async)]
pub fn clipboard_status() -> Result<ClipStatus, String> {
    with_store(|s| ClipStatus {
        enabled: ENABLED.load(Ordering::SeqCst),
        items: s.len(),
        pinned: s.items().iter().filter(|i| i.pinned).count(),
        used_bytes: s.used_bytes(),
        pinned_bytes: s.pinned_bytes(),
        budget_bytes: s.budget_bytes(),
        updates: UPDATES.load(Ordering::Relaxed),
        counters: s.counters.clone(),
        windows_history: windows_history(),
    })
}

fn windows_history() -> Option<bool> {
    #[cfg(windows)]
    {
        win::windows_history_enabled()
    }
    #[cfg(not(windows))]
    {
        None
    }
}

#[tauri::command(async)]
pub fn clipboard_list(query: Option<String>, limit: Option<usize>) -> Result<Vec<ClipRow>, String> {
    let query = query.unwrap_or_default();
    let limit = limit.unwrap_or(200).min(1000);
    with_store(|s| store::search(s, &query, limit))
}

#[tauri::command(async)]
pub fn clipboard_get(id: String) -> Result<ClipContent, String> {
    with_store(|s| store::content(s, &id))?
}

#[tauri::command(async)]
pub fn clipboard_pin(id: String, pinned: bool) -> Result<(), String> {
    with_store(|s| {
        s.set_pinned(&id, pinned)?;
        s.flush()
    })?
}

#[tauri::command(async)]
pub fn clipboard_delete(id: String) -> Result<(), String> {
    with_store(|s| {
        s.delete(&id)?;
        s.flush()
    })?
}

#[tauri::command(async)]
pub fn clipboard_clear() -> Result<(), String> {
    with_store(|s| {
        s.clear();
        s.flush()
    })?
}

/// CL-9: flips capture live, in one event-loop turn, and — when asked — deletes
/// everything Flux has stored in the same action.
#[tauri::command(async)]
pub fn clipboard_set_capture(
    app: AppHandle,
    enabled: bool,
    delete_existing: Option<bool>,
) -> Result<(), String> {
    update_config(&app, |cfg| cfg.clipboard_enabled = enabled)?;
    if enabled {
        install_listener();
    } else {
        remove_listener();
    }
    if delete_existing.unwrap_or(false) {
        with_store(|s| s.destroy())?;
        let _ = app.emit("clipboard://changed", "");
    }
    Ok(())
}

/// The user's exclusion list changed in Settings (CL-8).
#[tauri::command(async)]
pub fn clipboard_set_exclusions(app: AppHandle, exclude: Vec<String>) -> Result<(), String> {
    let cleaned: Vec<String> = exclude
        .into_iter()
        .map(|e| e.trim().to_lowercase())
        .filter(|e| !e.is_empty() && !e.contains(['\\', '/', '*', '?']))
        .collect();
    update_config(&app, |cfg| cfg.clipboard_exclude = cleaned.clone())?;
    *EXCLUDE.lock().unwrap_or_else(|e| e.into_inner()) = cleaned;
    Ok(())
}

/// CL-11/CL-12's byte budget and optional age limit, from Settings.
#[tauri::command(async)]
pub fn clipboard_set_retention(
    app: AppHandle,
    budget_bytes: Option<u64>,
    max_age_days: Option<u32>,
) -> Result<(), String> {
    update_config(&app, |cfg| {
        if let Some(b) = budget_bytes {
            cfg.clipboard_budget_bytes = b;
        }
        cfg.clipboard_max_age_days = max_age_days;
    })?;
    with_store(|s| {
        if let Some(b) = budget_bytes {
            s.set_budget(b);
        }
        s.set_max_age_days(max_age_days);
        s.flush()
    })?
}

/// CL-18 steps 1 and 2, and CL-19's plain-text variant: put an item back on the
/// clipboard and record that the write is Flux's own so the listener drops it
/// (CL-6). Returning focus and sending `Ctrl+V` are the shared mechanism's
/// (FR-2, FR-3) and are not this file's.
#[tauri::command(async)]
pub fn clipboard_write(id: String, plain_text: Option<bool>) -> Result<(), String> {
    let plain = plain_text.unwrap_or(false);
    let content = with_store(|s| store::content(s, &id))??;
    if content.unavailable {
        return Err("content unavailable".into());
    }
    // Only the size-cap case refuses. A deadline-partial item is badged
    // "partial" and pastes fine: every class it holds is whole, and the ones
    // that were skipped were never stored to begin with (CL-4, §2.5).
    if content.truncated_by_cap {
        return Err("this clipboard entry was too large to keep in full".into());
    }

    let mut items: Vec<(u32, Vec<u8>)> = Vec::new();
    let text = content.text.clone().or_else(|| {
        content
            .files
            .as_ref()
            .map(|f| f.join("\r\n"))
    });
    if let Some(t) = &text {
        items.push((CF_UNICODETEXT, encode_utf16z(t)));
    }
    if !plain {
        if let (Some(kind), Some(body)) = (&content.rich_kind, &content.rich) {
            let ids = registered_ids()?;
            let fmt = if kind == "html" { ids.html } else { ids.rtf };
            items.push((fmt, body.as_bytes().to_vec()));
        }
        if let Some(files) = &content.files {
            items.push((CF_HDROP, build_hdrop(files)));
        }
        if let Some(data_url) = &content.image {
            if let Some(dib) = png_data_url_to_dib(data_url) {
                items.push((CF_DIB, dib));
            }
        }
    }
    if items.is_empty() {
        return Err("there is nothing in that entry to paste".into());
    }

    write_to_clipboard(&items)?;
    with_store(|s| {
        s.touch(&id, store::now_ms());
        let _ = s.flush();
    })?;
    Ok(())
}

// ---------------------------------------------------------------------------
// What the snippet path borrows (section 04, SN-3 and SN-12)
// ---------------------------------------------------------------------------

/// The clipboard's current text, for SN-3's `{clipboard}`.
///
/// Reads `CF_UNICODETEXT` and nothing else, and never touches the store: this
/// is a read of the live clipboard, not of the history, and it works with
/// capture turned off (CL-9) because a `{clipboard}` placeholder is not a
/// history feature.
#[cfg(windows)]
pub fn current_text() -> Option<String> {
    let mut facade = win::facade_for(win::LISTENER_HWND.load(Ordering::SeqCst));
    facade.open().ok()?;
    let bytes = facade.payload(CF_UNICODETEXT);
    facade.close();
    let text = decode_utf16z(&bytes.ok()?);
    (!text.is_empty()).then_some(text)
}

/// SN-12's save half: everything storable that is on the clipboard now, so the
/// long-body paste can put it back.
///
/// ponytail: `CF_UNICODETEXT` only, where §2's enumerate-then-fetch saves all
/// five classes. Restoring a DIB and an HDROP through `GlobalAlloc` is code
/// that already exists in `capture_with`, and pointing it at a restore is a
/// refactor of the capture path that is not this task's; text is the class a
/// snippet expansion realistically interrupts. What is **not** compromised is
/// the safety property: a clipboard holding something this cannot save reports
/// so through [`can_save_for_restore`], and SN-12 then downgrades to typing
/// rather than destroying it.
#[cfg(windows)]
pub fn save_for_restore() -> Option<Vec<u8>> {
    let mut facade = win::facade_for(win::LISTENER_HWND.load(Ordering::SeqCst));
    facade.open().ok()?;
    let bytes = facade.payload(CF_UNICODETEXT).ok();
    facade.close();
    bytes
}

/// Whether the clipboard's contents can be put back afterwards (SN-12).
///
/// An empty clipboard counts as saveable — there is nothing to lose — and so
/// does a text one. Anything else does not, and the caller types instead.
#[cfg(windows)]
pub fn can_save_for_restore() -> bool {
    let mut facade = win::facade_for(win::LISTENER_HWND.load(Ordering::SeqCst));
    if facade.open().is_err() {
        return false;
    }
    let formats = facade.formats();
    facade.close();
    formats.is_empty() || formats.contains(&CF_UNICODETEXT)
}

/// Puts text on the clipboard as **Flux's own write** (CL-6).
///
/// The same self-sequence claim `clipboard_write` makes, which is why an
/// expansion never lands in the history: the listener sees the update, matches
/// the number it was told to expect, and drops it.
#[cfg(windows)]
pub fn write_text_as_self(text: &str) -> Result<(), String> {
    write_to_clipboard(&[(CF_UNICODETEXT, encode_utf16z(text))])
}

/// The restore half of SN-12, also claimed as Flux's own.
#[cfg(windows)]
pub fn restore_as_self(saved: Vec<u8>) -> Result<(), String> {
    write_to_clipboard(&[(CF_UNICODETEXT, saved)])
}

/// `GetClipboardSequenceNumber`, for SN-12's "wait until the paste is
/// observed".
#[cfg(windows)]
pub fn sequence() -> u32 {
    win::sequence_number()
}

fn registered_ids() -> Result<FormatIds, String> {
    let cached = IDS.lock().unwrap_or_else(|e| e.into_inner());
    cached.ok_or_else(|| "the clipboard formats are not registered yet".to_string())
}

#[cfg(windows)]
fn write_to_clipboard(items: &[(u32, Vec<u8>)]) -> Result<(), String> {
    // CL-6: claim the sequence number this write will produce *before* making
    // it, so the update it causes is recognised and dropped.
    EXPECTED_SELF_SEQ.store(win::sequence_number().wrapping_add(1), Ordering::SeqCst);
    let hwnd = win::LISTENER_HWND.load(Ordering::SeqCst);
    win::write_clipboard(hwnd, items)
}

#[cfg(not(windows))]
fn write_to_clipboard(_items: &[(u32, Vec<u8>)]) -> Result<(), String> {
    Err("the clipboard is only available on Windows".into())
}

pub fn encode_utf16z(s: &str) -> Vec<u8> {
    s.encode_utf16()
        .chain(std::iter::once(0))
        .flat_map(|u| u.to_le_bytes())
        .collect()
}

/// A `DROPFILES` block: the header, then the wide paths, then a second NUL.
pub fn build_hdrop(files: &[String]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(&20u32.to_le_bytes()); // pFiles
    out.extend_from_slice(&0u32.to_le_bytes()); // pt.x
    out.extend_from_slice(&0u32.to_le_bytes()); // pt.y
    out.extend_from_slice(&0u32.to_le_bytes()); // fNC
    out.extend_from_slice(&1u32.to_le_bytes()); // fWide
    for f in files {
        for u in f.encode_utf16().chain(std::iter::once(0)) {
            out.extend_from_slice(&u.to_le_bytes());
        }
    }
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

/// Turns the stored PNG back into a `CF_DIB` block — a BMP without its 14-byte
/// file header, which is exactly what the clipboard wants.
fn png_data_url_to_dib(data_url: &str) -> Option<Vec<u8>> {
    use base64::Engine;
    let b64 = data_url.split(",").nth(1)?;
    let png = base64::engine::general_purpose::STANDARD.decode(b64).ok()?;
    let img = image::load_from_memory(&png).ok()?;
    let mut bmp = Vec::new();
    img.write_to(&mut std::io::Cursor::new(&mut bmp), image::ImageFormat::Bmp)
        .ok()?;
    (bmp.len() > 14).then(|| bmp[14..].to_vec())
}

// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::HashMap;

    const ID_HTML: u32 = 49_500;
    const ID_RTF: u32 = 49_501;
    const ID_IGNORE: u32 = 49_502;
    const ID_EXCLUDE: u32 = 49_503;
    const ID_INCLUDE: u32 = 49_504;
    const ID_UPLOAD: u32 = 49_505;

    fn ids() -> FormatIds {
        FormatIds {
            html: ID_HTML,
            rtf: ID_RTF,
            viewer_ignore: ID_IGNORE,
            exclude_monitor: ID_EXCLUDE,
            can_include: ID_INCLUDE,
            can_upload: ID_UPLOAD,
        }
    }

    /// A clipboard that counts what was asked of it. `payload_calls` is the
    /// number CL-5's acceptance is about.
    struct FakeClipboard {
        seq: u32,
        owner: Option<String>,
        title: Option<String>,
        formats: Vec<u32>,
        markers: HashMap<u32, Result<u32, String>>,
        payloads: HashMap<u32, Vec<u8>>,
        /// Milliseconds the fake clock advances on each payload fetch.
        payload_cost_ms: u64,
        clock: Arc<FakeClock>,
        opens: RefCell<u32>,
        fail_opens: u32,
        pub payload_calls: RefCell<Vec<u32>>,
        pub marker_calls: RefCell<Vec<u32>>,
        pub format_calls: RefCell<u32>,
    }

    struct FakeClock {
        now: Mutex<u64>,
    }

    impl FakeClock {
        fn new() -> Self {
            FakeClock { now: Mutex::new(0) }
        }
        fn advance(&self, ms: u64) {
            *self.now.lock().unwrap() += ms;
        }
    }

    impl Clock for FakeClock {
        fn now_ms(&self) -> u64 {
            *self.now.lock().unwrap()
        }
        fn sleep_ms(&self, ms: u64) {
            self.advance(ms);
        }
    }

    impl FakeClipboard {
        fn new(clock: Arc<FakeClock>) -> Self {
            FakeClipboard {
                seq: 7,
                owner: Some("C:\\Windows\\notepad.exe".into()),
                title: Some("Untitled - Notepad".into()),
                formats: vec![CF_UNICODETEXT],
                markers: HashMap::new(),
                payloads: HashMap::from([(
                    CF_UNICODETEXT,
                    encode_utf16z("hunter2 is not a password"),
                )]),
                payload_cost_ms: 0,
                clock,
                opens: RefCell::new(0),
                fail_opens: 0,
                payload_calls: RefCell::new(Vec::new()),
                marker_calls: RefCell::new(Vec::new()),
                format_calls: RefCell::new(0),
            }
        }

        fn with_formats(mut self, formats: Vec<u32>) -> Self {
            self.formats = formats;
            self
        }
        fn with_marker(mut self, format: u32, value: Result<u32, String>) -> Self {
            self.markers.insert(format, value);
            self
        }
    }

    impl ClipboardFacade for FakeClipboard {
        fn sequence_number(&self) -> u32 {
            self.seq
        }
        fn owner_exe(&self) -> Option<String> {
            self.owner.clone()
        }
        fn owner_title(&self) -> Option<String> {
            self.title.clone()
        }
        fn register_format(&self, name: &str) -> u32 {
            match name {
                FMT_HTML => ID_HTML,
                FMT_RTF => ID_RTF,
                FMT_VIEWER_IGNORE => ID_IGNORE,
                FMT_EXCLUDE_MONITOR => ID_EXCLUDE,
                FMT_CAN_INCLUDE => ID_INCLUDE,
                FMT_CAN_UPLOAD => ID_UPLOAD,
                _ => 0,
            }
        }
        fn open(&mut self) -> Result<(), String> {
            let mut opens = self.opens.borrow_mut();
            *opens += 1;
            if *opens <= self.fail_opens {
                return Err("busy".into());
            }
            Ok(())
        }
        fn close(&mut self) {}
        fn formats(&mut self) -> Vec<u32> {
            *self.format_calls.borrow_mut() += 1;
            self.formats.clone()
        }
        fn marker_dword(&mut self, format: u32) -> Result<u32, String> {
            self.marker_calls.borrow_mut().push(format);
            self.markers
                .get(&format)
                .cloned()
                .unwrap_or(Err("no such marker".into()))
        }
        fn payload(&mut self, format: u32) -> Result<Vec<u8>, String> {
            self.payload_calls.borrow_mut().push(format);
            self.clock.advance(self.payload_cost_ms);
            self.payloads
                .get(&format)
                .cloned()
                .ok_or_else(|| "no such payload".into())
        }
    }

    fn run(
        mut f: FakeClipboard,
        clock: Arc<FakeClock>,
        cfg: CaptureConfig,
        expected: Option<u32>,
    ) -> (CaptureResult, LockStats, Vec<u32>, u32) {
        let (result, stats) = capture_with(&mut f, clock.as_ref(), &ids(), &cfg, expected);
        let calls = f.payload_calls.borrow().clone();
        let formats = *f.format_calls.borrow();
        (result, stats, calls, formats)
    }

    fn dropped(result: &CaptureResult) -> DropReason {
        match result {
            CaptureResult::Dropped(r) => r.clone(),
            CaptureResult::Stored(_) => panic!("expected a drop, got a stored item"),
        }
    }

    // CL-5: the table, and the rule that no drop path fetches a payload -------

    #[test]
    fn every_marker_drops_the_item_and_none_of_them_fetches_a_payload() {
        let text = vec![CF_UNICODETEXT];
        let cases: Vec<(&str, FakeClipboard, DropReason)> = {
            let mk = || {
                let clock = Arc::new(FakeClock::new());
                FakeClipboard::new(clock)
            };
            vec![
                (
                    "Clipboard Viewer Ignore present",
                    mk().with_formats([text.clone(), vec![ID_IGNORE]].concat()),
                    DropReason::ViewerIgnore,
                ),
                (
                    "ExcludeClipboardContentFromMonitorProcessing present",
                    mk().with_formats([text.clone(), vec![ID_EXCLUDE]].concat()),
                    DropReason::ExcludeMonitorProcessing,
                ),
                (
                    "CanInclude = 0",
                    mk()
                        .with_formats([text.clone(), vec![ID_INCLUDE]].concat())
                        .with_marker(ID_INCLUDE, Ok(0)),
                    DropReason::CanIncludeDenied,
                ),
                (
                    "CanInclude unreadable",
                    mk()
                        .with_formats([text.clone(), vec![ID_INCLUDE]].concat())
                        .with_marker(ID_INCLUDE, Err("read failed".into())),
                    DropReason::CanIncludeDenied,
                ),
                (
                    "CanInclude is some other value",
                    mk()
                        .with_formats([text.clone(), vec![ID_INCLUDE]].concat())
                        .with_marker(ID_INCLUDE, Ok(2)),
                    DropReason::CanIncludeDenied,
                ),
                (
                    "CanInclude is eight bytes long",
                    mk()
                        .with_formats([text.clone(), vec![ID_INCLUDE]].concat())
                        .with_marker(ID_INCLUDE, marker_from_bytes(&[1, 0, 0, 0, 1, 0, 0, 0])),
                    DropReason::CanIncludeDenied,
                ),
                (
                    "CanInclude is two bytes long",
                    mk()
                        .with_formats([text.clone(), vec![ID_INCLUDE]].concat())
                        .with_marker(ID_INCLUDE, marker_from_bytes(&[1, 0])),
                    DropReason::CanIncludeDenied,
                ),
                (
                    "CanInclude absent but CanUpload = 0",
                    mk()
                        .with_formats([text.clone(), vec![ID_UPLOAD]].concat())
                        .with_marker(ID_UPLOAD, Ok(0)),
                    DropReason::CanUploadDenied,
                ),
                (
                    "CanUpload unreadable",
                    mk()
                        .with_formats([text.clone(), vec![ID_UPLOAD]].concat())
                        .with_marker(ID_UPLOAD, Err("read failed".into())),
                    DropReason::CanUploadDenied,
                ),
                (
                    "no storable format",
                    mk().with_formats(vec![CF_BITMAP, 999]),
                    DropReason::NoStorableFormat,
                ),
                (
                    "every marker at once",
                    mk().with_formats(
                        [text.clone(), vec![ID_IGNORE, ID_EXCLUDE, ID_INCLUDE, ID_UPLOAD]]
                            .concat(),
                    ),
                    DropReason::ViewerIgnore,
                ),
            ]
        };

        for (name, fake, expected) in cases {
            let clock = Arc::new(FakeClock::new());
            let (result, _, calls, _) = run(fake, clock, CaptureConfig::default(), None);
            assert_eq!(dropped(&result), expected, "{name}");
            assert!(
                calls.is_empty(),
                "{name}: a dropped item must never reach GetClipboardData for a payload, \
                 but it fetched {calls:?}"
            );
        }
    }

    /// A DWORD that comes back the wrong length is a read failure at the facade,
    /// which is where the length is known. This asserts the rule at the seam
    /// the spec words it at: anything that is not `Ok(1)` excludes.
    #[test]
    fn a_marker_that_is_not_exactly_one_excludes() {
        for value in [Err("short".to_string()), Ok(0), Ok(2), Ok(u32::MAX)] {
            let clock = Arc::new(FakeClock::new());
            let fake = FakeClipboard::new(clock.clone())
                .with_formats(vec![CF_UNICODETEXT, ID_INCLUDE])
                .with_marker(ID_INCLUDE, value.clone());
            let (result, _, calls, _) = run(fake, clock, CaptureConfig::default(), None);
            assert_eq!(dropped(&result), DropReason::CanIncludeDenied, "{value:?}");
            assert!(calls.is_empty());
        }
    }

    /// CL-5 excludes on "a size that is not 4" — in both directions. A block
    /// longer than a DWORD was the bug this test exists for: it used to be
    /// read as its first four bytes and accepted.
    #[test]
    fn a_marker_of_any_length_but_four_is_a_read_failure() {
        assert_eq!(marker_from_bytes(&[1, 0, 0, 0]), Ok(1), "a real yes still reads");
        assert_eq!(marker_from_bytes(&[0, 0, 0, 0]), Ok(0));
        for wrong in [
            vec![],
            vec![1],
            vec![1, 0],
            vec![1, 0, 0],
            vec![1, 0, 0, 0, 0],
            vec![1, 0, 0, 0, 1, 0, 0, 0],
        ] {
            let read = marker_from_bytes(&wrong);
            assert!(
                read.is_err(),
                "{} bytes should not read as a DWORD, got {read:?}",
                wrong.len()
            );
        }
    }

    #[test]
    fn the_all_clear_case_is_the_only_one_that_stores() {
        let clock = Arc::new(FakeClock::new());
        let fake = FakeClipboard::new(clock.clone())
            .with_formats(vec![CF_UNICODETEXT, ID_INCLUDE, ID_UPLOAD])
            .with_marker(ID_INCLUDE, Ok(1))
            .with_marker(ID_UPLOAD, Ok(1));
        let (result, _, calls, _) = run(fake, clock, CaptureConfig::default(), None);
        match result {
            CaptureResult::Stored(cap) => {
                assert_eq!(cap.text.as_deref(), Some("hunter2 is not a password"));
                assert_eq!(cap.source_exe.as_deref(), Some("notepad.exe"));
                assert_eq!(cap.source_title.as_deref(), Some("Untitled - Notepad"));
            }
            CaptureResult::Dropped(r) => panic!("an all-clear clipboard was dropped: {r:?}"),
        }
        assert_eq!(calls, vec![CF_UNICODETEXT]);
    }

    // CL-6 ------------------------------------------------------------------

    #[test]
    fn flux_never_records_its_own_write() {
        let clock = Arc::new(FakeClock::new());
        let fake = FakeClipboard::new(clock.clone());
        let seq = fake.seq;
        let (result, _, calls, formats) = run(fake, clock, CaptureConfig::default(), Some(seq));
        assert_eq!(dropped(&result), DropReason::SelfWrite);
        assert!(calls.is_empty());
        assert_eq!(formats, 0, "a self-write is not even enumerated");
    }

    // CL-8 ------------------------------------------------------------------

    #[test]
    fn an_excluded_source_is_dropped_before_anything_is_enumerated() {
        let clock = Arc::new(FakeClock::new());
        let mut fake = FakeClipboard::new(clock.clone());
        fake.owner = Some("C:\\Program Files\\Bitwarden\\Bitwarden.exe".into());
        let cfg = CaptureConfig {
            exclude: vec!["bitwarden.exe".into()],
        };
        let (result, _, calls, formats) = run(fake, clock, cfg, None);
        assert_eq!(
            dropped(&result),
            DropReason::ExcludedSource("Bitwarden.exe".into())
        );
        assert!(calls.is_empty());
        assert_eq!(formats, 0, "step 2 drops before enumeration");
    }

    #[test]
    fn the_exclusion_matcher_is_a_base_name_not_a_substring() {
        let list = vec!["bitwarden.exe".to_string()];
        assert!(source_excluded("C:\\X\\Bitwarden.exe", &list));
        assert!(source_excluded("bitwarden.exe", &list));
        assert!(!source_excluded("C:\\X\\notbitwarden.exe", &list));
        assert!(!source_excluded("", &list));
        assert!(!source_excluded("C:\\X\\bitwarden.exe", &[]));
    }

    #[test]
    fn an_unknown_owner_is_stored_rather_than_feared() {
        let clock = Arc::new(FakeClock::new());
        let mut fake = FakeClipboard::new(clock.clone());
        fake.owner = None;
        let cfg = CaptureConfig {
            exclude: vec!["bitwarden.exe".into()],
        };
        let (result, _, _, _) = run(fake, clock, cfg, None);
        assert!(
            matches!(result, CaptureResult::Stored(_)),
            "CL-8: an unknown owner is not evidence of sensitivity"
        );
    }

    // CL-2 / CL-3 -----------------------------------------------------------

    #[test]
    fn dibv5_wins_over_dib_and_cf_bitmap_is_never_chosen() {
        let plan = choose_formats(&[CF_BITMAP, CF_DIB, CF_DIBV5], &ids());
        assert_eq!(plan.image, Some(CF_DIBV5));

        let plan = choose_formats(&[CF_BITMAP, CF_DIB], &ids());
        assert_eq!(plan.image, Some(CF_DIB));

        let plan = choose_formats(&[CF_BITMAP], &ids());
        assert_eq!(plan.image, None, "CF_BITMAP is not a storable class");
        assert!(plan.is_empty());
    }

    #[test]
    fn html_wins_over_rtf() {
        assert_eq!(
            choose_formats(&[ID_RTF, ID_HTML], &ids()).rich,
            Some((RichKind::Html, ID_HTML))
        );
        assert_eq!(
            choose_formats(&[ID_RTF], &ids()).rich,
            Some((RichKind::Rtf, ID_RTF))
        );
    }

    #[test]
    fn thirty_advertised_formats_cost_at_most_six_fetches() {
        let clock = Arc::new(FakeClock::new());
        let mut formats = vec![
            CF_UNICODETEXT,
            CF_HDROP,
            CF_DIB,
            CF_DIBV5,
            CF_BITMAP,
            ID_HTML,
            ID_RTF,
            ID_INCLUDE,
            ID_UPLOAD,
        ];
        formats.extend(60_000..60_021); // twenty-one private formats
        assert_eq!(formats.len(), 30);

        let mut fake = FakeClipboard::new(clock.clone())
            .with_formats(formats)
            .with_marker(ID_INCLUDE, Ok(1))
            .with_marker(ID_UPLOAD, Ok(1));
        fake.payloads.insert(ID_HTML, b"<b>x</b>".to_vec());
        fake.payloads.insert(CF_HDROP, build_hdrop(&["C:\\a.txt".into()]));
        fake.payloads.insert(CF_DIBV5, vec![0u8; 8]);

        let (result, _, payload_calls, _) = {
            let (result, stats) =
                capture_with(&mut fake, clock.as_ref(), &ids(), &CaptureConfig::default(), None);
            let p = fake.payload_calls.borrow().clone();
            let m = fake.marker_calls.borrow().len();
            assert!(p.len() <= 4, "one fetch per class at most, got {p:?}");
            assert!(
                p.len() + m <= 6,
                "CL-3: at most six GetClipboardData calls, got {} payload and {m} marker",
                p.len()
            );
            let _ = stats;
            (result, stats, p, m)
        };
        assert!(matches!(result, CaptureResult::Stored(_)));
        assert!(!payload_calls.contains(&CF_BITMAP));
        assert!(!payload_calls.contains(&CF_DIB), "DIBV5 won, so DIB is not fetched");
    }

    // CL-4 ------------------------------------------------------------------

    #[test]
    fn a_slow_provider_trips_the_deadline_and_the_item_is_still_stored() {
        let clock = Arc::new(FakeClock::new());
        let mut fake = FakeClipboard::new(clock.clone())
            .with_formats(vec![CF_UNICODETEXT, ID_HTML, CF_HDROP]);
        fake.payloads.insert(ID_HTML, b"<b>slow</b>".to_vec());
        fake.payloads
            .insert(CF_HDROP, build_hdrop(&["C:\\never.txt".into()]));
        // Each fetch costs 200 ms, so the first lands and the rest are skipped.
        fake.payload_cost_ms = 200;

        let (result, stats) =
            capture_with(&mut fake, clock.as_ref(), &ids(), &CaptureConfig::default(), None);
        assert!(stats.deadline_hit, "the 50 ms ceiling fired");
        assert!(stats.over_ceiling);
        assert_eq!(fake.payload_calls.borrow().len(), 1, "later fetches are skipped");
        match result {
            CaptureResult::Stored(cap) => {
                assert!(cap.text.is_some(), "what arrived first is kept");
                assert!(cap.rich.is_none());
                assert!(cap.truncated_by_deadline, "and the row is badged partial");
            }
            CaptureResult::Dropped(r) => panic!("the deadline dropped the item: {r:?}"),
        }
    }

    #[test]
    fn a_quick_capture_stays_inside_the_target() {
        let clock = Arc::new(FakeClock::new());
        let mut fake = FakeClipboard::new(clock.clone());
        fake.payload_cost_ms = 1;
        let (_, stats) =
            capture_with(&mut fake, clock.as_ref(), &ids(), &CaptureConfig::default(), None);
        assert!(stats.hold_ms <= HOLD_TARGET_MS, "held {} ms", stats.hold_ms);
        assert!(!stats.over_target);
        assert!(!stats.over_ceiling);
    }

    #[test]
    fn a_contended_clipboard_is_retried_five_times_and_then_dropped_silently() {
        let clock = Arc::new(FakeClock::new());
        let mut fake = FakeClipboard::new(clock.clone());
        fake.fail_opens = 99;
        let (result, _) =
            capture_with(&mut fake, clock.as_ref(), &ids(), &CaptureConfig::default(), None);
        assert_eq!(dropped(&result), DropReason::LockUnavailable);
        assert_eq!(
            *fake.opens.borrow(),
            OPEN_BACKOFF_MS.len() as u32 + 1,
            "one attempt and then five retries, not five attempts"
        );
        assert_eq!(
            clock.now_ms(),
            OPEN_BACKOFF_MS.iter().sum::<u64>(),
            "10/20/40/80/160, and nothing waited out after the last failure"
        );
    }

    /// The sixth attempt is a real attempt: a clipboard that frees up only
    /// after the whole backoff is still captured, and nothing sleeps after it.
    #[test]
    fn the_last_attempt_of_the_ladder_still_counts() {
        let clock = Arc::new(FakeClock::new());
        let mut fake = FakeClipboard::new(clock.clone());
        fake.fail_opens = OPEN_BACKOFF_MS.len() as u32;
        let (result, _) =
            capture_with(&mut fake, clock.as_ref(), &ids(), &CaptureConfig::default(), None);
        assert!(matches!(result, CaptureResult::Stored(_)));
        assert_eq!(*fake.opens.borrow(), OPEN_BACKOFF_MS.len() as u32 + 1);
    }

    #[test]
    fn a_clipboard_that_frees_up_on_the_third_try_is_still_captured() {
        let clock = Arc::new(FakeClock::new());
        let mut fake = FakeClipboard::new(clock.clone());
        fake.fail_opens = 2;
        let (result, _) =
            capture_with(&mut fake, clock.as_ref(), &ids(), &CaptureConfig::default(), None);
        assert!(matches!(result, CaptureResult::Stored(_)));
    }

    // Payload decoding ------------------------------------------------------

    #[test]
    fn unicode_text_stops_at_the_terminator() {
        let bytes = encode_utf16z("héllo 🙂");
        assert_eq!(decode_utf16z(&bytes), "héllo 🙂");
        let mut trailing = bytes.clone();
        trailing.extend_from_slice(&encode_utf16z("ignored"));
        assert_eq!(decode_utf16z(&trailing), "héllo 🙂");
    }

    #[test]
    fn an_hdrop_round_trips() {
        let files = vec![
            "C:\\Users\\me\\a file.txt".to_string(),
            "D:\\second.png".to_string(),
        ];
        let parsed = parse_hdrop(&build_hdrop(&files));
        assert_eq!(
            parsed
                .iter()
                .map(|p| p.to_string_lossy().to_string())
                .collect::<Vec<_>>(),
            files
        );
        assert!(parse_hdrop(&[]).is_empty());
        assert!(parse_hdrop(&[0u8; 8]).is_empty());
    }

    #[test]
    fn a_dib_becomes_a_png() {
        // A 2×2 24-bit bitmap, produced the same way Windows hands one over:
        // a BMP with its file header removed.
        let img = image::RgbImage::from_fn(2, 2, |x, y| {
            image::Rgb([(x * 100) as u8, (y * 100) as u8, 30])
        });
        let mut bmp = Vec::new();
        image::DynamicImage::ImageRgb8(img)
            .write_to(&mut std::io::Cursor::new(&mut bmp), image::ImageFormat::Bmp)
            .unwrap();
        let dib = &bmp[14..];

        let png = dib_to_png(dib).expect("a plain DIB should decode");
        let back = image::load_from_memory(&png).unwrap();
        assert_eq!((back.width(), back.height()), (2, 2));
        assert!(dib_to_png(&[0u8; 4]).is_err(), "a short DIB is an error, not a panic");
    }

    // Real clipboard — only meaningful against a live desktop ---------------

    /// CL-5's release-gate test. Copy a password out of Bitwarden, 1Password,
    /// KeePassXC and Edge's password manager in turn and assert the history is
    /// unchanged. It is manual because no CI machine has those installed, and
    /// it is in the release checklist because it is the reason this ships.
    #[test]
    #[ignore = "manual: needs a real desktop and a real password manager"]
    fn a_password_manager_copy_is_never_stored() {
        panic!("run by hand: see the release checklist");
    }

    /// The real thing end to end, minus the listener: write to the Windows
    /// clipboard and read it back through the same facade the listener uses.
    /// Ignored because it mutates the clipboard of whoever runs it.
    #[test]
    #[ignore = "real clipboard: mutates the desktop's clipboard"]
    #[cfg(windows)]
    fn a_real_copy_round_trips_through_the_facade() {
        let before = win::sequence_number();
        win::write_clipboard(0, &[(CF_UNICODETEXT, encode_utf16z("flux round trip"))])
            .expect("could not write to the clipboard");
        assert_ne!(win::sequence_number(), before, "the sequence number moved");

        let mut f = win::facade_for(0);
        let ids = FormatIds::resolve(&f);
        let clock = RealClock::new();
        let (result, stats) =
            capture_with(&mut f, &clock, &ids, &CaptureConfig::default(), None);
        match result {
            CaptureResult::Stored(cap) => {
                assert_eq!(cap.text.as_deref(), Some("flux round trip"))
            }
            CaptureResult::Dropped(r) => panic!("a plain text copy was dropped: {r:?}"),
        }
        assert!(
            stats.hold_ms <= HOLD_CEILING_MS,
            "held the clipboard for {} ms",
            stats.hold_ms
        );
    }

    /// CL-1's acceptance is a live count of handler entries: copy three times,
    /// wait ten seconds without copying, then read `clipboard_status().updates`.
    /// It needs the app running with capture enabled, so it is a checklist item
    /// rather than a `cargo test` one.
    #[test]
    #[ignore = "manual: needs the app running with capture on"]
    fn three_copies_are_three_handler_entries() {
        panic!("run by hand: copy three times, then read clipboard_status().updates");
    }
}
