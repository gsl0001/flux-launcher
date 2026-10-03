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
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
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
pub fn choose_formats(available: &[u32], ids: &FormatIds, cfg: &CaptureConfig) -> FetchPlan {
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
        // The switches are applied here rather than after the fetch, so a class
        // the user turned off is never read into process memory at all.
        files: (cfg.store_files && has(CF_HDROP)).then_some(CF_HDROP),
        image: if !cfg.store_images {
            None
        } else if has(CF_DIBV5) {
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
    exclude.iter().any(|e| e.trim().to_lowercase() == base)
}

/// What the user's configuration contributes to a capture.
#[derive(Clone, Debug)]
pub struct CaptureConfig {
    pub exclude: Vec<String>,
    /// 05, §4.4's "Store images" switch. Off means the plan never names a
    /// bitmap format, so PR-6's rule holds for it too: a class Flux will not
    /// keep is a class Flux does not fetch.
    pub store_images: bool,
    /// The same switch for file lists (`CF_HDROP`).
    pub store_files: bool,
}

impl Default for CaptureConfig {
    /// Both classes on, matching `FluxConfig`'s defaults — a hand-built config
    /// in a test must not quietly capture less than the shipped one.
    fn default() -> Self {
        Self {
            exclude: Vec::new(),
            store_images: true,
            store_files: true,
        }
    }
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
    cfg: &CaptureConfig,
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

    let plan = choose_formats(formats, ids, cfg);
    if plan.is_empty() {
        return Decision::Drop(DropReason::NoStorableFormat);
    }
    Decision::Store(plan)
}

// ---------------------------------------------------------------------------
// The capture
// ---------------------------------------------------------------------------

/// The sequence numbers one of Flux's own writes produced (CL-6).
///
/// A range rather than a number: `EmptyClipboard` and each `SetClipboardData`
/// may each bump the counter, so a multi-class paste lands somewhere above
/// `after` rather than exactly one past it.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SelfWrite {
    /// Exclusive: the number read immediately before the batch.
    pub after: u32,
    /// Inclusive: the number read immediately after it closed. Zero disarms
    /// the whole range, which is the state when Flux has written nothing.
    pub through: u32,
}

impl SelfWrite {
    pub fn covers(&self, seq: u32) -> bool {
        self.through != 0 && seq > self.after && seq <= self.through
    }
}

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
    expected_self_seq: Option<SelfWrite>,
) -> (CaptureResult, LockStats) {
    let mut stats = LockStats::default();

    // 1. Flux's own write (CL-6). Before the lock: the sequence number needs no
    //    clipboard open, and neither does the owner.
    if let Some(expected) = expected_self_seq {
        if expected.covers(f.sequence_number()) {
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
    for delay in OPEN_BACKOFF_MS
        .iter()
        .map(Some)
        .chain(std::iter::once(None))
    {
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

    let decision = decide(f, ids, &formats, cfg);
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
    /// One class, unless the watchdog says there is no time left.
    ///
    /// CL-4 skips a fetch that *would begin* past the ceiling rather than
    /// interrupting one in flight, because `GetClipboardData` on a
    /// delayed-render owner cannot be interrupted — the deadline is a decision
    /// about whether to start, and this is the one place it is made.
    fn fetch_unless_past(
        f: &mut dyn ClipboardFacade,
        clock: &dyn Clock,
        opened_at: u64,
        stats: &mut LockStats,
        format: Option<u32>,
    ) -> Option<Vec<u8>> {
        let format = format?;
        if clock.now_ms().saturating_sub(opened_at) >= HOLD_CEILING_MS {
            stats.deadline_hit = true;
            return None;
        }
        f.payload(format).ok()
    }

    let raw_text = fetch_unless_past(f, clock, opened_at, &mut stats, plan.text);
    let raw_rich = plan.rich.clone().and_then(|(kind, fmt)| {
        fetch_unless_past(f, clock, opened_at, &mut stats, Some(fmt)).map(|b| (kind, b))
    });
    let raw_files = fetch_unless_past(f, clock, opened_at, &mut stats, plan.files);
    let raw_image = plan.image.and_then(|fmt| {
        fetch_unless_past(f, clock, opened_at, &mut stats, Some(fmt)).map(|b| (fmt == CF_DIBV5, b))
    });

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
            cap.files = Some(
                files
                    .iter()
                    .map(|p| p.to_string_lossy().to_string())
                    .collect(),
            );
        }
    }
    if let Some((_v5, bytes)) = raw_image {
        cap.image_source_bytes = bytes.len() as u64;
        match dib_to_png(&bytes) {
            Ok(png) => cap.image_png = Some(png),
            Err(e) => tracing::warn!("flux: a clipboard image would not decode ({e}); skipping it"),
        }
    }

    if cap.is_empty() {
        return (CaptureResult::Dropped(DropReason::NoStorableFormat), stats);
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
        .as_chunks::<2>()
        .0
        .iter()
        .map(|c| u16::from_le_bytes(*c))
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
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u16::from_le_bytes(*c))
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
// Writing to the clipboard, without leaking the blocks (CL-18 step 1)
// ---------------------------------------------------------------------------

/// One allocated block on its way to the clipboard.
///
/// `free` takes the block by value and needs nothing else, which is what lets
/// `OwnedBlocks` clean up on drop without borrowing the writer.
pub trait ClipboardBlock: Clone {
    fn free(self);
}

/// The clipboard as a destination. Split out so the ownership dance below —
/// which is the whole point of this section — is testable without allocating
/// real global memory.
pub trait ClipboardWriter {
    type Block: ClipboardBlock;
    fn alloc(&mut self, bytes: &[u8]) -> Result<Self::Block, String>;
    fn open(&mut self) -> Result<(), String>;
    fn empty(&mut self) -> Result<(), String>;
    /// On `Ok` the clipboard owns the block and it must not be freed. On `Err`
    /// it is still ours.
    fn set(&mut self, format: u32, block: Self::Block) -> Result<(), String>;
    fn close(&mut self);
    /// The clipboard sequence number, read after the batch has closed.
    fn sequence_number(&self) -> u32;
}

/// The blocks this write still owns.
///
/// Windows takes ownership of a block only when `SetClipboardData` succeeds;
/// everything else — a failed allocation half way down the list, the
/// `OpenClipboard` race that is the common failure, a refused `SetClipboardData`
/// after two others were accepted — leaves the rest ours to free. Doing that on
/// drop rather than on each error path means a future early return cannot
/// reintroduce the leak, and a panic does not either.
struct OwnedBlocks<B: ClipboardBlock> {
    blocks: std::collections::VecDeque<(u32, B)>,
}

impl<B: ClipboardBlock> OwnedBlocks<B> {
    fn new() -> Self {
        OwnedBlocks {
            blocks: std::collections::VecDeque::new(),
        }
    }

    fn push(&mut self, format: u32, block: B) {
        self.blocks.push_back((format, block));
    }

    fn first(&self) -> Option<(u32, B)> {
        self.blocks.front().cloned()
    }

    /// The clipboard took it: stop tracking it, and do not free it.
    fn transferred(&mut self) {
        self.blocks.pop_front();
    }
}

impl<B: ClipboardBlock> Drop for OwnedBlocks<B> {
    fn drop(&mut self) {
        for (_, block) in self.blocks.drain(..) {
            block.free();
        }
    }
}

/// Puts every class of an item back on the clipboard in one batch, and returns
/// the sequence number the batch produced.
pub fn write_with<W: ClipboardWriter>(w: &mut W, items: &[(u32, Vec<u8>)]) -> Result<u32, String> {
    let mut owned = OwnedBlocks::new();
    for (format, bytes) in items {
        owned.push(*format, w.alloc(bytes)?);
    }

    w.open()?;
    // From here the clipboard is open, so every exit closes it. `OwnedBlocks`
    // frees whatever the clipboard did not take, whichever way we leave.
    let result: Result<(), String> = (|| {
        w.empty()?;
        while let Some((format, block)) = owned.first() {
            w.set(format, block)?;
            owned.transferred();
        }
        Ok(())
    })();
    w.close();
    result?;
    Ok(w.sequence_number())
}

// ---------------------------------------------------------------------------
// The listener's lifecycle (CL-1, CL-9)
// ---------------------------------------------------------------------------

/// The parts of running a clipboard listener that touch the operating system.
/// Behind a trait so the start/stop state machine — which the Settings switch
/// can drive as fast as a person can double-click — is testable.
pub trait ListenerHost: Send + Sync + 'static {
    /// Create the message-only window and register it. Returns its handle.
    fn create(&self) -> Result<isize, String>;
    /// Pump messages until `post_stop` arrives.
    fn pump(&self, hwnd: isize);
    /// Ask a running pump to return.
    fn post_stop(&self, hwnd: isize);
    /// Unregister and destroy.
    fn destroy(&self, hwnd: isize);
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Phase {
    Idle,
    /// A thread is up but has not created its window yet.
    Starting,
    /// A stop arrived while it was starting: tear down as soon as it exists.
    StopBeforeStart,
    Running(isize),
    /// A stop has been posted and we are waiting for the thread to end.
    Stopping,
}

/// Owns the one listener thread, and the only path to starting or stopping it.
///
/// Two races made this necessary, both reachable by toggling the Settings
/// switch quickly. **Stop before start:** the stop path used to read the
/// window handle from an atomic the thread had not written yet, post nothing,
/// and leave the window, the format-listener registration and the thread alive
/// — so the next "on" made a second listener, and every copy was captured
/// twice while the two fought over `OpenClipboard`. **Clobber on exit:** the
/// dying thread cleared that atomic unconditionally, so if a new thread had
/// already stored its own handle, the old one erased it and the new listener
/// became unstoppable. A phase machine plus joining the thread on stop removes
/// both: a stop either reaches a window that exists or latches for the one
/// about to, and a thread only ever clears its own handle.
pub struct ListenerControl<H: ListenerHost> {
    host: H,
    phase: Mutex<Phase>,
    changed: std::sync::Condvar,
    join: Mutex<Option<std::thread::JoinHandle<()>>>,
}

impl<H: ListenerHost> ListenerControl<H> {
    pub fn new(host: H) -> Self {
        ListenerControl {
            host,
            phase: Mutex::new(Phase::Idle),
            changed: std::sync::Condvar::new(),
            join: Mutex::new(None),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Phase> {
        self.phase.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The listener's window, or 0 when there is not one. Used as
    /// `OpenClipboard`'s owner argument, which accepts null.
    pub fn hwnd(&self) -> isize {
        match *self.lock() {
            Phase::Running(hwnd) => hwnd,
            _ => 0,
        }
    }

    /// Whether a listener is up right now — as opposed to `ENABLED`, which is
    /// what the user asked for. Used by the lifecycle tests, and the honest
    /// answer for any future diagnostics row.
    #[allow(dead_code)]
    pub fn is_running(&self) -> bool {
        matches!(*self.lock(), Phase::Running(_))
    }

    /// Blocks until the listener has finished coming up or going down.
    ///
    /// `start` deliberately does not wait — the Settings switch should not
    /// block a UI thread on `CreateWindowExW`, and a listener that is live a
    /// millisecond later is invisible. Anything that wants to *assert* the
    /// state, though, has to wait for it, and that includes the tests that
    /// exist because this used to race.
    #[allow(dead_code)]
    pub fn wait_settled(&self) {
        let mut phase = self.lock();
        while matches!(
            *phase,
            Phase::Starting | Phase::StopBeforeStart | Phase::Stopping
        ) {
            phase = self.changed.wait(phase).unwrap_or_else(|e| e.into_inner());
        }
    }

    /// Starts a listener unless one is already up or on its way up. Returns
    /// whether a thread was spawned.
    pub fn start(&'static self) -> bool {
        {
            let mut phase = self.lock();
            if *phase != Phase::Idle {
                return false;
            }
            *phase = Phase::Starting;
        }
        // The previous thread has already finished (stop joins it), so this
        // only reaps the handle of a listener that ended on its own.
        let mut join = self.join.lock().unwrap_or_else(|e| e.into_inner());
        *join = Some(std::thread::spawn(move || self.run()));
        true
    }

    fn run(&'static self) {
        let hwnd = match self.host.create() {
            Ok(hwnd) => hwnd,
            Err(e) => {
                tracing::warn!("flux: could not start the clipboard listener: {e}");
                self.finish(None);
                return;
            }
        };

        {
            let mut phase = self.lock();
            if *phase == Phase::StopBeforeStart {
                // Somebody switched capture off while this thread was still
                // creating its window. Tear down here — this is the only place
                // that can, and leaving it up is the orphan the old code left.
                drop(phase);
                self.host.destroy(hwnd);
                self.finish(Some(hwnd));
                return;
            }
            *phase = Phase::Running(hwnd);
            self.changed.notify_all();
        }

        self.host.pump(hwnd);
        self.host.destroy(hwnd);
        self.finish(Some(hwnd));
    }

    /// Back to idle — but only if the phase still describes *this* thread.
    fn finish(&self, mine: Option<isize>) {
        let mut phase = self.lock();
        if let (Phase::Running(current), Some(mine)) = (*phase, mine) {
            if current != mine {
                return;
            }
        }
        *phase = Phase::Idle;
        self.changed.notify_all();
    }

    /// Stops the listener and waits for its thread to be gone. Safe to call
    /// when nothing is running, and safe to call while one is still starting.
    pub fn stop(&self) {
        let running = {
            let mut phase = self.lock();
            match *phase {
                Phase::Idle => return,
                Phase::Starting => {
                    *phase = Phase::StopBeforeStart;
                    None
                }
                Phase::StopBeforeStart | Phase::Stopping => None,
                Phase::Running(hwnd) => {
                    *phase = Phase::Stopping;
                    Some(hwnd)
                }
            }
        };

        if let Some(hwnd) = running {
            self.host.post_stop(hwnd);
        } else {
            // Starting: wait for the window to exist so the tear-down above
            // can run, or for the thread to give up.
            let mut phase = self.lock();
            while matches!(*phase, Phase::Starting | Phase::StopBeforeStart) {
                phase = self.changed.wait(phase).unwrap_or_else(|e| e.into_inner());
            }
            if let Phase::Running(hwnd) = *phase {
                *phase = Phase::Stopping;
                drop(phase);
                self.host.post_stop(hwnd);
            }
        }

        let handle = self.join.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(handle) = handle {
            let _ = handle.join();
        }
        *self.lock() = Phase::Idle;
    }
}

// ---------------------------------------------------------------------------
// The Windows side
// ---------------------------------------------------------------------------

#[cfg(windows)]
mod win {
    use super::*;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{
        CloseHandle, GlobalFree, HANDLE, HGLOBAL, HWND, LPARAM, LRESULT, WPARAM,
    };
    use windows::Win32::System::DataExchange::{
        AddClipboardFormatListener, CloseClipboard, EmptyClipboard, EnumClipboardFormats,
        GetClipboardData, GetClipboardOwner, GetClipboardSequenceNumber, OpenClipboard,
        RegisterClipboardFormatW, RemoveClipboardFormatListener, SetClipboardData,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::System::Memory::{
        GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE,
    };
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

        /// The bytes behind a clipboard handle.
        ///
        /// SAFETY: the caller must hold the clipboard open — every call site
        /// is between this facade's `open` and `close`, so the handle cannot
        /// be freed under us. The handle is treated as an `HGLOBAL`, which is
        /// only true for the formats this file fetches: `CF_UNICODETEXT`,
        /// `CF_HDROP`, `CF_DIB`, `CF_DIBV5`, the two rich formats and the
        /// marker DWORDs are all memory blocks. `CF_BITMAP` is an `HBITMAP`
        /// and reading it this way would be a type confusion, which is why
        /// `choose_formats` can never select it (CL-2) and why that rule has
        /// a test of its own. `GlobalLock` pins the block for the copy and
        /// `GlobalUnlock` releases it before returning; the slice never
        /// outlives the lock.
        fn bytes(&self, format: u32) -> Result<Vec<u8>, String> {
            unsafe {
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
    }

    impl ClipboardFacade for WinClipboard {
        fn sequence_number(&self) -> u32 {
            // SAFETY: no arguments, no handles, and it needs no clipboard
            // lock — the one clipboard call that is simply a read of a
            // session-global counter.
            unsafe { GetClipboardSequenceNumber() }
        }

        fn owner_exe(&self) -> Option<String> {
            // SAFETY: `GetClipboardOwner` needs no lock and may return null,
            // which `.ok()?` turns into None. The process handle from
            // `OpenProcess` is closed on every path out, including the one
            // where the name query fails. `buf` is 32,768 wide characters —
            // the long-path ceiling — and `len` is both its capacity going in
            // and the written length coming back, so the slice is in bounds.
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
            // SAFETY: the buffer is one wide character longer than the length
            // Windows just reported, which is what `GetWindowTextW` needs for
            // its terminator; it returns how much it wrote, and that is what
            // is read back. A window that dies between the two calls returns
            // 0 rather than writing anywhere.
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
            // SAFETY: `wide` returns a NUL-terminated buffer that outlives the
            // call — a temporary lives to the end of the statement it is
            // created in, and the call is that statement. Windows copies the
            // name; the id it returns is stable for the session.
            let name = wide(name);
            unsafe { RegisterClipboardFormatW(PCWSTR(name.as_ptr())) }
        }

        fn open(&mut self) -> Result<(), String> {
            // SAFETY: `hwnd` is this process's message-only window, or null
            // when no listener is up, and `OpenClipboard` documents null as
            // "the current task". Failure leaves `open` false, so `close`
            // will not close a clipboard this facade never took.
            unsafe {
                OpenClipboard(Some(self.hwnd)).map_err(|e| format!("{e}"))?;
            }
            self.open = true;
            Ok(())
        }

        fn close(&mut self) {
            if self.open {
                // SAFETY: guarded by `self.open`, so this closes exactly the
                // clipboard this facade opened, exactly once. `Drop` calls it
                // too, which is what closes the lock on an early return.
                unsafe {
                    let _ = CloseClipboard();
                }
                self.open = false;
            }
        }

        fn formats(&mut self) -> Vec<u32> {
            let mut out = Vec::new();
            let mut current = 0u32;
            // SAFETY: enumeration requires the clipboard open, which the
            // caller holds. `EnumClipboardFormats` renders nothing — it walks
            // the advertised list — and returns 0 to end it. The 256 ceiling
            // stops a misbehaving owner spinning this loop forever.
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
            super::marker_from_bytes(&self.bytes(format)?)
        }

        fn payload(&mut self, format: u32) -> Result<Vec<u8>, String> {
            self.bytes(format)
        }
    }

    impl Drop for WinClipboard {
        fn drop(&mut self) {
            self.close();
        }
    }

    /// The listener window's handle, for `OpenClipboard`'s owner argument and
    /// for the stop message. Zero when no listener is installed.
    /// SAFETY: this is a window procedure, so Windows calls it directly with
    /// whatever message arrives on the listener thread. It must be `unsafe
    /// extern "system"` to have the signature Windows expects; the body itself
    /// touches no raw pointers, and the `catch_unwind` below is what keeps a
    /// panic from unwinding across the foreign frame, which would be undefined
    /// behaviour. `hwnd` is this window's own handle, passed back to
    /// `DefWindowProcW` unchanged.
    unsafe extern "system" fn wndproc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_CLIPBOARDUPDATE => {
                super::UPDATES.fetch_add(1, Ordering::Relaxed);
                // A panic must not cross back into Windows: unwinding through
                // a foreign frame is undefined behaviour and aborts the whole
                // app, which would turn one bad clipboard payload into a lost
                // launcher. A capture that panics costs that one capture.
                let caught =
                    std::panic::catch_unwind(|| super::on_clipboard_update(hwnd.0 as isize));
                if caught.is_err() {
                    tracing::warn!("flux: a clipboard capture panicked; the item was dropped");
                }
                LRESULT(0)
            }
            WM_FLUX_STOP => {
                // SAFETY: called on the listener thread, which is the thread
                // whose message loop this ends.
                unsafe { PostQuitMessage(0) };
                LRESULT(0)
            }
            // SAFETY: the default handler, given back exactly the arguments
            // Windows passed in.
            _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
        }
    }

    /// CL-1's message-only window, as the lifecycle machine's host.
    pub struct WinHost;

    impl ListenerHost for WinHost {
        fn create(&self) -> Result<isize, String> {
            let class = wide("FluxClipboardListener");
            let title = wide("Flux clipboard");
            // SAFETY: `class` and `title` outlive both calls that borrow them.
            // The class registration is idempotent — a second one fails and is
            // ignored, and the class lives as long as the process. The window
            // is created under `HWND_MESSAGE`, so it never paints and never
            // appears anywhere; on failure nothing has been allocated to undo.
            unsafe {
                let instance = GetModuleHandleW(None).unwrap_or_default();
                let wc = WNDCLASSW {
                    lpfnWndProc: Some(wndproc),
                    hInstance: instance.into(),
                    lpszClassName: PCWSTR(class.as_ptr()),
                    ..Default::default()
                };
                RegisterClassW(&wc);

                let hwnd = CreateWindowExW(
                    WINDOW_EX_STYLE(0),
                    PCWSTR(class.as_ptr()),
                    PCWSTR(title.as_ptr()),
                    WINDOW_STYLE(0),
                    0,
                    0,
                    0,
                    0,
                    Some(HWND_MESSAGE),
                    None,
                    Some(instance.into()),
                    None,
                )
                .map_err(|e| format!("could not create the listener window: {e}"))?;

                AddClipboardFormatListener(hwnd).map_err(|e| {
                    // The window exists but is listening to nothing, so it is
                    // this function's to destroy rather than the caller's.
                    let _ = DestroyWindow(hwnd);
                    format!("could not listen to the clipboard: {e}")
                })?;
                Ok(hwnd.0 as isize)
            }
        }

        fn pump(&self, _hwnd: isize) {
            let mut msg = MSG::default();
            // SAFETY: runs on the thread that created the window, which is
            // what `GetMessageW` requires. It returns false only on WM_QUIT,
            // which `wndproc` posts when the stop message arrives.
            unsafe {
                while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            }
        }

        fn post_stop(&self, hwnd: isize) {
            // SAFETY: `PostMessageW` is safe to call from any thread; the
            // handle comes from the phase machine, which only reports a window
            // that has been created and not yet destroyed.
            unsafe {
                let _ = PostMessageW(
                    Some(HWND(hwnd as *mut _)),
                    WM_FLUX_STOP,
                    WPARAM(0),
                    LPARAM(0),
                );
            }
        }

        fn destroy(&self, hwnd: isize) {
            // SAFETY: runs on the creating thread after its loop has ended, so
            // no message can arrive between these two calls. Unregistering
            // first means the window is not listening while it is torn down.
            unsafe {
                let hwnd = HWND(hwnd as *mut _);
                let _ = RemoveClipboardFormatListener(hwnd);
                let _ = DestroyWindow(hwnd);
            }
        }
    }

    pub fn facade_for(hwnd: isize) -> WinClipboard {
        WinClipboard::new(HWND(hwnd as *mut _))
    }

    pub fn sequence_number() -> u32 {
        // SAFETY: a parameterless read of a session counter; needs no lock.
        unsafe { GetClipboardSequenceNumber() }
    }

    /// One global memory block, ours until the clipboard takes it.
    #[derive(Clone)]
    pub struct GlobalBlock(HGLOBAL);

    // SAFETY: an HGLOBAL is a process-wide handle rather than a thread-affine
    // one, so moving it from the command thread that allocates to the guard
    // that frees is sound.
    unsafe impl Send for GlobalBlock {}

    impl ClipboardBlock for GlobalBlock {
        fn free(self) {
            // SAFETY: only ever called on a block the clipboard did *not*
            // take. `OwnedBlocks` frees each handle once and drops a
            // transferred one from its list before this could reach it —
            // freeing a block Windows owns would corrupt the clipboard.
            unsafe {
                let _ = GlobalFree(Some(self.0));
            }
        }
    }

    /// The real clipboard as a write destination (CL-18 step 1). Every block is
    /// allocated before the clipboard is opened, so the lock is held only for
    /// the `SetClipboardData` calls.
    pub struct WinWriter {
        hwnd: HWND,
        open: bool,
    }

    impl WinWriter {
        pub fn new(hwnd: isize) -> Self {
            WinWriter {
                hwnd: HWND(hwnd as *mut _),
                open: false,
            }
        }
    }

    impl ClipboardWriter for WinWriter {
        type Block = GlobalBlock;

        fn alloc(&mut self, bytes: &[u8]) -> Result<GlobalBlock, String> {
            // SAFETY: `GMEM_MOVEABLE` is what `SetClipboardData` requires. The
            // copy writes exactly as many bytes as were allocated, from a Rust
            // slice into fresh global memory, so the two cannot overlap. Both
            // early returns free the block: nothing else knows about it yet.
            unsafe {
                let global = GlobalAlloc(GMEM_MOVEABLE, bytes.len())
                    .map_err(|e| format!("could not allocate for the clipboard: {e}"))?;
                let ptr = GlobalLock(global);
                if ptr.is_null() {
                    let _ = GlobalFree(Some(global));
                    return Err("could not lock the clipboard memory".into());
                }
                std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr as *mut u8, bytes.len());
                let _ = GlobalUnlock(global);
                Ok(GlobalBlock(global))
            }
        }

        fn open(&mut self) -> Result<(), String> {
            // SAFETY: as for the reader — a null hwnd means the current task.
            // This is the call that loses the common race with another app,
            // and the caller's guard frees every block when it does.
            unsafe {
                OpenClipboard(Some(self.hwnd))
                    .map_err(|e| format!("could not take the clipboard: {e}"))?;
            }
            self.open = true;
            Ok(())
        }

        fn empty(&mut self) -> Result<(), String> {
            // SAFETY: requires the clipboard open, which `open` has just done.
            // It frees what the previous owner left, never anything of ours.
            unsafe { EmptyClipboard().map_err(|e| format!("{e}")) }
        }

        fn set(&mut self, format: u32, block: GlobalBlock) -> Result<(), String> {
            // SAFETY: requires the clipboard open and owned, which `empty` has
            // just established. On success Windows owns the block and we must
            // never free it — the caller stops tracking it before the next
            // iteration. On failure it is still ours, and the guard frees it.
            unsafe {
                SetClipboardData(format, Some(HANDLE(block.0 .0)))
                    .map(|_| ())
                    .map_err(|e| format!("could not set the clipboard: {e}"))
            }
        }

        fn close(&mut self) {
            if self.open {
                // SAFETY: guarded, so exactly one close per successful open.
                unsafe {
                    let _ = CloseClipboard();
                }
                self.open = false;
            }
        }

        fn sequence_number(&self) -> u32 {
            sequence_number()
        }
    }

    /// CL-20: **read-only**. Flux never changes Windows' own clipboard history
    /// setting; altering a system setting on the user's behalf is out of
    /// bounds. `.github/workflows/ci.yml` fails the build if the key's name
    /// appears anywhere in `src-tauri/src` outside this one reader.
    pub fn windows_history_enabled() -> Option<bool> {
        use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
        let key = wide("Software\\Microsoft\\Clipboard");
        let name = wide("EnableClipboardHistory");
        // SAFETY: both wide strings outlive the call. `RRF_RT_REG_DWORD` makes
        // Windows refuse anything that is not a DWORD, and `size` says the
        // destination is four bytes, so it cannot write past `value`. A missing
        // key, a missing value or a wrong type all come back as an error, which
        // reads as "cannot tell" rather than as a default.
        unsafe {
            let mut value = 0u32;
            let mut size = 4u32;
            let read = RegGetValueW(
                HKEY_CURRENT_USER,
                PCWSTR(key.as_ptr()),
                PCWSTR(name.as_ptr()),
                RRF_RT_REG_DWORD,
                None,
                Some(&mut value as *mut u32 as *mut _),
                Some(&mut size),
            );
            read.is_ok().then_some(value == 1)
        }
    }
}

// ---------------------------------------------------------------------------
// The subsystem
// ---------------------------------------------------------------------------

static APP: OnceLock<AppHandle> = OnceLock::new();
static STORE: OnceLock<Mutex<Store>> = OnceLock::new();
static FLUSHER: OnceLock<Arc<store::Flusher>> = OnceLock::new();
/// CL-12's hourly prune, and the handle `shutdown` stops it with.
static PRUNER: OnceLock<Arc<store::Pruner>> = OnceLock::new();
/// The prune thread itself, so `shutdown` can wait for it the way it waits for
/// the listener rather than racing a prune that is already under way.
static PRUNE_THREAD: Mutex<Option<std::thread::JoinHandle<()>>> = Mutex::new(None);
static EXCLUDE: Mutex<Vec<String>> = Mutex::new(Vec::new());
/// 05, §4.4's two class switches, read on the listener thread.
///
/// Atomics beside `EXCLUDE` rather than a second config read per copy: the
/// listener runs inside `WM_CLIPBOARDUPDATE`, which holds the desktop's
/// clipboard lock, and PR-6's bound on that hold is not the place to open a
/// file. Seeded at start-up and rewritten by the Settings command.
static STORE_IMAGES: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);
static STORE_FILES: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);
static IDS: Mutex<Option<FormatIds>> = Mutex::new(None);
/// CL-6, as a range rather than a single number.
///
/// One write is `EmptyClipboard` plus up to four `SetClipboardData` calls, and
/// Windows may bump the sequence number on more than one of them, so predicting
/// `seq + 1` was wrong for every multi-class paste — the update came back with a
/// larger number, did not match, and Flux recorded its own write.
///
/// `FROM` is the number read immediately before the batch (exclusive) and `TO`
/// the one read immediately after `CloseClipboard` (inclusive). Between the two
/// reads `TO` holds an upper bound, because the update can be delivered before
/// the writing thread gets to store the real one; over-covering that window
/// errs towards dropping a capture, which is the safe direction.
static SELF_SEQ_FROM: AtomicU32 = AtomicU32::new(0);
static SELF_SEQ_TO: AtomicU32 = AtomicU32::new(0);
static ENABLED: AtomicBool = AtomicBool::new(false);
/// How many `WM_CLIPBOARDUPDATE` messages the handler has seen — CL-1's
/// acceptance counts these.
static UPDATES: AtomicU64 = AtomicU64::new(0);
/// CL-12's "full because everything is pinned" strip is once per session.
static PIN_FULL_TOLD: AtomicBool = AtomicBool::new(false);

/// The one listener, and the only way to start or stop it.
#[cfg(windows)]
static LISTENER: OnceLock<ListenerControl<win::WinHost>> = OnceLock::new();

#[cfg(windows)]
fn listener() -> &'static ListenerControl<win::WinHost> {
    LISTENER.get_or_init(|| ListenerControl::new(win::WinHost))
}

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
    let mut opened = Store::open(&dir, cfg.clipboard_budget_bytes, cfg.clipboard_max_age_days);
    opened.set_max_items(cfg.clipboard_max_items);
    let recovered = opened.recovered;
    let _ = STORE.set(Mutex::new(opened));

    *EXCLUDE.lock().unwrap_or_else(|e| e.into_inner()) = cfg.clipboard_exclude.clone();
    apply_classes(&cfg);

    let flusher = Arc::new(store::Flusher::new());
    let _ = FLUSHER.set(flusher.clone());

    // PA-43's debounce: a burst of copies is one rewrite of the sealed index.
    // The loop ends on the shutdown nudge, having written one last time.
    std::thread::spawn(move || loop {
        let why = flusher.wait(DEBOUNCE_MS);
        let _ = with_store(|s| {
            if let Err(e) = s.flush() {
                tracing::warn!("flux: could not write the clipboard store: {e}");
            }
        });
        if why == store::Flush::Stopping {
            return;
        }
    });

    // CL-12's optional age policy, hourly, and endable: the interval is a
    // condvar wait rather than a sleep so `shutdown` can bring the thread down
    // with the rest of the subsystem.
    let pruner = Arc::new(store::Pruner::new());
    let _ = PRUNER.set(pruner.clone());
    let pruning = std::thread::spawn(move || {
        prune_loop(
            &pruner,
            std::time::Duration::from_secs(PRUNE_INTERVAL_SECS),
            || {
                let _ = with_store(|s| {
                    s.prune_by_age();
                    let _ = s.flush();
                });
            },
        )
    });
    *PRUNE_THREAD.lock().unwrap_or_else(|e| e.into_inner()) = Some(pruning);

    if let Some(recovery) = recovered {
        // Through `notices` rather than `clipboard://notice`: this runs inside
        // `setup()`, before the webview exists, so an emit here reaches nobody
        // at all. `enqueue` rather than `raise` because the tray does not exist
        // yet either — the tooltip half has nothing to write to at this point,
        // which is the case `enqueue` documents — so the red strip on the first
        // showing is the surface this notice gets.
        crate::notices::enqueue(recovery_message(recovery));
    }

    if cfg.clipboard_enabled {
        install_listener();
    }
    Ok(())
}

/// CL-12's prune thread, with the prune itself as an argument so the loop and
/// the shutdown handshake have a test that needs no store.
fn prune_loop(pruner: &store::Pruner, interval: std::time::Duration, mut prune: impl FnMut()) {
    loop {
        if pruner.wait(interval) == store::Prune::Stopping {
            return;
        }
        prune();
    }
}

/// Waits for the prune thread, the way `remove_listener` waits for the
/// listener's.
///
/// Bounded: the thread is parked on the pruner's condvar, which `stop` has
/// already woken and which answers `Stopping` from then on, so what is waited
/// for is at most the one prune pass that was already under way.
fn join_pruner() {
    let handle = PRUNE_THREAD
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take();
    if let Some(handle) = handle {
        let _ = handle.join();
    }
}

/// Everything the clipboard subsystem has to do before the process ends.
///
/// Called from `lib.rs`'s exit handler. Without it the debounced index write
/// was simply lost on quit: up to five seconds of copies, and — worse — a
/// delete or a pin made in that window came back on the next start, which
/// reads as Flux ignoring the user. The listener is stopped first (and joined),
/// so nothing captures into a store that is about to be written.
pub fn shutdown() {
    remove_listener();
    // Before the final flush, and joined rather than merely signalled: a prune
    // already under way would otherwise mark the store dirty again after the
    // flush, with nobody left to write it.
    if let Some(pruner) = PRUNER.get() {
        pruner.stop();
    }
    join_pruner();
    if let Some(flusher) = FLUSHER.get() {
        // Wakes the writer thread out of its debounce so it writes now.
        flusher.stop();
    }
    // Belt and braces: the writer may already have exited, or never started, so
    // the last write happens here too. `flush` is a no-op when nothing changed.
    let _ = with_store(|s| {
        if let Err(e) = s.flush() {
            tracing::warn!("flux: could not write the clipboard store on the way out: {e}");
        }
    });
}

/// Read-modify-write of one config field, the way `widgets.rs` does it: the
/// whole file is never written from a value the caller has been holding, so a
/// clipboard setting cannot silently revert someone's pins.
fn update_config(
    app: &AppHandle,
    edit: impl FnOnce(&mut crate::config::FluxConfig),
) -> Result<(), String> {
    let path = crate::config::config_path(app)?;
    let mut cfg = crate::config::load(&path)?;
    edit(&mut cfg);
    crate::config::save(&path, &cfg)
}

fn notify(app: &AppHandle, message: &str) {
    let _ = app.emit("clipboard://notice", message.to_string());
}

/// The sentence a recovery gets, verbatim from section 04. Pure, so the wording
/// the user reads is the wording a test asserts.
pub fn recovery_message(recovery: store::Recovery) -> &'static str {
    match recovery {
        store::Recovery::Undecryptable => {
            "Flux could not decrypt its clipboard history on this machine; it has been cleared."
        }
        store::Recovery::Unreadable => {
            "Flux could not read its clipboard history; a copy has been kept."
        }
    }
}

fn install_listener() {
    ENABLED.store(true, Ordering::SeqCst);
    #[cfg(windows)]
    listener().start();
}

/// Stops the listener and waits for its thread. Blocking is the point: it is
/// what makes "off then on again" impossible to turn into two listeners, and
/// what lets the caller be sure nothing will capture after this returns.
fn remove_listener() {
    ENABLED.store(false, Ordering::SeqCst);
    #[cfg(windows)]
    listener().stop();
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
        store_images: STORE_IMAGES.load(Ordering::SeqCst),
        store_files: STORE_FILES.load(Ordering::SeqCst),
    };
    let expected = SelfWrite {
        after: SELF_SEQ_FROM.load(Ordering::SeqCst),
        through: SELF_SEQ_TO.load(Ordering::SeqCst),
    };

    let clock = RealClock::new();
    let (result, stats) = capture_with(&mut facade, &clock, &ids, &cfg, Some(expected));

    if matches!(result, CaptureResult::Dropped(DropReason::SelfWrite)) {
        // The write has been accounted for; a later copy with the same number
        // cannot happen, and leaving the range armed would swallow a real one.
        SELF_SEQ_TO.store(0, Ordering::SeqCst);
        SELF_SEQ_FROM.store(0, Ordering::SeqCst);
    }
    if stats.over_ceiling {
        tracing::warn!(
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
                    tracing::warn!("flux: could not keep a clipboard item: {e}");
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
    // Read the registry *before* taking the store lock: a hung registry call
    // would otherwise block every capture and every keystroke in the clipboard
    // view behind it.
    let windows_history = windows_history();
    with_store(|s| ClipStatus {
        enabled: ENABLED.load(Ordering::SeqCst),
        items: s.len(),
        pinned: s.items().iter().filter(|i| i.pinned).count(),
        used_bytes: s.used_bytes(),
        pinned_bytes: s.pinned_bytes(),
        budget_bytes: s.budget_bytes(),
        updates: UPDATES.load(Ordering::Relaxed),
        counters: s.counters.clone(),
        windows_history,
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
pub fn clipboard_list(
    query: Option<String>,
    limit: Option<usize>,
    // PA-33: clipboard mode types into the same field as everything else.
    generation: Option<u64>,
) -> Result<Vec<ClipRow>, String> {
    let search = crate::search_gen::Search::begin(generation);
    search.bail_if_stale()?;
    let query = query.unwrap_or_default();
    let limit = limit.unwrap_or(200).min(1000);
    with_store(|s| store::search(s, &query, limit))
}

#[tauri::command(async)]
pub fn clipboard_get(id: String) -> Result<ClipContent, String> {
    with_store(|s| store::content(s, &id))?
}

/// CL-17's Quick Look read. `clipboard_get` is the paste path's and hands back
/// the whole payload; this hands back what a pane can draw, which is what the
/// selection moving through a list can afford to ask for on every move.
#[tauri::command(async)]
pub fn clipboard_preview(id: String) -> Result<store::ClipPreview, String> {
    with_store(|s| store::preview(s, &id))?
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

/// What one retention setting should become: unchanged unless the caller said
/// otherwise.
///
/// Absent used to mean "set it to nothing", so a Settings page saving only the
/// byte budget silently deleted the user's age policy. Clearing it is now a
/// thing the caller has to ask for.
pub fn resolve_max_age(current: Option<u32>, requested: Option<u32>, clear: bool) -> Option<u32> {
    match (requested, clear) {
        (Some(days), _) => Some(days),
        (None, true) => None,
        (None, false) => current,
    }
}

/// CL-11/CL-12's byte budget and optional age limit, from Settings. Each field
/// is left alone unless it is named; `clear_max_age` is how "until I delete it"
/// is chosen, since that is `None` and `None` also means "not saying".
#[tauri::command(async)]
pub fn clipboard_set_retention(
    app: AppHandle,
    budget_bytes: Option<u64>,
    max_age_days: Option<u32>,
    clear_max_age: Option<bool>,
    max_items: Option<usize>,
) -> Result<(), String> {
    let clear = clear_max_age.unwrap_or(false);
    let mut resolved = None;
    let mut resolved_items = None;
    update_config(&app, |cfg| {
        if let Some(b) = budget_bytes {
            cfg.clipboard_budget_bytes = b;
        }
        // ST-4 §4.4: clamped rather than refused, and clamped to the same pair
        // `sanitize` uses so a value typed here and a value hand-edited into
        // the file end up at the same place.
        if let Some(n) = max_items {
            cfg.clipboard_max_items = n.clamp(crate::config::CLIPBOARD_MIN_ITEMS, store::MAX_ITEMS);
            resolved_items = Some(cfg.clipboard_max_items);
        }
        cfg.clipboard_max_age_days =
            resolve_max_age(cfg.clipboard_max_age_days, max_age_days, clear);
        resolved = cfg.clipboard_max_age_days;
    })?;
    with_store(|s| {
        if let Some(b) = budget_bytes {
            s.set_budget(b);
        }
        if let Some(n) = resolved_items {
            s.set_max_items(n);
        }
        s.set_max_age_days(resolved);
        s.flush()
    })?
}

/// 05, §4.4's "Store images" and "Store file lists" switches.
///
/// Its own command rather than a plain config write, for the reason every
/// control on that page has one: the listener holds its own copy so it does not
/// read the config inside the clipboard lock, and a config write alone would
/// leave that copy saying the opposite until the next start-up.
#[tauri::command(async)]
pub fn clipboard_set_classes(
    app: AppHandle,
    store_images: Option<bool>,
    store_files: Option<bool>,
) -> Result<(), String> {
    update_config(&app, |cfg| {
        if let Some(v) = store_images {
            cfg.clipboard_store_images = v;
        }
        if let Some(v) = store_files {
            cfg.clipboard_store_files = v;
        }
        apply_classes(cfg);
    })
}

/// Hands the listener its own copy of the two class switches.
///
/// Shared by `clipboard_set_classes`, start-up and PR-3's reset, so a config
/// that changed underneath the process — a wipe writes a whole fresh one —
/// cannot leave the listener capturing a class the file says is off.
pub fn apply_classes(cfg: &crate::config::FluxConfig) {
    STORE_IMAGES.store(cfg.clipboard_store_images, Ordering::SeqCst);
    STORE_FILES.store(cfg.clipboard_store_files, Ordering::SeqCst);
}

/// PR-3's half of the wipe: the store closes itself before the folder goes.
///
/// A named function rather than `clipboard_set_capture(false, true)` because a
/// wipe must not also turn capture off — PR-3 leaves Flux running on defaults,
/// and the default that matters here is whatever the user chose.
pub fn clipboard_destroy() -> Result<(), String> {
    with_store(|s| s.destroy())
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
    let text = content
        .text
        .clone()
        .or_else(|| content.files.as_ref().map(|f| f.join("\r\n")));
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
    let mut facade = win::facade_for(listener().hwnd());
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
    let mut facade = win::facade_for(listener().hwnd());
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
    let mut facade = win::facade_for(listener().hwnd());
    if facade.open().is_err() {
        return false;
    }
    let formats = facade.formats();
    facade.close();
    // Only text and the formats Windows synthesises from it. HTML, RTF or an
    // image beside the text would be lost, because the restore puts back only
    // `CF_UNICODETEXT`.
    const CF_TEXT: u32 = 1;
    const CF_OEMTEXT: u32 = 7;
    const CF_LOCALE: u32 = 16;
    formats
        .iter()
        .all(|f| matches!(*f, CF_TEXT | CF_OEMTEXT | CF_UNICODETEXT | CF_LOCALE))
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
    let mut cached = IDS.lock().unwrap_or_else(|e| e.into_inner());
    // The listener fills this on the first clipboard update, which never comes
    // after a restart until the user copies something, or at all while capture
    // is off. Registering needs no open clipboard, so resolve it here instead
    // of refusing to paste a rich history item.
    #[cfg(windows)]
    if cached.is_none() {
        *cached = Some(FormatIds::resolve(&win::facade_for(0)));
    }
    cached.ok_or_else(|| "the clipboard formats are not registered yet".to_string())
}

#[cfg(windows)]
fn write_to_clipboard(items: &[(u32, Vec<u8>)]) -> Result<(), String> {
    // CL-6, both halves. Before the batch: arm a range wide enough to cover
    // every bump it could make, because the update can reach the listener
    // before this thread gets any further. After it: replace the upper bound
    // with the number Windows actually reached, so the range stops covering
    // anything that follows.
    let before = win::sequence_number();
    SELF_SEQ_FROM.store(before, Ordering::SeqCst);
    SELF_SEQ_TO.store(
        before.wrapping_add(items.len() as u32 + 1),
        Ordering::SeqCst,
    );

    let mut writer = win::WinWriter::new(listener().hwnd());
    match write_with(&mut writer, items) {
        Ok(observed) => {
            SELF_SEQ_TO.store(observed, Ordering::SeqCst);
            Ok(())
        }
        Err(e) => {
            // Nothing was written, so nothing of ours is coming back.
            SELF_SEQ_FROM.store(0, Ordering::SeqCst);
            SELF_SEQ_TO.store(0, Ordering::SeqCst);
            Err(e)
        }
    }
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

    /// What one capture did: the outcome, what the lock cost, which formats
    /// were fetched as payloads, and how many times the clipboard was
    /// enumerated. The last two are what the privacy assertions read.
    struct Ran {
        result: CaptureResult,
        payload_calls: Vec<u32>,
        format_calls: u32,
    }

    fn run(
        mut f: FakeClipboard,
        clock: Arc<FakeClock>,
        cfg: CaptureConfig,
        expected: Option<SelfWrite>,
    ) -> Ran {
        let (result, _stats) = capture_with(&mut f, clock.as_ref(), &ids(), &cfg, expected);
        Ran {
            result,
            payload_calls: f.payload_calls.borrow().clone(),
            format_calls: *f.format_calls.borrow(),
        }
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
                    mk().with_formats([text.clone(), vec![ID_INCLUDE]].concat())
                        .with_marker(ID_INCLUDE, Ok(0)),
                    DropReason::CanIncludeDenied,
                ),
                (
                    "CanInclude unreadable",
                    mk().with_formats([text.clone(), vec![ID_INCLUDE]].concat())
                        .with_marker(ID_INCLUDE, Err("read failed".into())),
                    DropReason::CanIncludeDenied,
                ),
                (
                    "CanInclude is some other value",
                    mk().with_formats([text.clone(), vec![ID_INCLUDE]].concat())
                        .with_marker(ID_INCLUDE, Ok(2)),
                    DropReason::CanIncludeDenied,
                ),
                (
                    "CanInclude is eight bytes long",
                    mk().with_formats([text.clone(), vec![ID_INCLUDE]].concat())
                        .with_marker(ID_INCLUDE, marker_from_bytes(&[1, 0, 0, 0, 1, 0, 0, 0])),
                    DropReason::CanIncludeDenied,
                ),
                (
                    "CanInclude is two bytes long",
                    mk().with_formats([text.clone(), vec![ID_INCLUDE]].concat())
                        .with_marker(ID_INCLUDE, marker_from_bytes(&[1, 0])),
                    DropReason::CanIncludeDenied,
                ),
                (
                    "CanInclude absent but CanUpload = 0",
                    mk().with_formats([text.clone(), vec![ID_UPLOAD]].concat())
                        .with_marker(ID_UPLOAD, Ok(0)),
                    DropReason::CanUploadDenied,
                ),
                (
                    "CanUpload unreadable",
                    mk().with_formats([text.clone(), vec![ID_UPLOAD]].concat())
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
                        [
                            text.clone(),
                            vec![ID_IGNORE, ID_EXCLUDE, ID_INCLUDE, ID_UPLOAD],
                        ]
                        .concat(),
                    ),
                    DropReason::ViewerIgnore,
                ),
            ]
        };

        for (name, fake, expected) in cases {
            let clock = Arc::new(FakeClock::new());
            let ran = run(fake, clock, CaptureConfig::default(), None);
            let calls = &ran.payload_calls;
            assert_eq!(dropped(&ran.result), expected, "{name}");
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
            let ran = run(fake, clock, CaptureConfig::default(), None);
            assert_eq!(
                dropped(&ran.result),
                DropReason::CanIncludeDenied,
                "{value:?}"
            );
            assert!(ran.payload_calls.is_empty());
        }
    }

    /// CL-5 excludes on "a size that is not 4" — in both directions. A block
    /// longer than a DWORD was the bug this test exists for: it used to be
    /// read as its first four bytes and accepted.
    #[test]
    fn a_marker_of_any_length_but_four_is_a_read_failure() {
        assert_eq!(
            marker_from_bytes(&[1, 0, 0, 0]),
            Ok(1),
            "a real yes still reads"
        );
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
        let ran = run(fake, clock, CaptureConfig::default(), None);
        let calls = ran.payload_calls.clone();
        match ran.result {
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
        let expected = SelfWrite {
            after: seq - 1,
            through: seq,
        };
        let ran = run(fake, clock, CaptureConfig::default(), Some(expected));
        assert_eq!(dropped(&ran.result), DropReason::SelfWrite);
        assert!(ran.payload_calls.is_empty());
        assert_eq!(ran.format_calls, 0, "a self-write is not even enumerated");
    }

    // CL-8 ------------------------------------------------------------------

    #[test]
    fn an_excluded_source_is_dropped_before_anything_is_enumerated() {
        let clock = Arc::new(FakeClock::new());
        let mut fake = FakeClipboard::new(clock.clone());
        fake.owner = Some("C:\\Program Files\\Bitwarden\\Bitwarden.exe".into());
        let cfg = CaptureConfig {
            exclude: vec!["bitwarden.exe".into()],
            ..CaptureConfig::default()
        };
        let ran = run(fake, clock, cfg, None);
        assert_eq!(
            dropped(&ran.result),
            DropReason::ExcludedSource("Bitwarden.exe".into())
        );
        assert!(ran.payload_calls.is_empty());
        assert_eq!(ran.format_calls, 0, "step 2 drops before enumeration");
    }

    /// 05, §4.4: a class the user switched off is never even fetched.
    #[test]
    fn the_class_switches_keep_a_format_out_of_the_plan() {
        let both_off = CaptureConfig {
            store_images: false,
            store_files: false,
            ..CaptureConfig::default()
        };
        let available = [CF_UNICODETEXT, CF_DIBV5, CF_HDROP];
        let on = choose_formats(&available, &ids(), &CaptureConfig::default());
        assert_eq!(on.image, Some(CF_DIBV5));
        assert_eq!(on.files, Some(CF_HDROP));

        let off = choose_formats(&available, &ids(), &both_off);
        assert_eq!(off.image, None, "images off means no bitmap is fetched");
        assert_eq!(
            off.files, None,
            "file lists off means no CF_HDROP is fetched"
        );
        assert_eq!(
            off.text,
            Some(CF_UNICODETEXT),
            "text is not governed by either"
        );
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
            ..CaptureConfig::default()
        };
        let ran = run(fake, clock, cfg, None);
        assert!(
            matches!(ran.result, CaptureResult::Stored(_)),
            "CL-8: an unknown owner is not evidence of sensitivity"
        );
    }

    // CL-2 / CL-3 -----------------------------------------------------------

    #[test]
    fn dibv5_wins_over_dib_and_cf_bitmap_is_never_chosen() {
        let plan = choose_formats(
            &[CF_BITMAP, CF_DIB, CF_DIBV5],
            &ids(),
            &CaptureConfig::default(),
        );
        assert_eq!(plan.image, Some(CF_DIBV5));

        let plan = choose_formats(&[CF_BITMAP, CF_DIB], &ids(), &CaptureConfig::default());
        assert_eq!(plan.image, Some(CF_DIB));

        let plan = choose_formats(&[CF_BITMAP], &ids(), &CaptureConfig::default());
        assert_eq!(plan.image, None, "CF_BITMAP is not a storable class");
        assert!(plan.is_empty());
    }

    #[test]
    fn html_wins_over_rtf() {
        assert_eq!(
            choose_formats(&[ID_RTF, ID_HTML], &ids(), &CaptureConfig::default()).rich,
            Some((RichKind::Html, ID_HTML))
        );
        assert_eq!(
            choose_formats(&[ID_RTF], &ids(), &CaptureConfig::default()).rich,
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
        fake.payloads
            .insert(CF_HDROP, build_hdrop(&["C:\\a.txt".into()]));
        fake.payloads.insert(CF_DIBV5, vec![0u8; 8]);

        let (result, _, payload_calls, _) = {
            let (result, stats) = capture_with(
                &mut fake,
                clock.as_ref(),
                &ids(),
                &CaptureConfig::default(),
                None,
            );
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
        assert!(
            !payload_calls.contains(&CF_DIB),
            "DIBV5 won, so DIB is not fetched"
        );
    }

    // CL-4 ------------------------------------------------------------------

    #[test]
    fn a_slow_provider_trips_the_deadline_and_the_item_is_still_stored() {
        let clock = Arc::new(FakeClock::new());
        let mut fake =
            FakeClipboard::new(clock.clone()).with_formats(vec![CF_UNICODETEXT, ID_HTML, CF_HDROP]);
        fake.payloads.insert(ID_HTML, b"<b>slow</b>".to_vec());
        fake.payloads
            .insert(CF_HDROP, build_hdrop(&["C:\\never.txt".into()]));
        // Each fetch costs 200 ms, so the first lands and the rest are skipped.
        fake.payload_cost_ms = 200;

        let (result, stats) = capture_with(
            &mut fake,
            clock.as_ref(),
            &ids(),
            &CaptureConfig::default(),
            None,
        );
        assert!(stats.deadline_hit, "the 50 ms ceiling fired");
        assert!(stats.over_ceiling);
        assert_eq!(
            fake.payload_calls.borrow().len(),
            1,
            "later fetches are skipped"
        );
        match result {
            CaptureResult::Stored(cap) => {
                assert!(cap.text.is_some(), "what arrived first is kept");
                assert!(cap.rich.is_none());
                assert!(cap.truncated_by_deadline, "and the row is badged partial");
            }
            CaptureResult::Dropped(r) => panic!("the deadline dropped the item: {r:?}"),
        }
    }

    /// The accounting itself, at both edges of CL-4's 8 ms target: a fetch
    /// that costs 2 ms per class is inside it, and one that costs 5 ms per
    /// class is over it and says so. The old version only exercised the fast
    /// case with one class, where `over_target` could not have been true
    /// whatever the code did.
    #[test]
    fn the_hold_is_measured_against_the_target_in_both_directions() {
        let quick = {
            let clock = Arc::new(FakeClock::new());
            let mut fake =
                FakeClipboard::new(clock.clone()).with_formats(vec![CF_UNICODETEXT, ID_HTML]);
            fake.payloads.insert(ID_HTML, b"<i>x</i>".to_vec());
            fake.payload_cost_ms = 2;
            capture_with(
                &mut fake,
                clock.as_ref(),
                &ids(),
                &CaptureConfig::default(),
                None,
            )
            .1
        };
        assert_eq!(quick.hold_ms, 4, "two classes at 2 ms each");
        assert!(!quick.over_target, "4 ms is inside the 8 ms target");
        assert!(!quick.over_ceiling);

        let slow = {
            let clock = Arc::new(FakeClock::new());
            let mut fake =
                FakeClipboard::new(clock.clone()).with_formats(vec![CF_UNICODETEXT, ID_HTML]);
            fake.payloads.insert(ID_HTML, b"<i>x</i>".to_vec());
            fake.payload_cost_ms = 5;
            capture_with(
                &mut fake,
                clock.as_ref(),
                &ids(),
                &CaptureConfig::default(),
                None,
            )
            .1
        };
        assert_eq!(slow.hold_ms, 10);
        assert!(slow.over_target, "10 ms is past the target and is counted");
        assert!(
            !slow.over_ceiling,
            "but nowhere near the 50 ms ceiling, so nothing was skipped"
        );
        assert!(!slow.deadline_hit);
    }

    #[test]
    fn a_contended_clipboard_is_retried_five_times_and_then_dropped_silently() {
        let clock = Arc::new(FakeClock::new());
        let mut fake = FakeClipboard::new(clock.clone());
        fake.fail_opens = 99;
        let (result, _) = capture_with(
            &mut fake,
            clock.as_ref(),
            &ids(),
            &CaptureConfig::default(),
            None,
        );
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
        let (result, _) = capture_with(
            &mut fake,
            clock.as_ref(),
            &ids(),
            &CaptureConfig::default(),
            None,
        );
        assert!(matches!(result, CaptureResult::Stored(_)));
        assert_eq!(*fake.opens.borrow(), OPEN_BACKOFF_MS.len() as u32 + 1);
    }

    #[test]
    fn a_clipboard_that_frees_up_on_the_third_try_is_still_captured() {
        let clock = Arc::new(FakeClock::new());
        let mut fake = FakeClipboard::new(clock.clone());
        fake.fail_opens = 2;
        let (result, _) = capture_with(
            &mut fake,
            clock.as_ref(),
            &ids(),
            &CaptureConfig::default(),
            None,
        );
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
        assert!(
            dib_to_png(&[0u8; 4]).is_err(),
            "a short DIB is an error, not a panic"
        );
    }

    // CL-6: the range, not a guess ------------------------------------------

    /// One write is `EmptyClipboard` plus up to four `SetClipboardData` calls,
    /// and any of them may bump the sequence number. Predicting exactly one
    /// bump meant every multi-class paste was recorded as a fresh copy.
    #[test]
    fn a_self_write_that_bumps_the_sequence_more_than_once_is_still_recognised() {
        let armed = SelfWrite {
            after: 10,
            through: 14,
        };
        for seq in 11..=14 {
            assert!(armed.covers(seq), "{seq} is inside the write's own range");
        }
        assert!(!armed.covers(10), "the number before the write is not ours");
        assert!(!armed.covers(15), "nor is the next app's copy");

        let disarmed = SelfWrite {
            after: 10,
            through: 0,
        };
        assert!(
            !disarmed.covers(11),
            "with nothing written, nothing is dropped"
        );
    }

    #[test]
    fn a_multi_class_write_is_dropped_at_any_number_inside_its_range() {
        for observed in [8u32, 9, 10] {
            let clock = Arc::new(FakeClock::new());
            let mut fake = FakeClipboard::new(clock.clone());
            fake.seq = observed;
            let expected = SelfWrite {
                after: 7,
                through: 10,
            };
            let ran = run(fake, clock, CaptureConfig::default(), Some(expected));
            assert_eq!(
                dropped(&ran.result),
                DropReason::SelfWrite,
                "seq {observed}"
            );
            assert!(ran.payload_calls.is_empty());
            assert_eq!(ran.format_calls, 0);
        }
    }

    // Writing: the blocks are freed on every path (CL-18 step 1) -------------

    #[derive(Clone)]
    struct FakeBlock {
        id: usize,
        freed: Arc<Mutex<Vec<usize>>>,
    }

    impl ClipboardBlock for FakeBlock {
        fn free(self) {
            self.freed.lock().unwrap().push(self.id);
        }
    }

    #[derive(Default)]
    struct FakeWriter {
        next_id: usize,
        allocated: Vec<usize>,
        freed: Arc<Mutex<Vec<usize>>>,
        /// Blocks the clipboard accepted and now owns.
        taken: Vec<(u32, usize)>,
        fail_alloc_at: Option<usize>,
        fail_open: bool,
        fail_empty: bool,
        /// Refuse the set of this many-th block (0-based).
        fail_set_at: Option<usize>,
        sets: usize,
        opened: bool,
        closed: bool,
        seq: u32,
    }

    impl ClipboardWriter for FakeWriter {
        type Block = FakeBlock;

        fn alloc(&mut self, _bytes: &[u8]) -> Result<FakeBlock, String> {
            if self.fail_alloc_at == Some(self.next_id) {
                return Err("out of memory".into());
            }
            let id = self.next_id;
            self.next_id += 1;
            self.allocated.push(id);
            Ok(FakeBlock {
                id,
                freed: self.freed.clone(),
            })
        }

        fn open(&mut self) -> Result<(), String> {
            if self.fail_open {
                return Err("another app has the clipboard".into());
            }
            self.opened = true;
            Ok(())
        }

        fn empty(&mut self) -> Result<(), String> {
            if self.fail_empty {
                return Err("could not empty".into());
            }
            Ok(())
        }

        fn set(&mut self, format: u32, block: FakeBlock) -> Result<(), String> {
            let refuse = self.fail_set_at == Some(self.sets);
            self.sets += 1;
            if refuse {
                return Err("refused".into());
            }
            self.taken.push((format, block.id));
            self.seq += 1;
            Ok(())
        }

        fn close(&mut self) {
            self.closed = true;
        }

        fn sequence_number(&self) -> u32 {
            self.seq
        }
    }

    impl FakeWriter {
        fn leaked(&self) -> Vec<usize> {
            let freed = self.freed.lock().unwrap().clone();
            let taken: Vec<usize> = self.taken.iter().map(|(_, id)| *id).collect();
            self.allocated
                .iter()
                .copied()
                .filter(|id| !freed.contains(id) && !taken.contains(id))
                .collect()
        }
    }

    fn three_items() -> Vec<(u32, Vec<u8>)> {
        vec![
            (CF_UNICODETEXT, encode_utf16z("one")),
            (ID_HTML, b"two".to_vec()),
            (CF_HDROP, build_hdrop(&["C:\\three.txt".into()])),
        ]
    }

    #[test]
    fn a_successful_write_transfers_every_block_and_frees_none() {
        let mut w = FakeWriter::default();
        let seq = write_with(&mut w, &three_items()).expect("the write should succeed");
        assert_eq!(w.taken.len(), 3, "the clipboard took all three");
        assert!(
            w.freed.lock().unwrap().is_empty(),
            "and none of them was freed — Windows owns them now"
        );
        assert!(w.closed, "the clipboard was closed");
        assert_eq!(seq, 3, "the sequence number is read after the batch");
    }

    /// The common failure: another app holds the clipboard when we ask for it.
    /// Every block has been allocated by then and none has been handed over.
    #[test]
    fn a_failed_open_frees_every_block() {
        let mut w = FakeWriter {
            fail_open: true,
            ..Default::default()
        };
        assert!(write_with(&mut w, &three_items()).is_err());
        assert_eq!(
            w.freed.lock().unwrap().len(),
            3,
            "all three blocks were freed"
        );
        assert!(w.leaked().is_empty(), "nothing leaked: {:?}", w.leaked());
    }

    #[test]
    fn a_failure_after_the_second_set_frees_only_the_blocks_windows_did_not_take() {
        let mut w = FakeWriter {
            fail_set_at: Some(2),
            ..Default::default()
        };
        assert!(write_with(&mut w, &three_items()).is_err());

        assert_eq!(w.taken.len(), 2, "the first two were accepted");
        let freed = w.freed.lock().unwrap().clone();
        assert_eq!(freed, vec![2], "only the third is ours to free");
        assert!(
            !freed.contains(&0) && !freed.contains(&1),
            "freeing a block the clipboard owns would corrupt it"
        );
        assert!(w.leaked().is_empty());
        assert!(w.closed);
    }

    #[test]
    fn an_allocation_that_fails_half_way_frees_the_earlier_ones() {
        let mut w = FakeWriter {
            fail_alloc_at: Some(2),
            ..Default::default()
        };
        assert!(write_with(&mut w, &three_items()).is_err());
        assert_eq!(w.freed.lock().unwrap().len(), 2);
        assert!(w.leaked().is_empty());
        assert!(!w.opened, "the clipboard was never taken");
    }

    #[test]
    fn a_failed_empty_frees_everything_and_still_closes() {
        let mut w = FakeWriter {
            fail_empty: true,
            ..Default::default()
        };
        assert!(write_with(&mut w, &three_items()).is_err());
        assert_eq!(w.freed.lock().unwrap().len(), 3);
        assert!(w.closed, "the clipboard is never left open");
    }

    // The listener's lifecycle ----------------------------------------------

    #[derive(Default)]
    struct HostCounts {
        created: AtomicU64,
        destroyed: AtomicU64,
        alive: std::sync::atomic::AtomicI64,
        peak_alive: std::sync::atomic::AtomicI64,
    }

    /// A flag and the condvar that watches it — a fake window's message queue.
    type StopGate = Arc<(Mutex<bool>, std::sync::Condvar)>;

    struct FakeHost {
        counts: Arc<HostCounts>,
        /// How long `create` pretends to take, so a stop can land while a
        /// listener is still starting.
        create_delay_ms: u64,
        /// One stop flag per created window.
        stops: Mutex<std::collections::HashMap<isize, StopGate>>,
        next_hwnd: AtomicU64,
    }

    impl FakeHost {
        fn new(counts: Arc<HostCounts>, create_delay_ms: u64) -> Self {
            FakeHost {
                counts,
                create_delay_ms,
                stops: Mutex::new(std::collections::HashMap::new()),
                next_hwnd: AtomicU64::new(1),
            }
        }
    }

    impl ListenerHost for FakeHost {
        fn create(&self) -> Result<isize, String> {
            if self.create_delay_ms > 0 {
                std::thread::sleep(std::time::Duration::from_millis(self.create_delay_ms));
            }
            let hwnd = self.next_hwnd.fetch_add(1, Ordering::SeqCst) as isize;
            self.stops.lock().unwrap().insert(
                hwnd,
                Arc::new((Mutex::new(false), std::sync::Condvar::new())),
            );
            self.counts.created.fetch_add(1, Ordering::SeqCst);
            let alive = self.counts.alive.fetch_add(1, Ordering::SeqCst) + 1;
            self.counts.peak_alive.fetch_max(alive, Ordering::SeqCst);
            Ok(hwnd)
        }

        fn pump(&self, hwnd: isize) {
            let gate = self.stops.lock().unwrap().get(&hwnd).cloned();
            let Some(gate) = gate else { return };
            let (lock, cv) = &*gate;
            let mut stopped = lock.lock().unwrap();
            while !*stopped {
                stopped = cv.wait(stopped).unwrap();
            }
        }

        fn post_stop(&self, hwnd: isize) {
            let gate = self.stops.lock().unwrap().get(&hwnd).cloned();
            if let Some(gate) = gate {
                let (lock, cv) = &*gate;
                *lock.lock().unwrap() = true;
                cv.notify_all();
            }
        }

        fn destroy(&self, hwnd: isize) {
            self.stops.lock().unwrap().remove(&hwnd);
            self.counts.destroyed.fetch_add(1, Ordering::SeqCst);
            self.counts.alive.fetch_sub(1, Ordering::SeqCst);
        }
    }

    /// Leaks one control per test, which is what `start`'s `&'static self`
    /// needs and what the real one is anyway.
    fn control(counts: Arc<HostCounts>, delay_ms: u64) -> &'static ListenerControl<FakeHost> {
        Box::leak(Box::new(ListenerControl::new(FakeHost::new(
            counts, delay_ms,
        ))))
    }

    /// The Settings switch, flicked as fast as a person can flick it. Before
    /// the phase machine this left orphaned listeners behind, and two live
    /// listeners meant every copy captured twice.
    #[test]
    fn toggling_capture_on_and_off_leaves_exactly_one_listener() {
        let counts = Arc::new(HostCounts::default());
        let c = control(counts.clone(), 0);

        for _ in 0..20 {
            c.start();
            c.stop();
        }
        assert_eq!(
            counts.alive.load(Ordering::SeqCst),
            0,
            "nothing left running"
        );
        assert_eq!(
            counts.created.load(Ordering::SeqCst),
            counts.destroyed.load(Ordering::SeqCst),
            "every listener that was created was destroyed"
        );

        c.start();
        c.wait_settled();
        assert!(c.is_running(), "one listener is up");
        // A second start while one is up is not a second listener.
        assert!(!c.start(), "start is idempotent while one is running");
        assert_eq!(counts.alive.load(Ordering::SeqCst), 1);
        assert_eq!(
            counts.peak_alive.load(Ordering::SeqCst),
            1,
            "there was never more than one listener alive at once"
        );

        c.stop();
        assert_eq!(counts.alive.load(Ordering::SeqCst), 0);
        assert!(!c.is_running());
    }

    /// The stop-before-start race: switching capture off while the thread is
    /// still creating its window. The old code posted to a handle that did not
    /// exist yet and left the window, the registration and the thread behind.
    #[test]
    fn a_stop_during_startup_still_tears_the_listener_down() {
        let counts = Arc::new(HostCounts::default());
        let c = control(counts.clone(), 60);

        c.start();
        // Well inside the 60 ms `create` takes, so the stop lands on a thread
        // that has not published a window yet.
        c.stop();

        assert_eq!(counts.alive.load(Ordering::SeqCst), 0, "no orphan is left");
        assert_eq!(counts.created.load(Ordering::SeqCst), 1);
        assert_eq!(
            counts.destroyed.load(Ordering::SeqCst),
            1,
            "the window created after the stop was destroyed by the thread itself"
        );
        assert!(!c.is_running());

        // And the next "on" is a clean single listener rather than a second one.
        c.start();
        c.wait_settled();
        assert_eq!(counts.alive.load(Ordering::SeqCst), 1);
        assert_eq!(counts.peak_alive.load(Ordering::SeqCst), 1);
        c.stop();
        assert_eq!(counts.alive.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn stopping_something_that_was_never_started_is_nothing() {
        let counts = Arc::new(HostCounts::default());
        let c = control(counts.clone(), 0);
        c.stop();
        c.stop();
        assert_eq!(counts.created.load(Ordering::SeqCst), 0);
        assert_eq!(c.hwnd(), 0, "and there is no window to write through");
    }

    // Retention -------------------------------------------------------------

    /// Saving the byte budget used to wipe the age policy, because "not saying"
    /// and "no limit" were the same value.
    #[test]
    fn saving_the_budget_alone_leaves_the_age_policy_alone() {
        assert_eq!(resolve_max_age(Some(30), None, false), Some(30));
        assert_eq!(resolve_max_age(None, None, false), None);
        assert_eq!(resolve_max_age(Some(30), Some(7), false), Some(7));
        assert_eq!(
            resolve_max_age(Some(30), None, true),
            None,
            "clearing is a thing the caller asks for"
        );
        assert_eq!(
            resolve_max_age(Some(30), Some(7), true),
            Some(7),
            "a value wins over the clear flag"
        );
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
        let mut writer = win::WinWriter::new(0);
        let observed = write_with(
            &mut writer,
            &[(CF_UNICODETEXT, encode_utf16z("flux round trip"))],
        )
        .expect("could not write to the clipboard");

        // CL-6, against the real counter rather than a guess: the number is
        // read after the batch closed, and it is at least one past where we
        // started. The armed range has to cover whatever it actually reached.
        assert!(
            observed > before,
            "the sequence number moved: {before} then {observed}"
        );
        let armed = SelfWrite {
            after: before,
            through: observed,
        };
        assert!(
            armed.covers(win::sequence_number()),
            "the write Flux just made is inside the range that drops it"
        );

        let mut f = win::facade_for(0);
        let ids = FormatIds::resolve(&f);
        let clock = RealClock::new();
        let (result, stats) = capture_with(&mut f, &clock, &ids, &CaptureConfig::default(), None);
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

    /// §2.5's DPAPI row, word for word, on a channel that can deliver it.
    ///
    /// It used to be an `app.emit` from `setup()`, which runs before the
    /// webview exists — so the one notice about the user's clipboard history
    /// disappearing was emitted into a void every time.
    #[test]
    fn the_recovery_notice_reaches_the_strip_rather_than_a_void() {
        assert_eq!(
            recovery_message(store::Recovery::Undecryptable),
            "Flux could not decrypt its clipboard history on this machine; it has been cleared."
        );
        assert_eq!(
            recovery_message(store::Recovery::Unreadable),
            "Flux could not read its clipboard history; a copy has been kept."
        );

        // The queued half is what `start` raises, and `enqueue` is the whole
        // of it: the tray does not exist yet when `start` runs, so the tooltip
        // half has nothing to write to.
        let _turn = crate::notices::test_turn();
        crate::notices::enqueue(recovery_message(store::Recovery::Undecryptable));
        assert_eq!(
            crate::notices::take().map(|q| q.message),
            Some(
                "Flux could not decrypt its clipboard history on this machine; it has been cleared."
                    .to_string()
            )
        );
    }

    /// `shutdown` stops the prune thread *and waits for it*, before the final
    /// flush.
    ///
    /// Signalling alone left a prune that was already inside `with_store` free
    /// to finish after the exit handler had written the index — the store goes
    /// dirty again with nobody left to write it, which is the copy the user
    /// deleted coming back on the next start. The loop is exercised through
    /// the same seam `start` spawns, so what is asserted is the shipped
    /// handshake and not a replica of it.
    #[test]
    fn shutdown_waits_for_the_prune_thread_before_the_last_write() {
        use std::sync::atomic::AtomicUsize;

        let pruner = Arc::new(store::Pruner::new());
        let pruned = Arc::new(AtomicUsize::new(0));
        let inside = Arc::new(std::sync::Barrier::new(2));

        let thread = {
            let (pruner, pruned, inside) = (pruner.clone(), pruned.clone(), inside.clone());
            std::thread::spawn(move || {
                prune_loop(&pruner, std::time::Duration::from_millis(1), || {
                    // Held long enough that a `stop` without a join would
                    // return while this pass was still running.
                    inside.wait();
                    std::thread::sleep(std::time::Duration::from_millis(50));
                    pruned.fetch_add(1, Ordering::SeqCst);
                })
            })
        };

        inside.wait();
        pruner.stop();
        *PRUNE_THREAD.lock().unwrap_or_else(|e| e.into_inner()) = Some(thread);
        join_pruner();

        // The pass that was under way finished, and nothing can start another:
        // whatever the final flush writes is the last state of the store.
        let after_join = pruned.load(Ordering::SeqCst);
        assert_eq!(after_join, 1);
        std::thread::sleep(std::time::Duration::from_millis(20));
        assert_eq!(pruned.load(Ordering::SeqCst), after_join);
        assert!(
            PRUNE_THREAD
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .is_none(),
            "the handle is spent, so a second shutdown is not a second join"
        );
    }
}
