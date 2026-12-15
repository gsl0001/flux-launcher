//! Window thumbnails, taken as one still per request.
//!
//! `PrintWindow` used to be the whole of this file, and it is wrong on the
//! modern desktop: on a GPU-composited window — every Chromium browser, every
//! Electron app — it hands back a black rectangle, which the flat-colour guard
//! turned into an icon card. So the bug read as "some windows just show icons"
//! rather than as a capture that never worked. Windows.Graphics.Capture is now
//! the first tier and `PrintWindow` the second (PA-23, PA-24).
//!
//! WGC draws a yellow border around whatever it is capturing, and suppressing
//! it needs `graphicsCaptureWithoutBorder`, which needs package identity, which
//! an unpackaged Tauri app does not have. So every capture is one session that
//! takes one frame and closes: the border is a flash on the captured window,
//! not a frame painted around it (PA-24, WS-24, WS-25).
//!
//! PA-24 §3.4 also specifies a DWM-thumbnail tier between `PrintWindow` and the
//! cache, and it is deliberately not implemented. A DWM thumbnail is a
//! composition primitive rather than a readback: it yields no pixels to inspect
//! or encode, and it composites *above* the destination window's content, so no
//! selection ring, label, badge or hover state can be drawn over it. Every
//! surface Flux draws a preview on draws chrome over it, so there is nothing
//! for the tier to serve. A stub in the ladder would only be a rung nothing
//! ever stands on; this note is the rung.

use base64::Engine;
use image::codecs::jpeg::JpegEncoder;
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicIsize, AtomicU8, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use windows::core::Interface;
use windows::Graphics::Capture::{
    Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession,
};
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Win32::Foundation::{CloseHandle, HMODULE, HWND, RECT};
use windows::Win32::Graphics::Direct3D::{D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_WARP};
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D, D3D11_CPU_ACCESS_READ,
    D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_MAPPED_SUBRESOURCE, D3D11_MAP_READ, D3D11_SDK_VERSION,
    D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING,
};
use windows::Win32::Graphics::Dxgi::{
    IDXGIDevice, DXGI_ERROR_DEVICE_REMOVED, DXGI_ERROR_DEVICE_RESET,
};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits, PatBlt,
    ReleaseDC, SelectObject, SetBrushOrgEx, SetStretchBltMode, StretchBlt, BITMAPINFO,
    BITMAPINFOHEADER, BI_RGB, BLACKNESS, DIB_RGB_COLORS, HALFTONE, HBITMAP, HDC, HGDIOBJ, SRCCOPY,
};
// `PrintWindow` lives under Storage::Xps in the windows crate even though it is
// a plain user32 call — the metadata files it by the header it appears in.
use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::System::WinRT::Direct3D11::{
    CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess,
};
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;
use windows::Win32::UI::WindowsAndMessaging::{
    GetClassNameW, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId, IsHungAppWindow,
    IsIconic, IsWindow, PW_RENDERFULLCONTENT,
};

// ponytail: the PrintWindow tier captures the whole window rect, so it includes
// the invisible resize border DWM leaves around a window — a few pixels of
// desktop on three sides. Trimming needs
// DwmGetWindowAttribute(DWMWA_EXTENDED_FRAME_BOUNDS) and a clipped blit; at
// thumbnail scale the border is under a pixel wide. WGC has no such margin.

/// The flag that keeps `PrintWindow` useful at all. Without it every composited
/// window comes back black; with it, only most of them do — see the module
/// comment on why this is tier 2 rather than tier 1.
const RENDER_FULL_CONTENT: PRINT_WINDOW_FLAGS = PRINT_WINDOW_FLAGS(PW_RENDERFULLCONTENT);

/// JPEG rather than PNG: these are photographic, need no alpha, and land around
/// 40 KB each instead of several hundred. They cross to the webview as data URLs.
const JPEG_QUALITY: u8 = 70;

/// How long one window gets to produce its first WGC frame (PA-23, WS-25).
/// A window that misses it is a miss, not a hang: the ladder moves on.
const WGC_FIRST_FRAME_MS: u64 = 250;

/// How often the poll below asks the frame pool. Short enough that a prompt
/// window costs one or two sleeps, long enough that a slow one is not a spin.
const WGC_POLL_MS: u64 = 4;

/// The ceiling on one live tier, whatever it is doing inside.
///
/// WGC has its own 250 ms first-frame budget (WS-25) and honours it, because it
/// is a poll this file writes. `PrintWindow` has no such thing: it sends
/// `WM_PRINT` to the target window and returns when that window's message loop
/// has answered, so a window that is not pumping messages — a hung app, one
/// blocked in a modal driver call, one being debugged — never returns at all.
/// That call used to be made on the same thread the tile was waiting on, so one
/// wedged window parked its tile for the life of the process, and with the
/// live-preview setting on it parked a pool thread every second as well.
///
/// The number comes from PA-24's floor: no window is re-captured more than once
/// per 2 seconds, so both live tiers together have to finish inside that or a
/// capture would still be running when its own next attempt is due. 750 ms each
/// leaves the pair at 1.5 s with room to spare, and it is three times WGC's own
/// first-frame budget, so a tier that is merely slow is not cut off — only one
/// that is not coming back.
const TIER_BUDGET: Duration = Duration::from_millis(750);

/// How stale a cached still may be before a fresh capture rewrites it. Without
/// this the live-preview setting would rewrite every window's file once a
/// second; a fallback picture does not need to be that fresh.
const CACHE_REWRITE_AFTER: Duration = Duration::from_secs(10);

/// How many WGC sessions are open right now. Every capture opens exactly one
/// and closes it before returning, so this is zero between captures — which is
/// the observable form of "no session outlives its `capture()` call"
/// (PA-24's acceptance, WS-24, WS-25). Two tests watch it: `sessions_close_on_
/// every_way_out_of_a_capture` on this desk, and `wgc_closes_every_session`
/// against real windows.
static OPEN_SESSIONS: AtomicIsize = AtomicIsize::new(0);

/// Windows Flux could not photograph this session (ST-17's Capture row).
///
/// Two ways in: the ladder ran out of tiers, and a live tier ran out of time.
/// A window that timed out and then showed its remembered still is still a
/// window this machine cannot capture — PA-24 names "timed out" beside
/// minimized and protected as a reason a tile falls back to its last picture —
/// and a diagnostics read-out that hid it would hide the one failure with a
/// cause the user can act on.
///
/// The hwnds rather than a count of attempts, because the read-out says
/// *windows*: the live-preview poll asks for the same window several times a
/// second, so one window Flux cannot capture used to climb the number forever
/// and a user reading it saw a machine failing thousands of captures a minute.
///
/// Process-wide and never reset: "this session" is the run, which is what the
/// read-out says and what a user comparing it against a bug report means.
static CAPTURE_FAILURES: OnceLock<Mutex<HashSet<isize>>> = OnceLock::new();

fn capture_failures_set() -> &'static Mutex<HashSet<isize>> {
    CAPTURE_FAILURES.get_or_init(|| Mutex::new(HashSet::new()))
}

/// Records one window as uncapturable, from either of the two ways in.
fn note_capture_failure(hwnd: isize) {
    capture_failures_set()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(hwnd);
}

/// ST-17: how many windows the ladder gave up on.
pub fn capture_failures() -> u32 {
    capture_failures_set()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .len() as u32
}

/// ST-17: whether this machine has Windows.Graphics.Capture, asked the same way
/// the ladder asks it — one probe, cached, no second answer to keep in step.
pub fn wgc_available() -> bool {
    wgc_supported()
}

/// Holds a capture session open for exactly the scope it was made in, and
/// closes it on every way out of that scope — a return, a `?`, or a panic.
///
/// A `Drop` guard rather than a close at the end of the happy path, because the
/// yellow border Windows paints is a property of an *open* session: a capture
/// that returns early through `?` and leaves one open leaves that border on the
/// user's window until the process exits. The counter is what a test can see
/// this by, since the session itself is a COM object with no observable
/// lifetime from outside.
struct SessionGuard<F: FnMut()> {
    close: F,
}

impl<F: FnMut()> SessionGuard<F> {
    fn open(close: F) -> Self {
        OPEN_SESSIONS.fetch_add(1, Ordering::Relaxed);
        Self { close }
    }
}

impl<F: FnMut()> Drop for SessionGuard<F> {
    fn drop(&mut self) {
        (self.close)();
        OPEN_SESSIONS.fetch_sub(1, Ordering::Relaxed);
    }
}

/// A frame that has already been shrunk to the caller's cap, as packed RGB.
/// Every live tier produces one of these, so the flat-colour rule and the
/// encoder see exactly the same shape whichever tier won.
#[derive(Debug, Clone, PartialEq)]
struct Frame {
    width: u32,
    height: u32,
    rgb: Vec<u8>,
}

/// The rungs of the ladder, behind a trait so the ordering and the flat-colour
/// rejection can be tested with no desktop, no GPU and no windows at all.
/// `Windows` below is the only implementation that ships.
trait Backend {
    /// Tier 1: Windows.Graphics.Capture.
    fn wgc(&self, hwnd: isize, max_width: u32) -> Option<Frame>;
    /// Tier 2: `PrintWindow(PW_RENDERFULLCONTENT)`.
    fn print_window(&self, hwnd: isize, max_width: u32) -> Option<Frame>;
    /// Tier 4: the last good still for this window's identity, as a data URL.
    /// There is no tier 3 — see the module doc on the DWM thumbnail.
    fn recall(&self, key: &str) -> Option<String>;
    /// Records a live capture as tier 4's answer next time.
    fn remember(&self, key: &str, jpeg: &[u8]);
}

/// Captures `hwnd` and returns a `data:image/jpeg;base64,…` URL.
///
/// `Ok(None)` means "there is no usable image, draw the icon card instead" —
/// tier 5, and the settled answer for a window that has never been seen and
/// cannot be photographed now. `Err` is reserved for a handle that is not a
/// window at all, the one case that tells the frontend something useful: its
/// list is stale (PA-26).
///
/// Runs on the blocking pool rather than the IPC runtime. The `PrintWindow`
/// tier sends WM_PRINT synchronously, and WGC's first frame is allowed a
/// quarter of a second; either would stall every other command behind it on a
/// Tokio IPC worker.
#[tauri::command]
pub async fn capture_window(hwnd: isize, max_width: u32) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || capture(hwnd, max_width))
        .await
        // A panicked worker is our bug, not a stale handle, and `Err` is the
        // frontend's signal to go refetch its window list. Say so in the log and
        // let the tile fall back to the app icon like any other capture that
        // produced nothing.
        .unwrap_or_else(|e| {
            tracing::warn!("flux: the capture worker went away: {e}");
            Ok(None)
        })
}

fn capture(hwnd: isize, max_width: u32) -> Result<Option<String>, String> {
    let handle = HWND(hwnd as *mut core::ffi::c_void);
    // SAFETY: a stale handle fails the `IsWindow` guard rather than reaching
    // deeper into user32; `IsIconic` tolerates a window that died meanwhile.
    let (live, minimized) =
        unsafe { (IsWindow(Some(handle)).as_bool(), IsIconic(handle).as_bool()) };
    if !live {
        return Err("that window is gone".into());
    }

    // The cap comes from the webview, and 0 would ask for a zero-width image.
    let max_width = max_width.max(1);
    let key = identity_key(handle);
    Ok(run_ladder(&Windows, hwnd, max_width, minimized, &key))
}

/// Walks the tiers in order and returns the first frame that is a picture of
/// something (PA-24 §3.4, PA-25).
///
/// A minimized window is never photographed — Windows renders nothing for one —
/// so it skips straight to the remembered still (WS-28). The flat-colour rule
/// applies to every live tier and to none of tier 4: a cached still was checked
/// when it was written, and checking it again would only cost CPU.
fn run_ladder(
    backend: &dyn Backend,
    hwnd: isize,
    max_width: u32,
    minimized: bool,
    key: &str,
) -> Option<String> {
    let fresh = if minimized {
        None
    } else {
        accept(
            "Windows.Graphics.Capture",
            hwnd,
            backend.wgc(hwnd, max_width),
        )
        .or_else(|| accept("PrintWindow", hwnd, backend.print_window(hwnd, max_width)))
    };

    if let Some(jpeg) = fresh {
        backend.remember(key, &jpeg);
        return Some(data_url(&jpeg));
    }

    if let Some(cached) = backend.recall(key) {
        return Some(cached);
    }

    // ST-17's Capture row counts these. Recorded where the ladder gives up
    // rather than per refused tier: a window that fell through to a cached
    // still is not a capture failure, and counting tiers would report one for
    // every machine without WGC. A set, so a window polled every second is one
    // failure rather than one a second.
    note_capture_failure(hwnd);
    tracing::warn!("flux: no thumbnail for {hwnd:#x}: every tier came up empty");
    None
}

/// One live tier's frame, kept only if it is a picture rather than a fill.
fn accept(tier: &str, hwnd: isize, frame: Option<Frame>) -> Option<Vec<u8>> {
    let frame = frame?;
    if is_blank(&frame.rgb) {
        tracing::warn!("flux: {tier} returned one flat colour for {hwnd:#x}");
        return None;
    }
    encode_jpeg(&frame)
}

fn data_url(jpeg: &[u8]) -> String {
    format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(jpeg)
    )
}

fn encode_jpeg(frame: &Frame) -> Option<Vec<u8>> {
    // Only reachable if this file has contradicted itself about a buffer size,
    // so it is a bug rather than a condition: logged, and answered with the
    // icon card, because the frontend can do nothing either way.
    let Some(image) = image::RgbImage::from_raw(frame.width, frame.height, frame.rgb.clone())
    else {
        tracing::warn!(
            "flux: a {}x{} capture did not match its own dimensions",
            frame.width,
            frame.height
        );
        return None;
    };
    let mut jpeg = Vec::new();
    if let Err(e) = JpegEncoder::new_with_quality(&mut jpeg, JPEG_QUALITY).encode_image(&image) {
        tracing::warn!("flux: could not encode a thumbnail: {e}");
        return None;
    }
    Some(jpeg)
}

// ---------------------------------------------------------------------------
// Tier 4: the remembered still
// ---------------------------------------------------------------------------

/// What a cached still is filed under: window class, executable path and a hash
/// of the title (PA-24 §3.4). Class and executable are what survive the target
/// app restarting under a new HWND, which is the whole point of persisting.
///
/// ponytail: this is the interim form. WS-1 puts a real `identity_key` on every
/// window — AUMID or lowercased exe path, plus class, plus a same-key ordinal
/// (WS-41) — computed once in the window store rather than re-read off the
/// HWND here. Swap this for that field when it lands.
fn identity_key(hwnd: HWND) -> String {
    let class = window_class(hwnd).unwrap_or_default();
    let exe = window_exe(hwnd).unwrap_or_default().to_lowercase();
    format!("{class}|{exe}|{:08x}", fnv1a(&window_title(hwnd)))
}

/// FNV-1a, 32-bit. A title only has to land in a stable, filename-safe slot;
/// pulling in a hash crate for that would be a dependency for eight lines.
fn fnv1a(s: &str) -> u32 {
    let mut hash: u32 = 0x811c_9dc5;
    for b in s.as_bytes() {
        hash ^= *b as u32;
        hash = hash.wrapping_mul(0x0100_0193);
    }
    hash
}

/// `%LocalAppData%\Flux\cache\thumbs\<key>.jpg`, with the key hashed down to a
/// filename — the raw key holds a full path, and paths are not filenames.
fn cache_path(key: &str) -> Option<PathBuf> {
    let dir = dirs::data_local_dir()?
        .join("Flux")
        .join("cache")
        .join("thumbs");
    Some(dir.join(format!("{:08x}.jpg", fnv1a(key))))
}

fn read_cached(key: &str) -> Option<String> {
    let jpeg = std::fs::read(cache_path(key)?).ok()?;
    if jpeg.is_empty() {
        return None;
    }
    Some(data_url(&jpeg))
}

fn write_cached(key: &str, jpeg: &[u8]) {
    let Some(path) = cache_path(key) else {
        return;
    };
    // A still that is already recent enough is left alone. With live previews on
    // this file would otherwise be rewritten once a second per window, which is
    // disk churn for a picture nobody reads until the window is minimized.
    if let Ok(meta) = std::fs::metadata(&path) {
        if meta
            .modified()
            .is_ok_and(|t| t.elapsed().is_ok_and(|age| age < CACHE_REWRITE_AFTER))
        {
            return;
        }
    }
    if let Some(parent) = path.parent() {
        if std::fs::create_dir_all(parent).is_err() {
            return;
        }
    }
    // Through the config module's atomic write: a half-written JPEG read back
    // as a fallback would decode to garbage in the webview, and there is no
    // version field here to notice it by.
    if let Err(e) = crate::config::write_atomic(&path, jpeg) {
        tracing::warn!("flux: could not cache a thumbnail: {e}");
    }
    if let Some(dir) = path.parent() {
        prune(dir);
    }
}

/// The retention Settings → Privacy states for this folder.
const CACHE_MAX_AGE: std::time::Duration = std::time::Duration::from_secs(30 * 24 * 3600);
const CACHE_MAX_BYTES: u64 = 500 * 1024 * 1024;

/// Holds the cache to its stated limits, at most once an hour. The key includes
/// a title hash, so every page a browser shows is a new file; without this the
/// folder grew without bound and kept screenshots indefinitely.
fn prune(dir: &std::path::Path) {
    use std::sync::atomic::{AtomicU64, Ordering};
    static LAST: AtomicU64 = AtomicU64::new(0);
    let now = crate::window_store::now_ms();
    let last = LAST.load(Ordering::Relaxed);
    if last != 0 && now.saturating_sub(last) < 3_600_000 {
        return;
    }
    LAST.store(now.max(1), Ordering::Relaxed);
    prune_dir(dir, CACHE_MAX_AGE, CACHE_MAX_BYTES);
}

fn prune_dir(dir: &std::path::Path, max_age: std::time::Duration, max_bytes: u64) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<(std::time::SystemTime, u64, PathBuf)> = entries
        .flatten()
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            let modified = meta.modified().ok()?;
            meta.is_file().then(|| (modified, meta.len(), e.path()))
        })
        .collect();
    files.sort_by_key(|f| std::cmp::Reverse(f.0)); // newest first
    let mut kept = 0u64;
    for (modified, len, path) in files {
        let old = modified.elapsed().is_ok_and(|age| age > max_age);
        if old || kept + len > max_bytes {
            let _ = std::fs::remove_file(&path);
        } else {
            kept += len;
        }
    }
}

// ---------------------------------------------------------------------------
// The shipping backend
// ---------------------------------------------------------------------------

struct Windows;

impl Backend for Windows {
    fn wgc(&self, hwnd: isize, max_width: u32) -> Option<Frame> {
        if !wgc_supported() {
            return None;
        }
        within_budget("Windows.Graphics.Capture", hwnd, move || match wgc_capture(
            HWND(hwnd as *mut core::ffi::c_void),
            max_width,
        ) {
            Ok(frame) => frame,
            Err(e) => {
                tracing::warn!("flux: WGC refused {hwnd:#x}: {e}");
                None
            }
        })
    }

    fn print_window(&self, hwnd: isize, max_width: u32) -> Option<Frame> {
        within_budget("PrintWindow", hwnd, move || {
            print_window_capture(HWND(hwnd as *mut core::ffi::c_void), max_width)
        })
    }

    fn recall(&self, key: &str) -> Option<String> {
        read_cached(key)
    }

    fn remember(&self, key: &str, jpeg: &[u8]) {
        write_cached(key, jpeg);
    }
}

/// Runs one live tier with [`TIER_BUDGET`] over it, and answers `None` if the
/// budget runs out first.
///
/// The work goes to a thread of its own because there is no way to cancel it
/// where it is. `PrintWindow` is a synchronous send into another process's
/// message loop, and neither Win32 nor this file can interrupt one; the only
/// question available is whether an answer has arrived yet, and that question
/// needs a second thread to be asked from.
///
/// **The thread is not joined.** A tier that missed its budget is still running
/// when this returns, and it finishes in its own time — sending into a channel
/// nobody is holding any more, which is a discarded `Err` and nothing else.
/// That is the honest shape of it: the alternative to leaving a wedged
/// `PrintWindow` alone is waiting for it, which is the parked tile this exists
/// to prevent. WGC's session guard still closes its session when the call
/// returns, so the yellow border goes with it rather than being left painted,
/// just later than the ladder moved on.
///
/// A timeout is recorded as a capture failure. The ladder carries on to the
/// remembered still, so the user usually sees a picture, and ST-17's read-out
/// is where the fact that this window cannot be photographed goes.
fn within_budget(
    tier: &str,
    hwnd: isize,
    capture: impl FnOnce() -> Option<Frame> + Send + 'static,
) -> Option<Frame> {
    let (tx, rx) = std::sync::mpsc::channel();
    if std::thread::Builder::new()
        .name("flux-capture".into())
        .spawn(move || {
            let _ = tx.send(capture());
        })
        .is_err()
    {
        // The closure went with the failed spawn, so there is nothing left to
        // run inline. A machine that cannot start a thread is in trouble the
        // ladder cannot fix; the tile falls back like any other miss.
        tracing::warn!("flux: could not start a capture thread for {hwnd:#x}");
        return None;
    }

    match rx.recv_timeout(TIER_BUDGET) {
        Ok(frame) => frame,
        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
            tracing::warn!(
                "flux: {tier} did not answer for {hwnd:#x} inside {} ms",
                TIER_BUDGET.as_millis()
            );
            note_capture_failure(hwnd);
            None
        }
        // The worker panicked. That is a bug in this file rather than a
        // property of the window, so it is logged and treated as a miss without
        // being blamed on the hwnd.
        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
            tracing::warn!("flux: the {tier} worker for {hwnd:#x} went away");
            None
        }
    }
}

/// Whether this machine has Windows.Graphics.Capture at all, asked once. On a
/// machine where it says no, the ladder simply starts at tier 2 (PA-23).
fn wgc_supported() -> bool {
    // 0 = not asked, 1 = yes, 2 = no. An atomic rather than `OnceLock` because
    // the answer is one bit and the race is harmless: two threads asking Windows
    // the same question get the same answer.
    static SUPPORTED: AtomicU8 = AtomicU8::new(0);
    match SUPPORTED.load(Ordering::Relaxed) {
        1 => true,
        2 => false,
        _ => {
            let yes = GraphicsCaptureSession::IsSupported().unwrap_or(false);
            if !yes {
                tracing::warn!("flux: Windows.Graphics.Capture is unavailable; thumbnails start at PrintWindow");
            }
            SUPPORTED.store(if yes { 1 } else { 2 }, Ordering::Relaxed);
            yes
        }
    }
}

/// The D3D11 device the capture reads through.
///
/// A small pool rather than one device or one per thread. The spec asks for
/// one device, and the reason it does is not paying to create one per capture.
/// A single shared device would not do: its *immediate context* is the thing
/// captures read through and it must be externally synchronised, so one device
/// would put a mutex across the three concurrent captures the strip issues and
/// serialise exactly the work that was made concurrent on purpose.
///
/// It used to be a thread-local, on the reasoning that the blocking pool's
/// threads are reused. They are, but `within_budget` runs every tier on a
/// thread of its own that lives for one capture, so the thread-local was empty
/// every time and each capture built and tore down a whole device: with the
/// strip refreshing eight windows a second, eight devices a second. A capture
/// now takes a device out of the pool and puts it back, so there are only ever
/// as many as there are captures running at once.
struct Gpu {
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    winrt: windows::Graphics::DirectX::Direct3D11::IDirect3DDevice,
}

// SAFETY: a `Gpu` moves between threads only through the pool, which hands it
// to one capture at a time, so nothing in it is ever used from two threads at
// once. That is the one rule its members have. The device was made without
// `D3D11_CREATE_DEVICE_SINGLETHREADED` and is free-threaded; the immediate
// context may be used from any thread provided calls are not concurrent; and
// the WinRT wrapper `CreateDirect3D11DeviceFromDXGIDevice` returns is agile.
// `windows` does not mark the wrapper `Send` because it cannot know that.
unsafe impl Send for Gpu {}

/// Devices not in use. A capture that outlives its budget keeps the one it
/// took until it finishes, which is why this is a pool and not a fixed set.
static GPUS: std::sync::Mutex<Vec<Gpu>> = std::sync::Mutex::new(Vec::new());

/// How many idle devices are kept. The strip runs three captures at once; one
/// more covers the background sweep.
const GPUS_KEPT: usize = 4;

fn take_gpu() -> windows::core::Result<Gpu> {
    let idle = GPUS.lock().unwrap_or_else(|e| e.into_inner()).pop();
    match idle {
        Some(gpu) => Ok(gpu),
        None => create_gpu(),
    }
}

fn give_back(gpu: Gpu) {
    let mut idle = GPUS.lock().unwrap_or_else(|e| e.into_inner());
    if idle.len() < GPUS_KEPT {
        idle.push(gpu);
    }
}

fn create_gpu() -> windows::core::Result<Gpu> {
    let mut device: Option<ID3D11Device> = None;
    let mut context: Option<ID3D11DeviceContext> = None;
    // Hardware first, WARP when there is no usable adapter — a remote session,
    // a machine with the display driver in a bad way. WARP is slow and correct,
    // which for a 280px thumbnail is the right trade.
    let mut result = unsafe {
        D3D11CreateDevice(
            None,
            D3D_DRIVER_TYPE_HARDWARE,
            HMODULE::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            Some(&mut context),
        )
    };
    if result.is_err() {
        result = unsafe {
            D3D11CreateDevice(
                None,
                D3D_DRIVER_TYPE_WARP,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )
        };
    }
    result?;

    let device = device.ok_or_else(windows::core::Error::from_thread)?;
    let context = context.ok_or_else(windows::core::Error::from_thread)?;
    let dxgi: IDXGIDevice = device.cast()?;
    let winrt = unsafe { CreateDirect3D11DeviceFromDXGIDevice(&dxgi)? };
    Ok(Gpu {
        device,
        context,
        winrt: winrt.cast()?,
    })
}

/// The two failures that mean this device is finished: a driver reset, an
/// adapter pulled, a GPU hang the OS recovered from (PA-23).
///
/// Every other error — a window that vanished mid-capture, a texture that could
/// not be allocated, a frame pool the compositor refused — is about *this
/// capture*, not about the device, and rebuilding a perfectly good device for
/// one of those would throw away the thing the device exists to amortise and
/// then fail again the same way.
fn is_device_lost(e: &windows::core::Error) -> bool {
    matches!(
        e.code(),
        DXGI_ERROR_DEVICE_REMOVED | DXGI_ERROR_DEVICE_RESET
    )
}

/// Runs `f` against a device from the pool, making one if none is idle.
///
/// A removed device fails every call made through it forever, so that one
/// failure drops it and a second attempt builds a fresh one. Exactly one retry:
/// if the new device is lost too, something is wrong with the machine rather
/// than with the device, and the ladder should move on rather than keep trying.
fn with_gpu<T>(f: impl Fn(&Gpu) -> windows::core::Result<T>) -> windows::core::Result<T> {
    for attempt in 0..2 {
        let gpu = take_gpu()?;
        match f(&gpu) {
            Ok(value) => {
                give_back(gpu);
                return Ok(value);
            }
            Err(e) if attempt == 0 && is_device_lost(&e) => {
                tracing::warn!("flux: the capture device was lost ({e}); rebuilding it once");
                // What took this one took the idle ones with it: they were
                // made on the same adapter.
                GPUS.lock().unwrap_or_else(|e| e.into_inner()).clear();
            }
            Err(e) => {
                give_back(gpu);
                return Err(e);
            }
        }
    }
    unreachable!("the loop returns on both outcomes of its last pass")
}

/// One session, one frame, closed before this function returns.
///
/// `Ok(None)` is an honest miss — no frame inside the timeout, or a window with
/// no area. `Err` is a call that failed, which the caller logs and treats the
/// same way: move down the ladder.
fn wgc_capture(hwnd: HWND, max_width: u32) -> windows::core::Result<Option<Frame>> {
    let interop: IGraphicsCaptureItemInterop =
        windows::core::factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?;
    // SAFETY: `hwnd` was checked live at the top of `capture`; a window that
    // died since fails the call rather than faulting.
    let item: GraphicsCaptureItem = unsafe { interop.CreateForWindow(hwnd)? };
    let size = item.Size()?;
    if size.Width <= 0 || size.Height <= 0 {
        return Ok(None);
    }

    with_gpu(|gpu| {
        // Free-threaded, because captures run on Tauri's blocking pool, whose
        // threads are never apartment-initialised — windows-rs leaves them in
        // the implicit MTA, which has no message pump for the apartment-bound
        // pool to deliver frames through. Free-threaded is both necessary here
        // and sufficient: it delivers on whatever thread the compositor uses.
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
            &gpu.winrt,
            DirectXPixelFormat::B8G8R8A8UIntNormalized,
            1,
            size,
        )?;
        let session = pool.CreateCaptureSession(&item)?;
        // Not part of the window, and a cursor frozen mid-thumbnail reads as an
        // artefact rather than as information.
        let _ = session.SetIsCursorCaptureEnabled(false);

        // Closed on every path out, including the error ones, so no session can
        // outlive this call and leave a yellow border painted on the window
        // (PA-24, WS-24, WS-25).
        let _open = SessionGuard::open(|| {
            let _ = session.Close();
            let _ = pool.Close();
        });
        session.StartCapture()?;

        let deadline = Instant::now() + Duration::from_millis(WGC_FIRST_FRAME_MS);
        let frame = await_first_frame(|| pool.TryGetNextFrame(), deadline, std::thread::sleep)?;
        let Some(frame) = frame else {
            return Ok(None);
        };

        let surface = frame.Surface()?;
        let access: IDirect3DDxgiInterfaceAccess = surface.cast()?;
        // SAFETY: the surface came from a B8G8R8A8 frame pool, so the interface
        // behind it is an ID3D11Texture2D by construction.
        let texture: ID3D11Texture2D = unsafe { access.GetInterface()? };
        read_texture(gpu, &texture, frame.ContentSize().ok(), max_width)
    })
}

/// Waits for a frame pool's first frame, or gives up at `deadline`.
///
/// Polled rather than event-driven: a `FrameArrived` handler would need a
/// channel and a handler object to deliver one frame to a thread that is doing
/// nothing else but waiting for it.
///
/// The distinction this makes is the point. A pool with nothing queued returns
/// null, which windows-rs reports as an error, so "no frame yet" and "the call
/// failed" arrive as the same shape — and treating every error as the former
/// means a device lost mid-poll is answered by spinning for the rest of the
/// 250 ms and reporting an honest miss, which never reaches `with_gpu`'s one
/// rebuild. Device loss is therefore returned immediately and everything else
/// keeps polling.
///
/// `next` and `sleep` are injected so those rules can be tested with no GPU and
/// no real waiting.
fn await_first_frame<T>(
    mut next: impl FnMut() -> windows::core::Result<T>,
    deadline: Instant,
    sleep: impl Fn(Duration),
) -> windows::core::Result<Option<T>> {
    loop {
        match next() {
            Ok(frame) => return Ok(Some(frame)),
            Err(e) if is_device_lost(&e) => return Err(e),
            // The ordinary answer while the compositor has not produced a frame.
            Err(_) => {}
        }
        if Instant::now() >= deadline {
            return Ok(None);
        }
        sleep(Duration::from_millis(WGC_POLL_MS));
    }
}

/// Copies a captured texture into a staging one, maps it, and shrinks it.
///
/// The pool's texture is as large as the window was when the session opened; a
/// window that shrank since is drawn into the top-left corner of it, and
/// `ContentSize` is how much of it is the window. Reading the whole texture
/// would frame the thumbnail with whatever the pool last held there.
fn read_texture(
    gpu: &Gpu,
    texture: &ID3D11Texture2D,
    content: Option<windows::Graphics::SizeInt32>,
    max_width: u32,
) -> windows::core::Result<Option<Frame>> {
    let mut desc = D3D11_TEXTURE2D_DESC::default();
    // SAFETY: `desc` is ours and correctly sized; the texture is live.
    unsafe { texture.GetDesc(&mut desc) };

    let width = content
        .map(|s| (s.Width.max(0) as u32).min(desc.Width))
        .unwrap_or(desc.Width);
    let height = content
        .map(|s| (s.Height.max(0) as u32).min(desc.Height))
        .unwrap_or(desc.Height);
    if width == 0 || height == 0 {
        return Ok(None);
    }

    let mut staging = D3D11_TEXTURE2D_DESC {
        Usage: D3D11_USAGE_STAGING,
        BindFlags: 0,
        CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
        MiscFlags: 0,
        ..desc
    };
    // A staging copy of a multisampled texture is not allowed, and a captured
    // frame is never multisampled — but the desc is Windows', not ours.
    staging.SampleDesc.Count = 1;
    staging.SampleDesc.Quality = 0;

    let mut copy: Option<ID3D11Texture2D> = None;
    // SAFETY: every pointer here is to a local this function owns, and the
    // device is this thread's.
    unsafe {
        gpu.device
            .CreateTexture2D(&staging, None, Some(&mut copy))?;
    }
    let copy = copy.ok_or_else(windows::core::Error::from_thread)?;
    // SAFETY: source and destination share a description bar the usage flags,
    // which is exactly what CopyResource requires.
    unsafe { gpu.context.CopyResource(&copy, texture) };

    let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
    // SAFETY: subresource 0 exists on a non-array, non-mipped texture, and the
    // unmap below runs before `copy` is dropped.
    unsafe {
        gpu.context
            .Map(&copy, 0, D3D11_MAP_READ, 0, Some(&mut mapped))?
    };

    // SAFETY: `Map` filled `pData` with `RowPitch * desc.Height` readable bytes;
    // only the first `height` rows and `width * 4` bytes of each are touched.
    let rgb = unsafe {
        let mut rgb = Vec::with_capacity((width * height * 3) as usize);
        for row in 0..height {
            let start =
                (mapped.pData as *const u8).add((row as usize) * (mapped.RowPitch as usize));
            let line = std::slice::from_raw_parts(start, (width as usize) * 4);
            for px in line.as_chunks::<4>().0 {
                // BGRA from the compositor; its alpha is premultiplied and a
                // window's own transparency is not something a thumbnail wants.
                rgb.extend_from_slice(&[px[2], px[1], px[0]]);
            }
        }
        rgb
    };
    // SAFETY: paired with the `Map` above, on the same subresource.
    unsafe { gpu.context.Unmap(&copy, 0) };

    Ok(shrink(rgb, width, height, max_width))
}

/// Fits an RGB buffer inside `max_width`, or leaves it alone if it already is.
fn shrink(rgb: Vec<u8>, width: u32, height: u32, max_width: u32) -> Option<Frame> {
    let (tw, th) = scaled_size(width, height, max_width);
    if (tw, th) == (width, height) {
        return Some(Frame { width, height, rgb });
    }
    let image = image::RgbImage::from_raw(width, height, rgb)?;
    // `thumbnail` rather than `resize`: it is the downscale-only path and
    // averages the pixels it drops, which is what keeps shrunk text legible.
    let small = image::imageops::thumbnail(&image, tw, th);
    Some(Frame {
        width: tw,
        height: th,
        rgb: small.into_raw(),
    })
}

// ---------------------------------------------------------------------------
// Tier 2: PrintWindow, kept verbatim
// ---------------------------------------------------------------------------

/// The GDI path, retained including its `IsIconic` and `IsHungAppWindow` guards.
/// It still works for plain GDI and WPF windows and costs nothing to keep.
fn print_window_capture(hwnd: HWND, max_width: u32) -> Option<Frame> {
    // SAFETY: `hwnd` was checked live in `capture`; both calls tolerate a
    // window that died in between.
    unsafe {
        // A minimized window has nothing on screen to copy. The ladder does not
        // call this tier for one, so this is the backstop for a window minimized
        // between listing and capture.
        if IsIconic(hwnd).as_bool() {
            return None;
        }
        // A window that has stopped answering messages will never answer
        // WM_PRINT either, and asking would pin this thread until it recovers.
        if IsHungAppWindow(hwnd).as_bool() {
            tracing::warn!("flux: PrintWindow skipped {hwnd:?}: the window is not answering");
            return None;
        }
    }

    let (width, height) = window_size(hwnd)?;
    let (tw, th) = scaled_size(width, height, max_width);
    let bgra = grab_pixels(hwnd, width, height, tw, th)?;
    Some(Frame {
        width: tw,
        height: th,
        rgb: bgra_to_rgb(&bgra),
    })
}

fn window_size(hwnd: HWND) -> Option<(u32, u32)> {
    let mut rect = RECT::default();
    // SAFETY: `hwnd` was checked live above; the rect is ours and correctly sized.
    if let Err(e) = unsafe { GetWindowRect(hwnd, &mut rect) } {
        tracing::warn!("flux: no rect for a live window: {e}");
        return None;
    }
    let w = (rect.right - rect.left).max(0) as u32;
    let h = (rect.bottom - rect.top).max(0) as u32;
    if w == 0 || h == 0 {
        return None;
    }
    Some((w, h))
}

/// Every GDI object a capture needs, freed in `Drop` so that no way out of
/// `grab_pixels` — early return or panic — can leak one.
#[derive(Default)]
struct Surface {
    screen: HDC,
    src: HDC,
    src_bmp: HBITMAP,
    src_prev: HGDIOBJ,
    dst: HDC,
    dst_bmp: HBITMAP,
    dst_prev: HGDIOBJ,
}

impl Surface {
    /// Puts a DC's original bitmap back. Called before the readback as well as
    /// from `Drop`, because `GetDIBits` may not touch a bitmap that is still
    /// selected into a DC; clearing the handle makes the second call a no-op.
    ///
    /// # Safety
    /// `dc` must be a live DC that `prev` came out of.
    unsafe fn deselect(dc: HDC, prev: &mut HGDIOBJ) {
        if !prev.is_invalid() {
            unsafe { SelectObject(dc, *prev) };
            *prev = HGDIOBJ::default();
        }
    }
}

impl Drop for Surface {
    fn drop(&mut self) {
        // SAFETY: every handle here is either invalid — and skipped — or one this
        // struct owns and has not freed yet.
        unsafe {
            Self::deselect(self.src, &mut self.src_prev);
            Self::deselect(self.dst, &mut self.dst_prev);
            for bmp in [self.src_bmp, self.dst_bmp] {
                if !bmp.is_invalid() {
                    let _ = DeleteObject(HGDIOBJ(bmp.0));
                }
            }
            for dc in [self.src, self.dst] {
                if !dc.is_invalid() {
                    let _ = DeleteDC(dc);
                }
            }
            if !self.screen.is_invalid() {
                ReleaseDC(None, self.screen);
            }
        }
    }
}

/// Copies the window into a memory bitmap, lets GDI shrink it to `tw`x`th`, and
/// reads that back as BGRA.
///
/// The downscale happens in GDI rather than in user space because the source is
/// as big as the window: a 4K window is 33 MB of BGRA to read back and another
/// 25 MB to convert, and resizing 8 megapixels is most of the CPU cost.
fn grab_pixels(hwnd: HWND, width: u32, height: u32, tw: u32, th: u32) -> Option<Vec<u8>> {
    // SAFETY: `Surface` frees everything below on every path out, including the
    // early returns. Each call's result is checked before it is used.
    unsafe {
        let mut gdi = Surface {
            screen: GetDC(None),
            ..Default::default()
        };
        if gdi.screen.is_invalid() {
            return None;
        }
        gdi.src = CreateCompatibleDC(Some(gdi.screen));
        gdi.src_bmp = CreateCompatibleBitmap(gdi.screen, width as i32, height as i32);
        gdi.dst = CreateCompatibleDC(Some(gdi.screen));
        gdi.dst_bmp = CreateCompatibleBitmap(gdi.screen, tw as i32, th as i32);
        if gdi.src.is_invalid()
            || gdi.src_bmp.is_invalid()
            || gdi.dst.is_invalid()
            || gdi.dst_bmp.is_invalid()
        {
            return None;
        }

        gdi.src_prev = SelectObject(gdi.src, HGDIOBJ(gdi.src_bmp.0));
        gdi.dst_prev = SelectObject(gdi.dst, HGDIOBJ(gdi.dst_bmp.0));
        if gdi.src_prev.is_invalid() || gdi.dst_prev.is_invalid() {
            return None;
        }

        // A fresh compatible bitmap's contents are undefined and PrintWindow is
        // free to leave parts of it alone, so anything it does not draw would
        // otherwise be whatever was in that video memory. Black is at least a
        // colour we picked, and one `is_blank` recognises.
        let _ = PatBlt(gdi.src, 0, 0, width as i32, height as i32, BLACKNESS);

        if !PrintWindow(hwnd, gdi.src, RENDER_FULL_CONTENT).as_bool() {
            tracing::warn!("flux: PrintWindow refused {hwnd:?}");
            return None;
        }

        // HALFTONE is the only stretch mode that averages the pixels it drops
        // rather than simply dropping them, which is what keeps text in a shrunk
        // window legible.
        let _ = SetStretchBltMode(gdi.dst, HALFTONE);
        // Setting HALFTONE leaves the brush origin wrong; MSDN says to reset it
        // immediately, and a shifted origin shows as an offset dither pattern.
        let _ = SetBrushOrgEx(gdi.dst, 0, 0, None);
        if !StretchBlt(
            gdi.dst,
            0,
            0,
            tw as i32,
            th as i32,
            Some(gdi.src),
            0,
            0,
            width as i32,
            height as i32,
            SRCCOPY,
        )
        .as_bool()
        {
            return None;
        }

        // GetDIBits is not allowed to read a bitmap that is still selected into a
        // DC. It usually works anyway, which is the trap: the failures are
        // driver-dependent and turn up on someone else's machine.
        Surface::deselect(gdi.dst, &mut gdi.dst_prev);

        // Negative height asks GDI for top-down rows; the default is bottom-up
        // and the image would arrive upside down.
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: tw as i32,
                biHeight: -(th as i32),
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };

        let mut bgra = vec![0u8; (tw as usize) * (th as usize) * 4];
        let lines = GetDIBits(
            gdi.dst,
            gdi.dst_bmp,
            0,
            th,
            Some(bgra.as_mut_ptr().cast()),
            &mut info,
            DIB_RGB_COLORS,
        );
        // GetDIBits returns how many scan lines it copied. A short read leaves
        // the rest of the buffer zeroed, which passes every length check and
        // renders as part of a window sitting above a black band.
        if lines != th as i32 {
            tracing::warn!("flux: short readback for {hwnd:?}: {lines} of {th} lines");
            return None;
        }
        Some(bgra)
    }
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/// GDI hands back BGRA whose alpha byte is meaningless for most windows — often
/// zero, which would render the whole thumbnail invisible if it were trusted.
/// Drop it and keep BGR, reordered to RGB.
fn bgra_to_rgb(bgra: &[u8]) -> Vec<u8> {
    let mut rgb = Vec::with_capacity(bgra.len() / 4 * 3);
    for px in bgra.as_chunks::<4>().0 {
        rgb.extend_from_slice(&[px[2], px[1], px[0]]);
    }
    rgb
}

/// Fits `w`x`h` inside `max_width`, keeping the aspect ratio and never
/// upscaling: a window smaller than the cap is already the best image we have.
/// Never returns a zero dimension — `image` rejects those, and a zero-area
/// window is a real thing Windows will hand us.
fn scaled_size(w: u32, h: u32, max_width: u32) -> (u32, u32) {
    if w == 0 || h == 0 {
        return (1, 1);
    }
    if w <= max_width {
        return (w, h);
    }
    let height = ((h as u64 * max_width as u64) / w as u64) as u32;
    (max_width, height.max(1))
}

/// True when every *pixel* is the same colour, which is what a capture of
/// protected or GPU-exclusive content looks like: one flat fill, usually black.
/// Callers treat that as "no image" and drop to the next tier rather than
/// showing the user a coloured rectangle and calling it a thumbnail (PA-25).
///
/// Compared per pixel rather than per byte: a window that captures as solid navy
/// repeats `0, 0, 128`, whose bytes are plainly not all equal, and a byte-wise
/// check would wave it through as a picture of something.
fn is_blank(pixels: &[u8]) -> bool {
    let pixels = pixels.as_chunks::<3>().0;
    match pixels.first() {
        None => true,
        Some(first) => pixels.iter().all(|px| px == first),
    }
}

fn window_class(hwnd: HWND) -> Option<String> {
    let mut buf = [0u16; 256];
    // SAFETY: the buffer is ours; the call writes at most its own length.
    let len = unsafe { GetClassNameW(hwnd, &mut buf) };
    (len > 0).then(|| String::from_utf16_lossy(&buf[..len as usize]))
}

/// Read rather than taken from the window list, because `capture_window` is
/// given a handle and nothing else. Costs one 256-char copy per capture.
fn window_title(hwnd: HWND) -> String {
    let mut buf = [0u16; 256];
    // SAFETY: as above.
    let len = unsafe { GetWindowTextW(hwnd, &mut buf) };
    if len <= 0 {
        return String::new();
    }
    String::from_utf16_lossy(&buf[..len as usize])
}

fn window_exe(hwnd: HWND) -> Option<String> {
    let mut pid = 0u32;
    // SAFETY: `pid` is ours; the call reports 0 for a dead window.
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    if pid == 0 {
        return None;
    }
    // SAFETY: the handle is closed on every path out; the buffer is ours and
    // its length is passed by reference exactly as the call expects.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 512];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            windows::core::PWSTR(buf.as_mut_ptr()),
            &mut len,
        )
        .is_ok();
        let _ = CloseHandle(handle);
        ok.then(|| String::from_utf16_lossy(&buf[..len as usize]))
    }
}

#[cfg(test)]
mod tests {
    use windows::Win32::Foundation::E_POINTER;

    use super::*;
    use std::cell::RefCell;

    #[test]
    fn the_cache_is_held_to_its_byte_limit_newest_kept() {
        let dir = std::env::temp_dir().join(format!("flux-thumbs-prune-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["a", "b", "c"] {
            std::fs::write(dir.join(format!("{name}.jpg")), [0u8; 100]).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(30));
        }
        prune_dir(&dir, std::time::Duration::from_secs(3600), 250);
        let mut left: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().into_string().unwrap())
            .collect();
        left.sort();
        assert_eq!(left, ["b.jpg", "c.jpg"]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A ladder with no Windows under it: each tier answers from a script, and
    /// every call is recorded so the *order* can be asserted rather than only
    /// the outcome.
    #[derive(Default)]
    struct Mock {
        wgc: Option<Frame>,
        print_window: Option<Frame>,
        cached: Option<String>,
        calls: RefCell<Vec<&'static str>>,
        remembered: RefCell<Vec<String>>,
    }

    impl Backend for Mock {
        fn wgc(&self, _hwnd: isize, _max_width: u32) -> Option<Frame> {
            self.calls.borrow_mut().push("wgc");
            // Scoped exactly as the real tier scopes its session, so a ladder
            // that held one open across the tiers below it would show up in
            // `OPEN_SESSIONS` after `run_ladder` returns.
            let _open = SessionGuard::open(|| {});
            assert_eq!(OPEN_SESSIONS.load(Ordering::Relaxed), 1);
            self.wgc.clone()
        }
        fn print_window(&self, _hwnd: isize, _max_width: u32) -> Option<Frame> {
            self.calls.borrow_mut().push("print_window");
            let _open = SessionGuard::open(|| {});
            self.print_window.clone()
        }
        fn recall(&self, key: &str) -> Option<String> {
            self.calls.borrow_mut().push("recall");
            let _ = key;
            self.cached.clone()
        }
        fn remember(&self, key: &str, _jpeg: &[u8]) {
            self.calls.borrow_mut().push("remember");
            self.remembered.borrow_mut().push(key.to_string());
        }
    }

    /// `OPEN_SESSIONS` is process-wide and `cargo test` runs these on a thread
    /// pool, so one test's open session would otherwise be another test's
    /// failing assertion. Every test below that opens a guard or reads the
    /// counter takes this first. Poisoning is ignored: a test that panicked
    /// while holding it has already failed, and there is no state to corrupt.
    fn session_lock() -> std::sync::MutexGuard<'static, ()> {
        static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        LOCK.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// A 2x1 frame of two different colours: a picture of something.
    fn picture() -> Frame {
        Frame {
            width: 2,
            height: 1,
            rgb: vec![10, 20, 30, 200, 100, 50],
        }
    }

    /// A 2x1 frame of one flat colour: what a protected or GPU-exclusive window
    /// gives back, and what every live tier must reject.
    fn flat() -> Frame {
        Frame {
            width: 2,
            height: 1,
            rgb: vec![0, 0, 0, 0, 0, 0],
        }
    }

    #[test]
    fn wgc_wins_and_nothing_below_it_is_asked() {
        let _serialised = session_lock();
        let mock = Mock {
            wgc: Some(picture()),
            print_window: Some(picture()),
            ..Default::default()
        };
        let url = run_ladder(&mock, 1, 400, false, "k").expect("a picture is a thumbnail");
        assert!(url.starts_with("data:image/jpeg;base64,"));
        assert_eq!(*mock.calls.borrow(), ["wgc", "remember"]);
        assert_eq!(*mock.remembered.borrow(), ["k"]);
    }

    /// PA-25's acceptance: a black WGC frame falls through to PrintWindow, then
    /// to the cache, then to the icon.
    #[test]
    fn a_blank_wgc_frame_falls_through_the_whole_ladder() {
        let _serialised = session_lock();
        // Blank WGC, good PrintWindow: tier 2 wins.
        let mock = Mock {
            wgc: Some(flat()),
            print_window: Some(picture()),
            ..Default::default()
        };
        assert!(run_ladder(&mock, 1, 400, false, "k").is_some());
        assert_eq!(*mock.calls.borrow(), ["wgc", "print_window", "remember"]);

        // Both blank, a remembered still: tier 4 wins, and nothing is recorded
        // over it.
        let mock = Mock {
            wgc: Some(flat()),
            print_window: Some(flat()),
            cached: Some("data:image/jpeg;base64,old".into()),
            ..Default::default()
        };
        assert_eq!(
            run_ladder(&mock, 1, 400, false, "k").as_deref(),
            Some("data:image/jpeg;base64,old")
        );
        assert_eq!(*mock.calls.borrow(), ["wgc", "print_window", "recall"]);
        assert!(mock.remembered.borrow().is_empty());

        // Both blank and nothing remembered: the icon card, which is `None`.
        let mock = Mock {
            wgc: Some(flat()),
            print_window: Some(flat()),
            ..Default::default()
        };
        assert_eq!(run_ladder(&mock, 1, 400, false, "k"), None);
        assert_eq!(*mock.calls.borrow(), ["wgc", "print_window", "recall"]);
    }

    /// ST-17's read-out says *windows*, and the live-preview poll asks for the
    /// same window several times a second.
    #[test]
    fn one_uncapturable_window_is_one_failure_however_often_it_is_asked_for() {
        // `run_ladder` opens and closes capture sessions the session counter
        // test also watches; the two take turns like every other ladder test.
        let _serialised = session_lock();
        let mock = Mock {
            wgc: Some(flat()),
            print_window: Some(flat()),
            ..Default::default()
        };
        // Counted over two hwnds nothing else in this file uses: the set is
        // process-wide and the suite runs in parallel, so the whole length is
        // another test's business as much as this one's.
        let mine = || {
            capture_failures_set()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .iter()
                .filter(|h| **h == 0x5101 || **h == 0x5102)
                .count()
        };

        for _ in 0..5 {
            assert_eq!(run_ladder(&mock, 0x5101, 400, false, "a"), None);
        }
        assert_eq!(mine(), 1, "five attempts on one window are one failure");

        assert_eq!(run_ladder(&mock, 0x5102, 400, false, "b"), None);
        assert_eq!(mine(), 2, "a second window is a second failure");
    }

    /// A tier that does not come back must not take the tile with it.
    ///
    /// The seam is the closure: a blocking one stands in for the `PrintWindow`
    /// that sent `WM_PRINT` into a window whose message loop is not running,
    /// which is the case that used to park a tile for the life of the process.
    /// It blocks far longer than the budget, so a regression that waited for it
    /// would hang the suite rather than fail quietly.
    #[test]
    fn a_tier_that_never_answers_is_a_miss_at_the_budget() {
        let started = Instant::now();
        let answer = within_budget("PrintWindow", 0x5201, || {
            std::thread::sleep(Duration::from_secs(30));
            Some(picture())
        });
        let waited = started.elapsed();

        assert_eq!(answer, None, "a tier that ran out of time is a miss");
        assert!(
            waited >= TIER_BUDGET,
            "it waited {waited:?}, which is less than the budget it was given"
        );
        assert!(
            waited < TIER_BUDGET * 4,
            "it waited {waited:?}, so it was waiting for the tier rather than for the budget"
        );
        assert!(
            capture_failures_set()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .contains(&0x5201),
            "ST-17: a window that timed out is a window Flux could not capture"
        );
    }

    /// The budget is a ceiling, not a wait: a tier that answers promptly is
    /// answered with, and the ladder does not pay for the timeout it did not
    /// need.
    #[test]
    fn a_tier_that_answers_inside_the_budget_is_kept() {
        let started = Instant::now();
        assert_eq!(
            within_budget("Windows.Graphics.Capture", 0x5202, || Some(picture())),
            Some(picture())
        );
        assert!(started.elapsed() < TIER_BUDGET);

        // A miss is still a miss, and is not blamed on the clock: only a
        // timeout records a failure here, and the ladder records the rest when
        // it runs out of tiers.
        assert_eq!(within_budget("PrintWindow", 0x5203, || None), None);
        assert!(!capture_failures_set()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains(&0x5203));
    }

    /// The poll's whole job is telling "no frame yet" apart from "this device
    /// is finished", because windows-rs reports both as an error.
    #[test]
    fn the_frame_poll_keeps_waiting_but_gives_up_on_a_lost_device() {
        let soon = || Instant::now() + Duration::from_millis(50);
        let naps = std::cell::Cell::new(0);
        let nap = |_| naps.set(naps.get() + 1);

        // A frame straight away: no waiting at all.
        let asked = std::cell::Cell::new(0);
        let got = await_first_frame(
            || {
                asked.set(asked.get() + 1);
                Ok(7)
            },
            soon(),
            nap,
        );
        assert_eq!(got.unwrap(), Some(7));
        assert_eq!((asked.get(), naps.get()), (1, 0));

        // An empty pool answers with an error; the poll waits through those.
        naps.set(0);
        let asked = std::cell::Cell::new(0);
        let got = await_first_frame(
            || {
                asked.set(asked.get() + 1);
                if asked.get() < 3 {
                    Err(windows::core::Error::from_hresult(E_POINTER))
                } else {
                    Ok(7)
                }
            },
            soon(),
            nap,
        );
        assert_eq!(got.unwrap(), Some(7));
        assert_eq!((asked.get(), naps.get()), (3, 2));

        // A lost device stops the poll dead and hands the error up, which is
        // what reaches `with_gpu`'s one rebuild. Spinning here instead would
        // burn the whole 250 ms and then report an honest miss.
        naps.set(0);
        let asked = std::cell::Cell::new(0);
        let got = await_first_frame(
            || -> windows::core::Result<i32> {
                asked.set(asked.get() + 1);
                Err(windows::core::Error::from_hresult(
                    DXGI_ERROR_DEVICE_REMOVED,
                ))
            },
            soon(),
            nap,
        );
        assert!(is_device_lost(&got.unwrap_err()));
        assert_eq!((asked.get(), naps.get()), (1, 0));

        // And a deadline already past is one ask and an honest miss.
        naps.set(0);
        let asked = std::cell::Cell::new(0);
        let got = await_first_frame(
            || -> windows::core::Result<i32> {
                asked.set(asked.get() + 1);
                Err(windows::core::Error::from_hresult(E_POINTER))
            },
            Instant::now(),
            nap,
        );
        assert_eq!(got.unwrap(), None);
        assert_eq!((asked.get(), naps.get()), (1, 0));
    }

    /// WS-28: a minimized window is never photographed, at any tier.
    #[test]
    fn a_minimized_window_is_never_captured() {
        let _serialised = session_lock();
        let mock = Mock {
            wgc: Some(picture()),
            print_window: Some(picture()),
            cached: Some("data:image/jpeg;base64,old".into()),
            ..Default::default()
        };
        assert_eq!(
            run_ladder(&mock, 1, 400, true, "k").as_deref(),
            Some("data:image/jpeg;base64,old")
        );
        assert_eq!(*mock.calls.borrow(), ["recall"]);
    }

    /// PA-25: the flat-colour rule does not apply to tier 4. A cached still was
    /// checked when it was written, and it is returned byte for byte.
    #[test]
    fn a_cached_still_is_not_re_validated() {
        let _serialised = session_lock();
        let mock = Mock {
            cached: Some("data:image/jpeg;base64,anything".into()),
            ..Default::default()
        };
        assert_eq!(
            run_ladder(&mock, 1, 400, true, "k").as_deref(),
            Some("data:image/jpeg;base64,anything")
        );
    }

    /// The cache key must separate two windows of different programs, and two
    /// windows of the same program showing different things, while a window
    /// keeps its slot as long as it is the same window showing the same thing.
    #[test]
    fn the_cache_key_separates_identities() {
        assert_ne!(fnv1a("Chrome_WidgetWin_1"), fnv1a("CabinetWClass"));
        assert_ne!(
            cache_path("a|c:\\chrome.exe|1"),
            cache_path("a|c:\\code.exe|1")
        );
    }

    #[test]
    fn scaled_size_keeps_aspect_and_never_upscales() {
        // Wider than the cap: scaled down, aspect kept.
        assert_eq!(scaled_size(1600, 900, 400), (400, 225));
        // Taller than wide, still capped on width.
        assert_eq!(scaled_size(600, 1200, 400), (400, 800));
        // Already narrower: left alone rather than blown up.
        assert_eq!(scaled_size(320, 240, 400), (320, 240));
        // Degenerate sizes must not divide by zero or return zero dimensions.
        assert_eq!(scaled_size(0, 0, 400), (1, 1));
        assert_eq!(scaled_size(1000, 1, 400), (400, 1));
    }

    #[test]
    fn shrink_leaves_a_small_frame_alone_and_resizes_a_big_one() {
        let small = shrink(vec![1, 2, 3, 4, 5, 6], 2, 1, 400).unwrap();
        assert_eq!((small.width, small.height), (2, 1));
        assert_eq!(small.rgb, vec![1, 2, 3, 4, 5, 6]);

        let big = shrink(vec![9u8; 8 * 4 * 3], 8, 4, 4).unwrap();
        assert_eq!((big.width, big.height), (4, 2));
        assert_eq!(big.rgb.len(), 4 * 2 * 3);
    }

    #[test]
    fn is_blank_spots_uniform_frames_only() {
        // All black — what a protected or GPU-exclusive window gives back.
        assert!(is_blank(&[0, 0, 0, 0, 0, 0]));
        // All white is just as uniform, and just as useless.
        assert!(is_blank(&[255, 255, 255, 255, 255, 255]));
        // Any variation at all means there is something to look at.
        assert!(!is_blank(&[0, 0, 0, 1, 0, 0]));
        // An empty buffer has nothing to show, so it counts as blank.
        assert!(is_blank(&[]));
    }

    #[test]
    fn is_blank_compares_pixels_not_bytes() {
        // A flat colour whose channels differ is still a flat colour. Byte-wise
        // this buffer looks varied; it is two identical pixels.
        assert!(is_blank(&[10, 20, 30, 10, 20, 30]));
        // One channel off by one in the second pixel is real content.
        assert!(!is_blank(&[10, 20, 30, 10, 20, 31]));
    }

    #[test]
    fn bgra_to_rgb_reorders_channels_and_drops_alpha() {
        // Two pixels, the first with the alpha byte GDI usually leaves at zero —
        // trusting it would make the thumbnail fully transparent.
        let bgra = [200, 100, 50, 0, 1, 2, 3, 255];
        assert_eq!(bgra_to_rgb(&bgra), vec![50, 100, 200, 3, 2, 1]);
        assert!(bgra_to_rgb(&[]).is_empty());
    }

    /// PA-26: a handle that is not a window at all is the one error the frontend
    /// can act on — it means its list is stale.
    #[test]
    fn a_bogus_handle_is_an_error_not_an_empty_thumbnail() {
        assert!(capture(0x7fff_ffff, 400).is_err());
    }

    /// PA-24's acceptance, in the half that needs no desktop: a session is
    /// closed on every way out of the scope that opened it, including the ways
    /// a capture actually fails — an early return, a `?`, and a panic.
    #[test]
    fn sessions_close_on_every_way_out_of_a_capture() {
        let _serialised = session_lock();
        let before = OPEN_SESSIONS.load(Ordering::Relaxed);
        let closed = std::cell::Cell::new(0);

        // The happy path.
        {
            let _open = SessionGuard::open(|| closed.set(closed.get() + 1));
            assert_eq!(OPEN_SESSIONS.load(Ordering::Relaxed), before + 1);
        }
        assert_eq!(OPEN_SESSIONS.load(Ordering::Relaxed), before);

        // An early return out of the middle of a capture, which is what a
        // window that produces no frame inside the timeout does.
        fn missed(guard: SessionGuard<impl FnMut()>) -> Option<Frame> {
            let _ = guard;
            None
        }
        assert!(missed(SessionGuard::open(|| closed.set(closed.get() + 1))).is_none());
        assert_eq!(OPEN_SESSIONS.load(Ordering::Relaxed), before);

        // A `?` propagating a failed call, which is how most of `wgc_capture`
        // gives up.
        fn failed(guard: SessionGuard<impl FnMut()>) -> windows::core::Result<()> {
            let _ = guard;
            Err(windows::core::Error::from_hresult(
                DXGI_ERROR_DEVICE_REMOVED,
            ))?;
            unreachable!("the line above always returns")
        }
        assert!(failed(SessionGuard::open(|| closed.set(closed.get() + 1))).is_err());
        assert_eq!(OPEN_SESSIONS.load(Ordering::Relaxed), before);

        // And a panic, which unwinds through the guard like anything else.
        let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _open = SessionGuard::open(|| {});
            panic!("a driver call went wrong");
        }));
        assert!(panicked.is_err());
        assert_eq!(OPEN_SESSIONS.load(Ordering::Relaxed), before);

        // Every guard that was dropped actually closed its session.
        assert_eq!(closed.get(), 3);
    }

    /// And the same invariant across a whole walk of the ladder, on every
    /// outcome it has: a tier that wins, one that comes back flat, one that
    /// misses, a minimized window, and a walk that reaches the icon card.
    #[test]
    fn no_capture_session_outlives_a_walk_of_the_ladder() {
        let _serialised = session_lock();
        let scripts = [
            // wgc, print_window, cached, minimized
            (Some(picture()), None, None, false),
            (Some(flat()), Some(picture()), None, false),
            (
                Some(flat()),
                Some(flat()),
                Some("data:x".to_string()),
                false,
            ),
            (Some(flat()), Some(flat()), None, false),
            (None, None, None, false),
            (None, Some(picture()), None, false),
            (
                Some(picture()),
                Some(picture()),
                Some("data:x".to_string()),
                true,
            ),
        ];
        for (wgc, print_window, cached, minimized) in scripts {
            let mock = Mock {
                wgc,
                print_window,
                cached,
                ..Default::default()
            };
            let _ = run_ladder(&mock, 1, 400, minimized, "k");
            assert_eq!(
                OPEN_SESSIONS.load(Ordering::Relaxed),
                0,
                "a capture session outlived the ladder for {:?}",
                mock.calls.borrow()
            );
        }
    }

    /// PA-23 scopes the rebuild to device loss. Anything else is about this
    /// capture rather than about the device, and throwing a working device away
    /// for one would only fail the same way with more work done first.
    #[test]
    fn only_device_loss_rebuilds_the_device() {
        use windows::Win32::Foundation::{E_INVALIDARG, E_OUTOFMEMORY};
        for lost in [DXGI_ERROR_DEVICE_REMOVED, DXGI_ERROR_DEVICE_RESET] {
            assert!(is_device_lost(&windows::core::Error::from_hresult(lost)));
        }
        for kept in [E_INVALIDARG, E_OUTOFMEMORY] {
            assert!(!is_device_lost(&windows::core::Error::from_hresult(kept)));
        }
    }

    /// Opt-in: needs a real window on a real desktop. Flux's own enumeration is
    /// not available here, so this drives the foreground window, whatever it is.
    #[test]
    #[ignore]
    fn captures_a_real_window_through_wgc() {
        use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
        assert!(
            wgc_supported(),
            "this desktop has no Windows.Graphics.Capture"
        );
        let hwnd = unsafe { GetForegroundWindow() };
        let frame = wgc_capture(hwnd, 400)
            .expect("WGC call failed")
            .expect("no frame inside the timeout");
        assert!(frame.width <= 400 && frame.width > 0);
        assert!(
            !is_blank(&frame.rgb),
            "the foreground window came back flat"
        );
        println!("captured {}x{} through WGC", frame.width, frame.height);
    }

    /// PA-24's acceptance against a real desktop: across a run of up to twenty
    /// real windows, no session is left open, so no window is left wearing a
    /// yellow border. The counter is the observable form of that.
    #[test]
    #[ignore]
    fn wgc_closes_every_session() {
        let _serialised = session_lock();
        assert!(
            wgc_supported(),
            "this desktop has no Windows.Graphics.Capture"
        );
        let windows = visible_windows();
        assert!(
            !windows.is_empty(),
            "no visible windows to capture on this desk"
        );
        assert_eq!(
            OPEN_SESSIONS.load(Ordering::Relaxed),
            0,
            "not a clean start"
        );

        for hwnd in windows.iter().take(20) {
            // The outcome does not matter — a protected window, one that
            // produces no frame inside the timeout, and one that closed
            // mid-run all have to leave the counter where they found it.
            let _ = wgc_capture(*hwnd, 200);
            assert_eq!(
                OPEN_SESSIONS.load(Ordering::Relaxed),
                0,
                "a capture session outlived its capture() call for {hwnd:?}"
            );
        }
        println!(
            "closed every session across {} windows",
            windows.len().min(20)
        );
    }

    /// The visible top-level windows, for the desktop tests. Flux's own
    /// enumeration is not reachable from here, and this needs no filtering
    /// beyond "there is something on screen to photograph".
    fn visible_windows() -> Vec<HWND> {
        use windows::core::BOOL;
        use windows::Win32::Foundation::LPARAM;
        use windows::Win32::UI::WindowsAndMessaging::{
            EnumWindows, GetWindowTextLengthW, IsWindowVisible,
        };

        unsafe extern "system" fn push(hwnd: HWND, lparam: LPARAM) -> BOOL {
            // SAFETY: `lparam` is the Vec this enumeration was started with.
            let out = unsafe { &mut *(lparam.0 as *mut Vec<HWND>) };
            // SAFETY: `hwnd` came straight from EnumWindows.
            unsafe {
                if IsWindowVisible(hwnd).as_bool()
                    && !IsIconic(hwnd).as_bool()
                    && GetWindowTextLengthW(hwnd) > 0
                {
                    out.push(hwnd);
                }
            }
            true.into()
        }

        let mut out: Vec<HWND> = Vec::new();
        // SAFETY: the callback only writes through the pointer given here,
        // which outlives the call.
        let _ = unsafe { EnumWindows(Some(push), LPARAM((&raw mut out) as isize)) };
        out
    }

    /// Opt-in: the whole command, ladder and all, against a real desktop.
    #[test]
    #[ignore]
    fn captures_a_real_window() {
        use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
        let hwnd = unsafe { GetForegroundWindow() };
        let url = capture(hwnd.0 as isize, 400)
            .expect("capture failed")
            .expect("foreground window produced no thumbnail at any tier");
        assert!(url.starts_with("data:image/jpeg;base64,"));
        // A real capture is not a handful of bytes.
        assert!(
            url.len() > 2000,
            "suspiciously small thumbnail: {} bytes",
            url.len()
        );
        println!("captured {} bytes of data URL", url.len());
    }
}
