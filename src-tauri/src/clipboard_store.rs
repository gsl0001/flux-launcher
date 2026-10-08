//! Everything the clipboard listener decides to keep, on disk and encrypted.
//!
//! # The store format decision (RECONCILIATION §3.3, PA-43 vs CL-10)
//!
//! Section 01's PA-43 describes the clipboard store as *one* DPAPI-sealed blob
//! rewritten atomically; section 04's CL-10 describes a SQLite/WAL index plus
//! per-item blob files. A live WAL database cannot be a single sealed blob —
//! SQLite writes a journal beside a file it opens itself, in the clear — so the
//! two sections were left disagreeing, with the choice flagged for engineering.
//!
//! **This is shape (a): the index is one sealed blob, unsealed into memory on
//! open, and payloads over 64 KiB spill to individually sealed blob files.**
//! The reasons, in order of weight:
//!
//! 1. It is the only shape that satisfies the invariant both sections agree on
//!    without further work: *no plaintext searchable index on disk*. Shape (b)
//!    leaves SQLite's own page headers, row counts, sizes and timestamps in the
//!    clear next to a file whose whole point is that its contents are secret.
//! 2. It is the simpler one, and the instruction where the spec leaves a choice
//!    is to prefer the simpler. It adds no dependency: SQLite would pull
//!    `rusqlite` and a bundled C library into a project whose installer has a
//!    12 MB ceiling (PA-30).
//! 3. The cost — a full rewrite per write window — is bounded by the 64 KiB
//!    spill rule, which is CL-10's own. The index holds metadata and short
//!    text; the 40 MP screenshot and the 8 MiB log paste are blobs, and adding
//!    one does not rewrite the others. With PA-43's 5-second debounce a burst
//!    of copies is one write.
//! 4. Every query CL-15's view issues is served from the in-memory index, so
//!    the thing SQLite would have bought — indexed lookup over 10,000 rows —
//!    is a linear scan over a vector that is already resident, well inside the
//!    30 ms budget.
//!
//! The file keeps CL-10's name, `clip.db`, so CL-14's `clip.db.bak` corruption
//! path and the Settings copy both still describe what is on disk.
//!
//! # Deviations from the letter of the spec, and why
//!
//! - **Thumbnails are JPEG q=75, not WebP q=75** (CL-11). The `image` crate
//!   already in the tree dropped its WebP *encoder* in 0.25 — it decodes only —
//!   and the alternatives bind libwebp, a C dependency, for a 256 px thumbnail.
//!   `thumbs.rs` already encodes window captures as JPEG q=75.
//! - **Text over 64 KiB is split**: the first 64 KiB stays in the index as the
//!   display and search body, the whole thing goes to a blob. CL-10's spill
//!   rule and CL-11's 8 MiB text cap are otherwise in tension — 10,000 rows of
//!   8 MiB inline text is an 80 GB index.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine;
use image::codecs::jpeg::JpegEncoder;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// Payloads at or under this stay in the index; anything larger becomes its own
/// sealed file. CL-10.
pub const BLOB_SPILL_BYTES: usize = 64 * 1024;

/// CL-11: text, HTML and RTF each.
pub const MAX_TEXT_BYTES: usize = 8 * 1024 * 1024;
/// CL-11: source bytes of an image. Past this only the thumbnail is kept.
pub const MAX_IMAGE_BYTES: usize = 64 * 1024 * 1024;
/// CL-11: paths in one file list.
pub const MAX_FILES: usize = 1024;
/// CL-11: the longest edge of the inline thumbnail.
pub const THUMB_EDGE: u32 = 256;
const THUMB_QUALITY: u8 = 75;

/// The most text one Quick Look preview reads back (CL-17, QL-3). A pane shows
/// a few hundred characters and the payload cap is 8 MiB, so the preview fetch
/// is shaped like the pane rather than like the paste.
pub const MAX_PREVIEW_TEXT_BYTES: usize = 16 * 1024;
/// The largest full-size image a preview will base64 for want of a thumbnail.
/// Every image captured since CL-11 has one; this is the floor under the rows
/// that do not, and a 64 MiB PNG is not one of them.
pub const MAX_PREVIEW_IMAGE_BYTES: u64 = 2 * 1024 * 1024;

/// CL-11 / CL-12: the byte budget, and the range Settings may set it to.
pub const DEFAULT_BUDGET_BYTES: u64 = 1024 * 1024 * 1024;
pub const MIN_BUDGET_BYTES: u64 = 128 * 1024 * 1024;
pub const MAX_BUDGET_BYTES: u64 = 8 * 1024 * 1024 * 1024;
/// CL-11: the hard item ceiling, whatever the byte budget says.
pub const MAX_ITEMS: usize = 10_000;
/// CL-12: pinned items are outside the budget and have their own ceiling.
pub const PINNED_CEILING_BYTES: u64 = 256 * 1024 * 1024;
/// CL-12: evict to 90% of the budget, not to exactly the budget, so eviction
/// runs once per ~10 inserts instead of on every one.
const HEADROOM: f64 = 0.10;

const INDEX_FILE: &str = "clip.db";
const BLOB_DIR: &str = "blobs";
const SCHEMA: u32 = 1;

/// PA-43's fixed application entropy. Not a secret — it is compiled in — it
/// only stops another process on the same account unprotecting these bytes by
/// accident.
const ENTROPY: [u8; 32] = *b"flux.clipboard.v1.dpapi.entropy!";

// ---------------------------------------------------------------------------
// The record
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum RichKind {
    Html,
    Rtf,
}

/// Where a payload lives. Small ones ride along in the index; large ones are
/// their own sealed file, named for the item's id and never for its content, so
/// a directory listing leaks nothing (CL-10).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub enum BlobRef {
    Inline(Vec<u8>),
    File(String),
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct RichPayload {
    pub kind: RichKind,
    pub blob: BlobRef,
    pub bytes: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ImagePayload {
    /// PNG, full size. Absent when the source was over CL-11's 64 MiB cap and
    /// only the thumbnail was kept.
    pub blob: Option<BlobRef>,
    /// JPEG, longest edge 256 px, always inline in the row.
    pub thumb: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub bytes: u64,
}

/// One thing that was on the clipboard. The payload classes are independent: a
/// copy from Word has text, rich and image; a copy from Explorer has files.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ClipItem {
    pub id: String,
    pub created_ms: u64,
    pub last_used_ms: u64,
    pub use_count: u32,
    pub pinned: bool,
    pub source_exe: Option<String>,
    pub source_title: Option<String>,
    /// SHA-256 over the canonical payload; the dedupe key (CL-13).
    pub content_hash: String,
    /// The display and search body. Capped at `BLOB_SPILL_BYTES`; the whole
    /// text, when it is longer, is in `text_blob`.
    pub text: Option<String>,
    pub text_blob: Option<BlobRef>,
    pub text_bytes: u64,
    pub rich: Option<RichPayload>,
    pub files: Option<Vec<String>>,
    pub image: Option<ImagePayload>,
    /// A CL-11 size cap fired and part of the payload was thrown away. The row
    /// badges "truncated" and paste is **refused** — what Flux holds is not
    /// what was copied, and pasting it would be a quiet corruption.
    ///
    /// `alias = "truncated"` reads rows written before the two flags were
    /// separated: an old row could have meant either, and the cap is the
    /// conservative reading of the pair.
    #[serde(default, alias = "truncated")]
    pub truncated_by_cap: bool,
    /// The CL-4 clipboard deadline fired and a later class was skipped. The
    /// row badges "partial" and paste is **allowed**: every class that is here
    /// is complete and is exactly what was copied (§2.5).
    #[serde(default)]
    pub truncated_by_deadline: bool,
    /// Whether every blob this item references was there the last time anyone
    /// looked — at open, or at the read that needed it. Cached rather than
    /// stat-ed per row: the list path runs on every keystroke and under the
    /// store's lock. Defaults to true for rows written before it existed.
    #[serde(default = "yes")]
    pub available: bool,
}

fn yes() -> bool {
    true
}

impl ClipItem {
    /// Whether the row wears a badge at all, for either reason.
    pub fn truncated(&self) -> bool {
        self.truncated_by_cap || self.truncated_by_deadline
    }

    /// What this item costs the budget. Blob files and inline bytes both count;
    /// the index row's own overhead does not, because it is noise next to a
    /// payload and guessing at it would only make the number less honest.
    pub fn bytes(&self) -> u64 {
        self.text_bytes
            + self.rich.as_ref().map(|r| r.bytes).unwrap_or(0)
            + self
                .image
                .as_ref()
                .map(|i| i.bytes + i.thumb.len() as u64)
                .unwrap_or(0)
            + self
                .files
                .as_ref()
                .map(|f| f.iter().map(|p| p.len() as u64).sum())
                .unwrap_or(0)
    }

    fn blob_files(&self) -> Vec<String> {
        let mut out = Vec::new();
        let mut push = |b: &BlobRef| {
            if let BlobRef::File(name) = b {
                out.push(name.clone());
            }
        };
        if let Some(b) = &self.text_blob {
            push(b);
        }
        if let Some(r) = &self.rich {
            push(&r.blob);
        }
        if let Some(i) = &self.image {
            if let Some(b) = &i.blob {
                push(b);
            }
        }
        out
    }
}

/// What the listener hands the store: payloads already copied out from under
/// the clipboard lock, not yet hashed, thumbnailed or sealed (CL-4).
#[derive(Default, Debug, Clone)]
pub struct Captured {
    pub text: Option<String>,
    pub rich: Option<(RichKind, Vec<u8>)>,
    pub files: Option<Vec<String>>,
    /// Full-size PNG bytes, already re-encoded from the DIB.
    pub image_png: Option<Vec<u8>>,
    /// The source bytes of the image, for CL-11's 64 MiB cap.
    pub image_source_bytes: u64,
    pub source_exe: Option<String>,
    pub source_title: Option<String>,
    /// The CL-4 deadline fired while fetching and a later class was skipped.
    /// The classes that did arrive are whole.
    pub truncated_by_deadline: bool,
}

impl Captured {
    pub fn is_empty(&self) -> bool {
        self.text.is_none()
            && self.rich.is_none()
            && self.files.is_none()
            && self.image_png.is_none()
    }
}

// ---------------------------------------------------------------------------
// Ids
// ---------------------------------------------------------------------------

/// A ULID: 48 bits of millisecond timestamp then 80 bits of randomness, in
/// Crockford base32, so ids sort by creation time as strings and a blob file
/// name says nothing about what is in it.
///
/// The randomness is a splitmix64 seeded from the clock and a per-process
/// counter rather than a `rand` dependency: this needs to be unique, not
/// unguessable, and the file name is inside a directory only this user can
/// read.
pub fn new_ulid(now_ms: u64) -> String {
    const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    static COUNTER: AtomicU64 = AtomicU64::new(0);

    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let mut z = now_ms
        .wrapping_mul(0x9E37_79B9_7F4A_7C15)
        .wrapping_add(n.wrapping_mul(0xBF58_476D_1CE4_E5B9))
        .wrapping_add(std::process::id() as u64);
    let mut next = move || {
        z = z.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut x = z;
        x = (x ^ (x >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        x = (x ^ (x >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        x ^ (x >> 31)
    };

    let mut bytes = [0u8; 16];
    bytes[..6].copy_from_slice(&now_ms.to_be_bytes()[2..]);
    bytes[6..14].copy_from_slice(&next().to_be_bytes());
    bytes[14..].copy_from_slice(&next().to_be_bytes()[..2]);

    // 128 bits as 26 base32 characters, most significant first.
    let mut out = String::with_capacity(26);
    let mut acc: u128 = 0;
    for b in bytes {
        acc = (acc << 8) | b as u128;
    }
    for i in (0..26).rev() {
        let shift = i * 5;
        let v = if shift >= 128 {
            0
        } else {
            (acc >> shift) & 0x1f
        };
        out.push(ALPHABET[v as usize] as char);
    }
    out
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

// ---------------------------------------------------------------------------
// DPAPI (PA-43)
// ---------------------------------------------------------------------------

/// Wraps bytes with `CryptProtectData`, **user scope**, with
/// `CRYPTPROTECT_UI_FORBIDDEN` and the fixed application entropy.
///
/// User scope, never `CRYPTPROTECT_LOCAL_MACHINE`: local-machine scope would
/// let every account and every service on the box decrypt one user's
/// clipboard.
#[cfg(windows)]
pub fn seal(plain: &[u8]) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::LocalFree;
    use windows::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let mut input = plain.to_vec();
    let mut entropy = ENTROPY;
    let mut out = CRYPT_INTEGER_BLOB::default();
    let in_blob = CRYPT_INTEGER_BLOB {
        cbData: input.len() as u32,
        pbData: input.as_mut_ptr(),
    };
    let ent_blob = CRYPT_INTEGER_BLOB {
        cbData: entropy.len() as u32,
        pbData: entropy.as_mut_ptr(),
    };
    // SAFETY: both blobs point at buffers that outlive the call — `input` and
    // `entropy` are locals, and Windows only reads them. `out` is written by
    // the API on success: `pbData` is then a non-null, `cbData`-long buffer
    // allocated by Windows, which is why the copy below is in bounds and why
    // the caller must hand it to `LocalFree` — the one allocation in this file
    // that Rust does not own. On failure `out` is untouched and the early
    // return leaves nothing to free.
    unsafe {
        CryptProtectData(
            &in_blob,
            None,
            Some(&ent_blob),
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out,
        )
        .map_err(|e| format!("could not encrypt the clipboard store: {e}"))?;
        let bytes = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        let _ = LocalFree(Some(windows::Win32::Foundation::HLOCAL(
            out.pbData as *mut _,
        )));
        Ok(bytes)
    }
}

#[cfg(windows)]
pub fn unseal(sealed: &[u8]) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::LocalFree;
    use windows::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let mut input = sealed.to_vec();
    let mut entropy = ENTROPY;
    let mut out = CRYPT_INTEGER_BLOB::default();
    let in_blob = CRYPT_INTEGER_BLOB {
        cbData: input.len() as u32,
        pbData: input.as_mut_ptr(),
    };
    let ent_blob = CRYPT_INTEGER_BLOB {
        cbData: entropy.len() as u32,
        pbData: entropy.as_mut_ptr(),
    };
    // SAFETY: both blobs point at buffers that outlive the call — `input` and
    // `entropy` are locals, and Windows only reads them. `out` is written by
    // the API on success: `pbData` is then a non-null, `cbData`-long buffer
    // allocated by Windows, which is why the copy below is in bounds and why
    // the caller must hand it to `LocalFree` — the one allocation in this file
    // that Rust does not own. On failure `out` is untouched and the early
    // return leaves nothing to free.
    unsafe {
        CryptUnprotectData(
            &in_blob,
            None,
            Some(&ent_blob),
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out,
        )
        .map_err(|e| format!("could not decrypt the clipboard store: {e}"))?;
        let bytes = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        let _ = LocalFree(Some(windows::Win32::Foundation::HLOCAL(
            out.pbData as *mut _,
        )));
        Ok(bytes)
    }
}

/// Non-Windows builds exist only so the pure logic in this file can be
/// reasoned about off-Windows; they are never shipped, and they do not pretend
/// to encrypt anything.
#[cfg(not(windows))]
pub fn seal(plain: &[u8]) -> Result<Vec<u8>, String> {
    Ok(plain.to_vec())
}

#[cfg(not(windows))]
pub fn unseal(sealed: &[u8]) -> Result<Vec<u8>, String> {
    Ok(sealed.to_vec())
}

// ---------------------------------------------------------------------------
// Hashing (CL-13)
// ---------------------------------------------------------------------------

/// SHA-256 over the canonical payload: for text the exact UTF-8 bytes — no
/// trimming and no case folding, because leading whitespace is meaningful in
/// code and `Password` is not `password` — for images the PNG bytes, for files
/// the NUL-joined sorted paths. Multi-class items hash every class they carry,
/// each behind a fixed tag, so a text-only copy and the text half of a Word
/// copy are not accidentally the same thing.
pub fn content_hash(cap: &Captured) -> String {
    let mut h = Sha256::new();
    if let Some(t) = &cap.text {
        h.update(b"text\0");
        h.update(t.as_bytes());
    }
    if let Some((kind, bytes)) = &cap.rich {
        h.update(match kind {
            RichKind::Html => b"html\0".as_slice(),
            RichKind::Rtf => b"rtf\0".as_slice(),
        });
        h.update(bytes);
    }
    if let Some(files) = &cap.files {
        h.update(b"files\0");
        let mut sorted: Vec<&String> = files.iter().collect();
        sorted.sort();
        h.update(
            sorted
                .iter()
                .map(|s| s.as_str())
                .collect::<Vec<_>>()
                .join("\0")
                .as_bytes(),
        );
    }
    if let Some(png) = &cap.image_png {
        h.update(b"image\0");
        h.update(png);
    }
    let digest = h.finalize();
    let mut hex = String::with_capacity(64);
    for byte in digest {
        // `format!` per byte allocated 32 Strings for a key computed on every
        // single copy; this writes into one buffer.
        hex.push(char::from_digit((byte >> 4) as u32, 16).unwrap_or('0'));
        hex.push(char::from_digit((byte & 0x0f) as u32, 16).unwrap_or('0'));
    }
    hex
}

// ---------------------------------------------------------------------------
// Caps (CL-11)
// ---------------------------------------------------------------------------

/// Cuts a string to at most `max` bytes on a UTF-8 character boundary.
/// Returns whether anything was cut.
pub fn truncate_utf8(s: &str, max: usize) -> (String, bool) {
    if s.len() <= max {
        return (s.to_string(), false);
    }
    let cut = (0..=max)
        .rev()
        .find(|i| s.is_char_boundary(*i))
        .unwrap_or(0);
    (s[..cut].to_string(), true)
}

/// Longest edge 256 px, JPEG q=75. See the deviation note at the top of the
/// file for why this is not WebP.
pub fn thumbnail(png: &[u8]) -> Result<(Vec<u8>, u32, u32), String> {
    let img = image::load_from_memory(png).map_err(|e| format!("undecodable image: {e}"))?;
    let (w, h) = (img.width(), img.height());
    let scaled = img.thumbnail(THUMB_EDGE, THUMB_EDGE).to_rgb8();
    let mut out = Vec::new();
    JpegEncoder::new_with_quality(&mut out, THUMB_QUALITY)
        .encode_image(&scaled)
        .map_err(|e| format!("could not encode a clipboard thumbnail: {e}"))?;
    Ok((out, w, h))
}

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
struct Index {
    schema: u32,
    items: Vec<ClipItem>,
}

/// Counters the diagnostics page reads (CL-4, CL-5). Never a red strip: a
/// dropped capture is not the user's problem.
#[derive(Serialize, Clone, Debug, Default)]
pub struct Counters {
    pub captured: u64,
    pub deduped: u64,
    pub dropped_by_marker: u64,
    pub dropped_by_source: u64,
    pub dropped_self_write: u64,
    pub dropped_lock_busy: u64,
    pub truncated_by_deadline: u64,
    pub lock_hold_max_ms: u64,
    /// Holds over the 8 ms target that were still inside the 50 ms ceiling.
    pub lock_hold_over_target: u64,
    /// Holds that reached the 50 ms ceiling and cut the fetch short.
    pub lock_hold_over_ceiling: u64,
    pub evicted: u64,
    /// The store is full and every item in it is pinned (CL-12). The strip is
    /// raised once per session; this says whether that has happened.
    pub full_of_pins: bool,
}

pub struct Store {
    dir: PathBuf,
    index: Index,
    budget_bytes: u64,
    max_age_days: Option<u32>,
    max_items: usize,
    pub counters: Counters,
    /// Set when the index on disk is behind memory; PA-43's debounce writes it.
    dirty: bool,
    /// Set when the store had to be recreated, so the UI can say so once —
    /// and which of the two ways it was, because they get different sentences.
    pub recovered: Option<Recovery>,
    /// Test hook: fail `write_blob` once this many files have been spilled for
    /// the current item, so the half-written-insert path can be exercised.
    #[cfg(test)]
    fail_blob_after: Option<u32>,
}

/// The blob files one insert has written so far.
///
/// Deletes them on drop unless `keep` is called, so an insert that fails
/// half-way — a seal that will not encrypt, a disk that fills between the
/// second payload and the third — leaves nothing behind. Dropping without
/// `keep` is the failure path, including a panic.
struct SpillGuard {
    dir: PathBuf,
    names: Vec<String>,
    keep: bool,
}

impl SpillGuard {
    fn new(dir: PathBuf) -> Self {
        SpillGuard {
            dir,
            names: Vec::new(),
            keep: false,
        }
    }

    fn wrote(&mut self, name: String) {
        self.names.push(name);
    }

    /// The row that references these files is going into the index, so they
    /// are now the store's to delete rather than this guard's.
    fn keep(mut self) {
        self.keep = true;
    }
}

impl Drop for SpillGuard {
    fn drop(&mut self) {
        if self.keep {
            return;
        }
        for name in &self.names {
            let _ = std::fs::remove_file(self.dir.join(name));
        }
    }
}

/// Why `open` started from an empty index.
///
/// Two failures, two sentences. CL-14's is about a file that went bad and says
/// a copy was kept, because one was and it may still be worth something.
/// §2.5's DPAPI row is about a profile carried to another machine, where the
/// bytes are unreadable for ever — telling that user a copy has been kept would
/// be offering them a file nothing can open.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Recovery {
    /// The index unsealed and would not parse (CL-14).
    Unreadable,
    /// DPAPI would not unseal it at all (§2.5).
    Undecryptable,
}

impl Store {
    /// Opens the store at `dir`, creating it when it is not there.
    ///
    /// CL-14: an index that will not unseal or will not parse is renamed aside
    /// to `clip.db.bak` once and replaced with an empty one. Startup never
    /// fails on this — the launcher opening is worth more than the history.
    pub fn open(dir: &Path, budget_bytes: u64, max_age_days: Option<u32>) -> Store {
        let _ = std::fs::create_dir_all(dir.join(BLOB_DIR));
        let path = dir.join(INDEX_FILE);
        let mut recovered = None;

        let index = match std::fs::read(&path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Index {
                schema: SCHEMA,
                items: Vec::new(),
            },
            Err(e) => {
                // Moved aside rather than left: the first capture would flush
                // the empty index over it, and a sharing violation from
                // antivirus or a backup tool is usually gone a second later.
                tracing::warn!("flux: could not read the clipboard store ({e}); starting empty");
                back_up(&path);
                Index {
                    schema: SCHEMA,
                    items: Vec::new(),
                }
            }
            // The two failures are told apart because the user is told apart
            // things: bytes that unseal and will not parse are a corrupt file
            // and a copy is worth keeping (CL-14), while bytes DPAPI will not
            // unseal at all are a profile that moved between machines, and
            // nothing that was kept can ever be read again (§2.5's DPAPI row).
            Ok(sealed) => match unseal(&sealed) {
                Err(e) => {
                    tracing::warn!("flux: the clipboard store will not decrypt ({e}); clearing it");
                    back_up(&path);
                    recovered = Some(Recovery::Undecryptable);
                    Index {
                        schema: SCHEMA,
                        items: Vec::new(),
                    }
                }
                Ok(plain) => match serde_json::from_slice::<Index>(&plain) {
                    Ok(index) => index,
                    Err(e) => {
                        tracing::warn!(
                            "flux: the clipboard store is unreadable ({e}); keeping a copy"
                        );
                        back_up(&path);
                        recovered = Some(Recovery::Unreadable);
                        Index {
                            schema: SCHEMA,
                            items: Vec::new(),
                        }
                    }
                },
            },
        };

        let mut store = Store {
            dir: dir.to_path_buf(),
            index,
            budget_bytes: budget_bytes.clamp(MIN_BUDGET_BYTES, MAX_BUDGET_BYTES),
            max_age_days,
            max_items: MAX_ITEMS,
            counters: Counters::default(),
            dirty: false,
            recovered,
            #[cfg(test)]
            fail_blob_after: None,
        };
        // Not after a decrypt failure: that can be transient (the profile's
        // keys not yet available at an early autostart), and the blobs are
        // the payloads the backed-up index still points at.
        if recovered == Some(Recovery::Unreadable) {
            store.sweep_orphan_blobs();
        }
        // Once, at open, rather than once per row per keystroke. A blob that
        // goes missing while the app is running is caught by the read that
        // needs it (`mark_unavailable`).
        store.verify_blobs();
        store.prune_by_age();
        store
    }

    pub fn set_budget(&mut self, bytes: u64) {
        self.budget_bytes = bytes.clamp(MIN_BUDGET_BYTES, MAX_BUDGET_BYTES);
        self.enforce_budget();
    }

    /// CL-12's `clipboard_max_items`. The caller has already clamped it —
    /// `sanitize` on load, `clipboard_set_retention` on write — so the store
    /// takes the ceiling it is given.
    pub fn set_max_items(&mut self, items: usize) {
        self.max_items = items.max(1);
        self.enforce_budget();
    }

    pub fn set_max_age_days(&mut self, days: Option<u32>) {
        self.max_age_days = days;
        self.prune_by_age();
    }

    pub fn len(&self) -> usize {
        self.index.items.len()
    }

    #[allow(dead_code)]
    pub fn is_empty(&self) -> bool {
        self.index.items.is_empty()
    }

    pub fn items(&self) -> &[ClipItem] {
        &self.index.items
    }

    /// Bytes counted against the budget — pinned items are outside it (CL-12).
    pub fn used_bytes(&self) -> u64 {
        self.index
            .items
            .iter()
            .filter(|i| !i.pinned)
            .map(|i| i.bytes())
            .sum()
    }

    pub fn pinned_bytes(&self) -> u64 {
        self.index
            .items
            .iter()
            .filter(|i| i.pinned)
            .map(|i| i.bytes())
            .sum()
    }

    pub fn budget_bytes(&self) -> u64 {
        self.budget_bytes
    }

    /// Adds what the listener captured, or folds it into the identical item
    /// that is already there (CL-13).
    pub fn insert(&mut self, cap: Captured, now: u64) -> Result<String, String> {
        if cap.is_empty() {
            return Err("nothing storable in that capture".into());
        }
        let hash = content_hash(&cap);

        if let Some(existing) = self.index.items.iter_mut().find(|i| i.content_hash == hash) {
            existing.last_used_ms = now;
            existing.use_count = existing.use_count.saturating_add(1);
            let id = existing.id.clone();
            self.counters.deduped += 1;
            self.dirty = true;
            return Ok(id);
        }

        let id = new_ulid(now);
        let mut capped_off = false;
        // Blob file names carry an ordinal, not a class: the ordinals are
        // handed out in the order blobs are actually written, so a listing of
        // the directory says how many payloads an item spilled and nothing
        // whatever about what they were (CL-10).
        let mut ordinal = 0u32;
        let mut spilled = SpillGuard::new(self.dir.join(BLOB_DIR));

        let (text, text_blob, text_bytes) = match &cap.text {
            None => (None, None, 0),
            Some(t) => {
                let (capped, cut) = truncate_utf8(t, MAX_TEXT_BYTES);
                capped_off |= cut;
                let bytes = capped.len() as u64;
                if capped.len() > BLOB_SPILL_BYTES {
                    let (preview, _) = truncate_utf8(&capped, BLOB_SPILL_BYTES);
                    let blob =
                        self.write_blob(&id, &mut ordinal, capped.as_bytes(), &mut spilled)?;
                    (Some(preview), Some(blob), bytes)
                } else {
                    (Some(capped), None, bytes)
                }
            }
        };

        let rich = match cap.rich {
            None => None,
            Some((kind, bytes)) => {
                let bytes = if bytes.len() > MAX_TEXT_BYTES {
                    capped_off = true;
                    bytes[..MAX_TEXT_BYTES].to_vec()
                } else {
                    bytes
                };
                let len = bytes.len() as u64;
                let blob = self.write_blob(&id, &mut ordinal, &bytes, &mut spilled)?;
                Some(RichPayload {
                    kind,
                    blob,
                    bytes: len,
                })
            }
        };

        let files = cap.files.map(|mut f| {
            if f.len() > MAX_FILES {
                capped_off = true;
                f.truncate(MAX_FILES);
            }
            f
        });

        let image = match cap.image_png {
            None => None,
            Some(png) => match thumbnail(&png) {
                Err(e) => {
                    tracing::warn!("flux: dropping an unusable clipboard image: {e}");
                    None
                }
                Ok((thumb, w, h)) => {
                    // CL-11: past 64 MiB of source bytes the full image is not
                    // kept at all — the row is the thumbnail and paste refuses.
                    let over = cap.image_source_bytes > MAX_IMAGE_BYTES as u64
                        || png.len() > MAX_IMAGE_BYTES;
                    let (blob, bytes) = if over {
                        capped_off = true;
                        (None, 0)
                    } else {
                        let len = png.len() as u64;
                        (
                            Some(self.write_blob(&id, &mut ordinal, &png, &mut spilled)?),
                            len,
                        )
                    };
                    Some(ImagePayload {
                        blob,
                        thumb,
                        width: w,
                        height: h,
                        bytes,
                    })
                }
            },
        };

        let item = ClipItem {
            id: id.clone(),
            created_ms: now,
            last_used_ms: now,
            use_count: 1,
            pinned: false,
            source_exe: cap.source_exe,
            source_title: cap.source_title.map(|t| truncate_utf8(&t, 120).0),
            content_hash: hash,
            text,
            text_blob,
            text_bytes,
            rich,
            files,
            image,
            truncated_by_cap: capped_off,
            truncated_by_deadline: cap.truncated_by_deadline,
            available: true,
        };

        // Past here nothing can fail, so the files this insert wrote belong to
        // the row rather than to the guard.
        spilled.keep();
        self.index.items.push(item);
        self.counters.captured += 1;
        self.dirty = true;
        self.enforce_budget();
        Ok(id)
    }

    /// Marks an item used — CL-18 step 5, and the reason a pasted item drifts
    /// back to the top rather than aging out.
    pub fn touch(&mut self, id: &str, now: u64) {
        if let Some(item) = self.index.items.iter_mut().find(|i| i.id == id) {
            item.last_used_ms = now;
            item.use_count = item.use_count.saturating_add(1);
            self.dirty = true;
        }
    }

    pub fn get(&self, id: &str) -> Option<&ClipItem> {
        self.index.items.iter().find(|i| i.id == id)
    }

    /// CL-12: pinning is refused once pinned bytes would pass their ceiling.
    pub fn set_pinned(&mut self, id: &str, pinned: bool) -> Result<(), String> {
        let Some(idx) = self.index.items.iter().position(|i| i.id == id) else {
            return Err("that clipboard entry is gone".into());
        };
        if pinned && !self.index.items[idx].pinned {
            let would_be = self.pinned_bytes() + self.index.items[idx].bytes();
            if would_be > PINNED_CEILING_BYTES {
                return Err("you have pinned as much as Flux will hold".into());
            }
        }
        self.index.items[idx].pinned = pinned;
        self.dirty = true;
        self.enforce_budget();
        Ok(())
    }

    pub fn delete(&mut self, id: &str) -> Result<(), String> {
        let Some(idx) = self.index.items.iter().position(|i| i.id == id) else {
            return Err("that clipboard entry is gone".into());
        };
        let item = self.index.items.remove(idx);
        self.remove_blobs(&item);
        self.dirty = true;
        Ok(())
    }

    /// CL-17's `Ctrl+Shift+Delete`, and the checkbox on turning capture off
    /// (CL-9). Pinned items go too, which the confirmation says.
    pub fn clear(&mut self) {
        for item in std::mem::take(&mut self.index.items) {
            self.remove_blobs(&item);
        }
        self.dirty = true;
        self.sweep_orphan_blobs();
    }

    /// Reads a payload back. A blob that will not unseal marks that one item
    /// unusable rather than failing the query (CL-14).
    pub fn read_blob(&self, blob: &BlobRef) -> Result<Vec<u8>, String> {
        match blob {
            BlobRef::Inline(bytes) => Ok(bytes.clone()),
            BlobRef::File(name) => {
                let path = self.dir.join(BLOB_DIR).join(name);
                let sealed = std::fs::read(&path).map_err(|_| "content unavailable".to_string())?;
                unseal(&sealed).map_err(|_| "content unavailable".to_string())
            }
        }
    }

    /// Stats every blob an item references and records the answer on the item.
    ///
    /// Called once per item at open and once when a read fails — never from
    /// the list path, which used to stat every blob of every row on every
    /// keystroke, under the store lock (CL-15's 30 ms budget over 10,000 rows
    /// does not survive that).
    fn verify_blobs(&mut self) {
        let dir = self.dir.join(BLOB_DIR);
        for item in &mut self.index.items {
            item.available = item.blob_files().iter().all(|n| dir.join(n).exists());
        }
    }

    /// Records that this item's payload could not be read: the row goes to
    /// "content unavailable" and paste is refused (CL-14).
    fn mark_unavailable(&mut self, id: &str) {
        if let Some(item) = self.index.items.iter_mut().find(|i| i.id == id) {
            if item.available {
                item.available = false;
                self.dirty = true;
            }
        }
    }

    /// Writes one payload, inline when it is small and as its own sealed file
    /// when it is not. `ordinal` counts the files this item has spilled so
    /// far and is bumped only when a file is actually written — which is what
    /// keeps the name free of any hint about the class (CL-10).
    ///
    /// Every file written is handed to `spilled`, which deletes them all again
    /// if the insert does not reach the end: an item whose third payload fails
    /// to seal must not leave its first two on disk forever, unreferenced by
    /// any row and invisible to the orphan sweep until the next corruption.
    fn write_blob(
        &self,
        id: &str,
        ordinal: &mut u32,
        bytes: &[u8],
        spilled: &mut SpillGuard,
    ) -> Result<BlobRef, String> {
        #[cfg(test)]
        if let Some(after) = self.fail_blob_after {
            if *ordinal >= after {
                return Err("injected failure".into());
            }
        }
        if bytes.len() <= BLOB_SPILL_BYTES {
            return Ok(BlobRef::Inline(seal(bytes)?));
        }
        let name = format!("{id}-{ordinal}.bin");
        *ordinal += 1;
        let sealed = seal(bytes)?;
        let dir = self.dir.join(BLOB_DIR);
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        crate::config::write_atomic(&dir.join(&name), &sealed)?;
        spilled.wrote(name.clone());
        Ok(BlobRef::File(name))
    }

    fn remove_blobs(&self, item: &ClipItem) {
        for name in item.blob_files() {
            let _ = std::fs::remove_file(self.dir.join(BLOB_DIR).join(&name));
        }
    }

    /// Deletes blob files no row refers to. Runs after a corruption recovery
    /// and after a clear, which are the two ways the directory can be left
    /// holding sealed bytes nothing can name.
    fn sweep_orphan_blobs(&self) {
        let live: HashSet<String> = self
            .index
            .items
            .iter()
            .flat_map(|i| i.blob_files())
            .collect();
        let Ok(entries) = std::fs::read_dir(self.dir.join(BLOB_DIR)) else {
            return;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !live.contains(&name) {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }

    /// CL-12: `clipboard_max_age_days`, unset by default, applied on startup
    /// and hourly. Pinned items are exempt — pinning is the user saying keep
    /// this.
    pub fn prune_by_age(&mut self) {
        let Some(days) = self.max_age_days else {
            return;
        };
        let cutoff = now_ms().saturating_sub(days as u64 * 86_400_000);
        let (keep, drop): (Vec<ClipItem>, Vec<ClipItem>) = std::mem::take(&mut self.index.items)
            .into_iter()
            .partition(|i| i.pinned || i.last_used_ms >= cutoff);
        self.index.items = keep;
        for item in &drop {
            self.remove_blobs(item);
        }
        if !drop.is_empty() {
            self.counters.evicted += drop.len() as u64;
            self.dirty = true;
        }
    }

    /// CL-12: evict unpinned items, oldest `last_used_ms` first, until 10%
    /// headroom exists under the byte budget and the item ceiling. Evicting to
    /// exactly the limit would mean evicting on nearly every insert.
    fn enforce_budget(&mut self) {
        let target_bytes = (self.budget_bytes as f64 * (1.0 - HEADROOM)) as u64;
        // Rounded up so a small ceiling — three items, say — still holds three
        // rather than two.
        let target_items = (self.max_items as f64 * (1.0 - HEADROOM)).ceil() as usize;

        let over_bytes = self.used_bytes() > self.budget_bytes;
        let over_items = self.index.items.len() > self.max_items;
        if !over_bytes && !over_items {
            return;
        }

        // Oldest first, and only the unpinned ones are candidates.
        let mut order: Vec<(u64, usize)> = self
            .index
            .items
            .iter()
            .enumerate()
            .filter(|(_, i)| !i.pinned)
            .map(|(idx, i)| (i.last_used_ms, idx))
            .collect();
        order.sort();

        let mut doomed: HashSet<usize> = HashSet::new();
        let mut bytes = self.used_bytes();
        let mut count = self.index.items.len();
        for (_, idx) in order {
            if bytes <= target_bytes && count <= target_items {
                break;
            }
            bytes = bytes.saturating_sub(self.index.items[idx].bytes());
            count -= 1;
            doomed.insert(idx);
        }

        if doomed.is_empty() {
            // Everything left is pinned and the store is still over. CL-12's
            // "full because everything in it is pinned" case.
            self.counters.full_of_pins = over_bytes;
            return;
        }
        // Something could be evicted, so the store is not wedged: unpinning a
        // few items has to clear the message as well as raise it.
        self.counters.full_of_pins = false;
        self.counters.evicted += doomed.len() as u64;
        let mut idx = 0;
        let kept = std::mem::take(&mut self.index.items)
            .into_iter()
            .filter(|item| {
                let doomed_now = doomed.contains(&idx);
                idx += 1;
                if doomed_now {
                    self.remove_blobs(item);
                }
                !doomed_now
            })
            .collect();
        self.index.items = kept;
        self.dirty = true;
    }

    /// Writes the sealed index, atomically (PA-43). No-op when nothing has
    /// changed, which is what makes the debounce cheap.
    pub fn flush(&mut self) -> Result<(), String> {
        if !self.dirty {
            return Ok(());
        }
        self.index.schema = SCHEMA;
        let json = serde_json::to_vec(&self.index).map_err(|e| e.to_string())?;
        let sealed = seal(&json)?;
        crate::config::write_atomic(&self.dir.join(INDEX_FILE), &sealed)?;
        self.dirty = false;
        Ok(())
    }

    /// Deletes everything on disk, including the directory (CL-9's checkbox).
    pub fn destroy(&mut self) {
        self.index.items.clear();
        self.dirty = false;
        let _ = std::fs::remove_dir_all(self.dir.join(BLOB_DIR));
        let _ = std::fs::remove_file(self.dir.join(INDEX_FILE));
        let _ = std::fs::create_dir_all(self.dir.join(BLOB_DIR));
    }
}

/// Moves the index aside. A `.bak` left by an earlier incident does not stop
/// this one: the file is about to be overwritten by the next flush, so a
/// skipped rename was the end of it.
fn back_up(path: &Path) {
    let Some(backup) = (0..100)
        .map(|n| {
            let mut name = path.as_os_str().to_owned();
            name.push(if n == 0 {
                ".bak".to_string()
            } else {
                format!(".bak.{n}")
            });
            PathBuf::from(name)
        })
        .find(|p| !p.exists())
    else {
        return;
    };
    if let Err(e) = std::fs::rename(path, &backup) {
        tracing::warn!("flux: could not keep a copy of the unreadable clipboard store: {e}");
    }
}

// ---------------------------------------------------------------------------
// The shape the overlay sees
// ---------------------------------------------------------------------------

/// One row of the clipboard view. Deliberately light: the full text and the
/// full-size image stay on disk until something asks for them, so listing
/// 10,000 rows does not unseal 10,000 payloads.
#[derive(Serialize, Clone, Debug)]
pub struct ClipRow {
    pub id: String,
    pub created_ms: u64,
    pub last_used_ms: u64,
    pub use_count: u32,
    pub pinned: bool,
    pub source_exe: Option<String>,
    pub source_title: Option<String>,
    /// "text" | "rich" | "files" | "image", in the order they were captured.
    pub kinds: Vec<String>,
    /// The first line or so, for the row. Never the whole payload.
    pub preview: String,
    pub files: Option<Vec<String>>,
    /// A `data:image/jpeg;base64,…` thumbnail, when there is an image class.
    pub thumb: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub bytes: u64,
    /// Either badge fired, for callers that only draw one.
    pub truncated: bool,
    /// A size cap threw part of the payload away: badge "truncated", refuse
    /// paste (CL-11).
    pub truncated_by_cap: bool,
    /// The capture deadline skipped a class: badge "partial", paste is still
    /// allowed, because what is here is whole (CL-4, §2.5).
    pub truncated_by_deadline: bool,
    /// A blob went missing or will not unseal: the row reads "content
    /// unavailable" and paste is refused (CL-14).
    pub unavailable: bool,
}

const PREVIEW_CHARS: usize = 240;

/// The row shape, from the item alone: no file system, no lock held over I/O.
pub fn row(item: &ClipItem) -> ClipRow {
    let mut kinds = Vec::new();
    if item.text.is_some() {
        kinds.push("text".to_string());
    }
    if item.rich.is_some() {
        kinds.push("rich".to_string());
    }
    if item.files.is_some() {
        kinds.push("files".to_string());
    }
    if item.image.is_some() {
        kinds.push("image".to_string());
    }

    let preview = match (&item.text, &item.files, &item.image) {
        (Some(t), _, _) => t.chars().take(PREVIEW_CHARS).collect::<String>(),
        (None, Some(files), _) => files
            .iter()
            .take(3)
            .map(|p| {
                Path::new(p)
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| p.clone())
            })
            .collect::<Vec<_>>()
            .join(", "),
        (None, None, Some(img)) => format!("Image {}×{}", img.width, img.height),
        _ => String::new(),
    };

    ClipRow {
        id: item.id.clone(),
        created_ms: item.created_ms,
        last_used_ms: item.last_used_ms,
        use_count: item.use_count,
        pinned: item.pinned,
        source_exe: item.source_exe.clone(),
        source_title: item.source_title.clone(),
        kinds,
        preview,
        files: item.files.clone(),
        thumb: item.image.as_ref().map(|i| {
            format!(
                "data:image/jpeg;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(&i.thumb)
            )
        }),
        width: item.image.as_ref().map(|i| i.width),
        height: item.image.as_ref().map(|i| i.height),
        bytes: item.bytes(),
        truncated: item.truncated(),
        truncated_by_cap: item.truncated_by_cap,
        truncated_by_deadline: item.truncated_by_deadline,
        unavailable: !item.available,
    }
}

/// Pinned above unpinned, then most recently used first (CL-12, CL-17).
pub fn search(store: &Store, query: &str, limit: usize) -> Vec<ClipRow> {
    let needle = query.trim().to_lowercase();
    let mut hits: Vec<&ClipItem> = store
        .items()
        .iter()
        .filter(|i| needle.is_empty() || matches(i, &needle))
        .collect();
    hits.sort_by(|a, b| {
        b.pinned
            .cmp(&a.pinned)
            .then(b.last_used_ms.cmp(&a.last_used_ms))
    });
    hits.into_iter().take(limit).map(row).collect()
}

fn matches(item: &ClipItem, needle: &str) -> bool {
    if let Some(t) = &item.text {
        if t.to_lowercase().contains(needle) {
            return true;
        }
    }
    if let Some(files) = &item.files {
        if files.iter().any(|f| f.to_lowercase().contains(needle)) {
            return true;
        }
    }
    if let Some(exe) = &item.source_exe {
        if exe.to_lowercase().contains(needle) {
            return true;
        }
    }
    if let Some(title) = &item.source_title {
        if title.to_lowercase().contains(needle) {
            return true;
        }
    }
    false
}

/// The whole of one item, for Quick Look and for paste (CL-18).
#[derive(Serialize, Clone, Debug, Default)]
pub struct ClipContent {
    pub id: String,
    pub text: Option<String>,
    pub rich_kind: Option<String>,
    pub rich: Option<String>,
    pub files: Option<Vec<String>>,
    /// `data:image/png;base64,…` at full size, absent when the image was over
    /// CL-11's cap and only the thumbnail was kept.
    pub image: Option<String>,
    pub truncated: bool,
    pub truncated_by_cap: bool,
    pub truncated_by_deadline: bool,
    pub unavailable: bool,
}

/// The whole of one item. Takes the store mutably because a payload that will
/// not come back is news: the row is marked unavailable here rather than being
/// rediscovered by every later listing (CL-14).
pub fn content(store: &mut Store, id: &str) -> Result<ClipContent, String> {
    let item = store.get(id).ok_or("that clipboard entry is gone")?.clone();
    let item = &item;
    let mut out = ClipContent {
        id: item.id.clone(),
        files: item.files.clone(),
        truncated: item.truncated(),
        truncated_by_cap: item.truncated_by_cap,
        truncated_by_deadline: item.truncated_by_deadline,
        ..Default::default()
    };

    out.text = match (&item.text_blob, &item.text) {
        (Some(blob), _) => match store.read_blob(blob) {
            Ok(bytes) => Some(String::from_utf8_lossy(&bytes).into_owned()),
            Err(_) => {
                out.unavailable = true;
                item.text.clone()
            }
        },
        (None, t) => t.clone(),
    };

    if let Some(rich) = &item.rich {
        match store.read_blob(&rich.blob) {
            Ok(bytes) => {
                out.rich_kind = Some(match rich.kind {
                    RichKind::Html => "html".into(),
                    RichKind::Rtf => "rtf".into(),
                });
                out.rich = Some(String::from_utf8_lossy(&bytes).into_owned());
            }
            Err(_) => out.unavailable = true,
        }
    }

    if let Some(img) = &item.image {
        if let Some(blob) = &img.blob {
            match store.read_blob(blob) {
                Ok(bytes) => {
                    out.image = Some(format!(
                        "data:image/png;base64,{}",
                        base64::engine::general_purpose::STANDARD.encode(&bytes)
                    ))
                }
                Err(_) => out.unavailable = true,
            }
        }
    }

    if out.unavailable {
        store.mark_unavailable(id);
    }
    Ok(out)
}

/// What Quick Look reads: the shape of the *pane*, not the shape of the payload
/// (CL-17, QL-3).
///
/// `content` is the paste path's read — the whole text up to 8 MiB, the rich
/// blob nothing on screen consumes, a 64 MiB PNG as base64 — and pointing a
/// preview at it made every move through the list drag all of that across the
/// bridge. This is the same item with the panel's limits on it: text to 16 KiB,
/// no rich, and the stored thumbnail in place of the full image.
#[derive(Serialize, Clone, Debug, Default)]
pub struct ClipPreview {
    pub id: String,
    pub text: Option<String>,
    /// The 16 KiB preview cap cut the text. Distinct from `truncated_by_cap`,
    /// which is about what the *store* holds: this one is only about what the
    /// pane was sent, and it does not refuse a paste.
    pub text_truncated: bool,
    pub files: Option<Vec<String>>,
    /// A `data:` URL — the stored JPEG thumbnail, or the full PNG for a row
    /// captured before there were thumbnails and small enough to send.
    pub image: Option<String>,
    /// There is an image and neither of those was available: the pane says so
    /// rather than painting nothing.
    pub image_too_large: bool,
    pub truncated: bool,
    pub truncated_by_cap: bool,
    pub truncated_by_deadline: bool,
    pub unavailable: bool,
}

/// `content`, at preview size. Mutable for the same reason: a payload that will
/// not come back is recorded here rather than rediscovered by every later
/// listing (CL-14).
pub fn preview(store: &mut Store, id: &str) -> Result<ClipPreview, String> {
    let item = store.get(id).ok_or("that clipboard entry is gone")?.clone();
    let item = &item;
    let mut out = ClipPreview {
        id: item.id.clone(),
        files: item.files.clone(),
        truncated: item.truncated(),
        truncated_by_cap: item.truncated_by_cap,
        truncated_by_deadline: item.truncated_by_deadline,
        // A row already known to be missing its blobs is a refusal without
        // reading anything: the pane draws CL-14's sentence either way.
        unavailable: !item.available,
        ..Default::default()
    };

    // The inline copy first: it is capped at `BLOB_SPILL_BYTES`, which is under
    // the preview cap, so the spilled blob is read only for a row that has no
    // inline text at all.
    let text = match (&item.text, &item.text_blob) {
        (Some(t), _) => Some(t.clone()),
        (None, Some(blob)) => match store.read_blob(blob) {
            Ok(bytes) => Some(String::from_utf8_lossy(&bytes).into_owned()),
            Err(_) => {
                out.unavailable = true;
                None
            }
        },
        (None, None) => None,
    };
    if let Some(text) = text {
        let (capped, cut) = truncate_utf8(&text, MAX_PREVIEW_TEXT_BYTES);
        out.text = Some(capped);
        out.text_truncated = cut;
    }

    if let Some(img) = &item.image {
        if !img.thumb.is_empty() {
            out.image = Some(format!(
                "data:image/jpeg;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(&img.thumb)
            ));
        } else {
            match &img.blob {
                Some(blob) if img.bytes <= MAX_PREVIEW_IMAGE_BYTES => match store.read_blob(blob) {
                    Ok(bytes) => {
                        out.image = Some(format!(
                            "data:image/png;base64,{}",
                            base64::engine::general_purpose::STANDARD.encode(&bytes)
                        ))
                    }
                    Err(_) => out.unavailable = true,
                },
                _ => out.image_too_large = true,
            }
        }
    }

    if out.unavailable {
        store.mark_unavailable(id);
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// The debounced writer (PA-43)
// ---------------------------------------------------------------------------

/// Coalesces a burst of copies into one write of the sealed index. A capture
/// marks the store dirty; this parks for five seconds and then flushes, so
/// copying twenty things in a row is one rewrite rather than twenty.
///
/// Deletes, clears and pin changes flush immediately instead — they are single
/// deliberate acts, and "I deleted that" must survive the next five seconds.
#[derive(Default)]
struct FlushSignal {
    /// Something has changed and wants writing.
    pending: bool,
    /// The app is going away: wake up, do not wait out the window.
    stopping: bool,
}

pub struct Flusher {
    signal: Mutex<FlushSignal>,
    wake: Condvar,
}

/// What woke the writer.
#[derive(Debug, PartialEq, Eq)]
pub enum Flush {
    /// The debounce window has passed: write the index.
    Due,
    /// The app is shutting down: write the index and then stop looping.
    Stopping,
}

impl Flusher {
    pub fn new() -> Self {
        Flusher {
            signal: Mutex::new(FlushSignal::default()),
            wake: Condvar::new(),
        }
    }

    pub fn nudge(&self) {
        self.signal
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .pending = true;
        self.wake.notify_all();
    }

    /// Wakes the writer for the last time. The debounce is skipped: on the way
    /// out, five seconds of waiting is five seconds of a window the user has
    /// already closed, and the items captured inside it are what would be lost.
    pub fn stop(&self) {
        let mut signal = self.signal.lock().unwrap_or_else(|e| e.into_inner());
        signal.stopping = true;
        signal.pending = true;
        self.wake.notify_all();
    }

    /// Blocks until nudged, then waits out the debounce window — unless a stop
    /// arrives, which cuts both waits short.
    pub fn wait(&self, debounce_ms: u64) -> Flush {
        let mut signal = self.signal.lock().unwrap_or_else(|e| e.into_inner());
        while !signal.pending && !signal.stopping {
            let (next, _) = self
                .wake
                .wait_timeout(signal, std::time::Duration::from_secs(60))
                .unwrap_or_else(|e| e.into_inner());
            signal = next;
        }

        // The debounce, as an interruptible wait rather than a sleep: a burst
        // of copies still becomes one write, and a quit during the window is
        // not five seconds of nothing happening.
        if !signal.stopping {
            let (next, _) = self
                .wake
                .wait_timeout_while(signal, std::time::Duration::from_millis(debounce_ms), |s| {
                    !s.stopping
                })
                .unwrap_or_else(|e| e.into_inner());
            signal = next;
        }

        signal.pending = false;
        if signal.stopping {
            Flush::Stopping
        } else {
            Flush::Due
        }
    }
}

impl Default for Flusher {
    fn default() -> Self {
        Self::new()
    }
}

/// The hourly age prune's stop signal (CL-12).
///
/// The same shape as `Flusher`, for the same reason: a thread parked in
/// `thread::sleep` cannot be told anything, so the wait is a condvar wait that
/// a stop cuts short. Without one the prune thread outlived `shutdown()` — it
/// could wake up an hour later into a store the exit handler had already
/// written and written it again, and on a quit it simply never ended.
pub struct Pruner {
    stopping: Mutex<bool>,
    wake: Condvar,
}

/// What woke the pruner.
#[derive(Debug, PartialEq, Eq)]
pub enum Prune {
    /// The interval has passed: prune.
    Due,
    /// The app is shutting down: stop looping and prune nothing.
    Stopping,
}

impl Pruner {
    pub fn new() -> Self {
        Pruner {
            stopping: Mutex::new(false),
            wake: Condvar::new(),
        }
    }

    pub fn stop(&self) {
        *self.stopping.lock().unwrap_or_else(|e| e.into_inner()) = true;
        self.wake.notify_all();
    }

    /// Parks for `interval`, or until stopped — whichever comes first.
    pub fn wait(&self, interval: std::time::Duration) -> Prune {
        let stopping = self.stopping.lock().unwrap_or_else(|e| e.into_inner());
        let (stopping, _) = self
            .wake
            .wait_timeout_while(stopping, interval, |s| !*s)
            .unwrap_or_else(|e| e.into_inner());
        if *stopping {
            Prune::Stopping
        } else {
            Prune::Due
        }
    }
}

impl Default for Pruner {
    fn default() -> Self {
        Self::new()
    }
}

// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "flux-clip-{tag}-{}-{}",
            std::process::id(),
            now_ms()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn text(s: &str) -> Captured {
        Captured {
            text: Some(s.to_string()),
            ..Default::default()
        }
    }

    fn store(tag: &str) -> (PathBuf, Store) {
        let dir = temp(tag);
        let store = Store::open(&dir, DEFAULT_BUDGET_BYTES, None);
        (dir, store)
    }

    // CL-13 -----------------------------------------------------------------

    #[test]
    fn copying_the_same_string_five_times_is_one_row() {
        let (dir, mut s) = store("dedupe");
        for i in 0..5 {
            s.insert(text("hello"), 1000 + i).unwrap();
        }
        assert_eq!(s.len(), 1);
        assert_eq!(s.items()[0].use_count, 5);
        assert_eq!(
            s.items()[0].last_used_ms,
            1004,
            "recency follows the re-copy"
        );
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn case_and_leading_space_are_different_content() {
        let (dir, mut s) = store("hash");
        s.insert(text("a"), 1).unwrap();
        s.insert(text("A"), 2).unwrap();
        s.insert(text(" a"), 3).unwrap();
        assert_eq!(s.len(), 3, "no case folding and no trimming");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_file_list_hashes_by_sorted_paths() {
        let a = Captured {
            files: Some(vec!["b.txt".into(), "a.txt".into()]),
            ..Default::default()
        };
        let b = Captured {
            files: Some(vec!["a.txt".into(), "b.txt".into()]),
            ..Default::default()
        };
        assert_eq!(content_hash(&a), content_hash(&b));
    }

    // CL-11 -----------------------------------------------------------------

    #[test]
    fn a_nine_mib_string_is_kept_at_eight_and_badged() {
        let (dir, mut s) = store("cap");
        let id = s.insert(text(&"x".repeat(9 * 1024 * 1024)), 1).unwrap();
        let item = s.get(&id).unwrap();
        assert_eq!(item.text_bytes, MAX_TEXT_BYTES as u64);
        assert!(item.truncated_by_cap, "a size cap fired");
        assert!(
            !item.truncated_by_deadline,
            "the clock had nothing to do with it"
        );
        let full = content(&mut s, &id).unwrap().text.unwrap();
        assert_eq!(full.len(), MAX_TEXT_BYTES);
        std::fs::remove_dir_all(dir).ok();
    }

    /// §2.5: a deadline-partial row is badged and still usable, where a
    /// size-capped one is badged and refused. The two must not share a flag —
    /// they did, and every partial row was unpasteable because of it.
    #[test]
    fn the_deadline_badge_and_the_cap_badge_are_different_things() {
        let (dir, mut s) = store("badges");

        let partial = s
            .insert(
                Captured {
                    text: Some("all of this arrived".into()),
                    truncated_by_deadline: true,
                    ..Default::default()
                },
                1,
            )
            .unwrap();
        let capped = s
            .insert(text(&"x".repeat(MAX_TEXT_BYTES + 1_000)), 2)
            .unwrap();

        let partial_item = s.get(&partial).unwrap();
        assert!(partial_item.truncated_by_deadline);
        assert!(!partial_item.truncated_by_cap, "nothing was thrown away");
        assert!(partial_item.truncated(), "it still wears a badge");

        let capped_item = s.get(&capped).unwrap();
        assert!(capped_item.truncated_by_cap);
        assert!(!capped_item.truncated_by_deadline);

        // The shape the paste path reads, which is what decides the refusal.
        assert!(
            !content(&mut s, &partial).unwrap().truncated_by_cap,
            "a partial item pastes"
        );
        assert!(
            content(&mut s, &capped).unwrap().truncated_by_cap,
            "a capped one does not"
        );

        let rows = search(&s, "", 10);
        let partial_row = rows.iter().find(|r| r.id == partial).unwrap();
        assert!(partial_row.truncated_by_deadline && !partial_row.truncated_by_cap);
        assert!(partial_row.truncated, "and both kinds still badge the row");
        std::fs::remove_dir_all(dir).ok();
    }

    /// CL-10: the directory listing leaks nothing. The names used to end in
    /// the payload class, which told anyone with a file manager what each item
    /// held.
    #[test]
    fn blob_names_say_nothing_about_what_is_in_them() {
        let dir = temp("opaque");
        let mut s = Store::open(&dir, DEFAULT_BUDGET_BYTES, None);
        let big = "y".repeat(BLOB_SPILL_BYTES + 10);
        s.insert(text(&big), 1).unwrap();
        s.insert(
            Captured {
                rich: Some((RichKind::Html, big.clone().into_bytes())),
                ..Default::default()
            },
            2,
        )
        .unwrap();

        let names: Vec<String> = std::fs::read_dir(dir.join(BLOB_DIR))
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(names.len(), 2);
        for name in &names {
            for class in ["text", "rich", "image", "file"] {
                assert!(
                    !name.contains(class),
                    "the file name {name} gives away the payload class"
                );
            }
            let stem = name.strip_suffix(".bin").expect("a .bin file");
            let (id, ordinal) = stem.rsplit_once('-').expect("an id and an ordinal");
            assert_eq!(id.len(), 26, "the name is the item's own id");
            assert_eq!(
                ordinal, "0",
                "one spilled payload each, so both are the first"
            );
        }
        // The class is still known — it is in the sealed index, where it is
        // nobody else's business.
        let with_rich = s.items().iter().find(|i| i.rich.is_some()).unwrap();
        assert_eq!(with_rich.rich.as_ref().unwrap().kind, RichKind::Html);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn two_spilled_payloads_on_one_item_get_consecutive_ordinals() {
        let dir = temp("ordinals");
        let mut s = Store::open(&dir, DEFAULT_BUDGET_BYTES, None);
        let big = "z".repeat(BLOB_SPILL_BYTES + 10);
        let id = s
            .insert(
                Captured {
                    text: Some(big.clone()),
                    rich: Some((RichKind::Rtf, big.into_bytes())),
                    ..Default::default()
                },
                1,
            )
            .unwrap();
        let item = s.get(&id).unwrap();
        let BlobRef::File(first) = item.text_blob.clone().unwrap() else {
            panic!("expected a spilled text blob");
        };
        let BlobRef::File(second) = item.rich.as_ref().unwrap().blob.clone() else {
            panic!("expected a spilled rich blob");
        };
        assert_eq!(first, format!("{id}-0.bin"));
        assert_eq!(second, format!("{id}-1.bin"));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn truncation_never_splits_a_character() {
        let (cut, was) = truncate_utf8(&"🙂".repeat(10), 7);
        assert!(was);
        assert_eq!(cut, "🙂");
        assert!(cut.chars().all(|c| c == '🙂'));
    }

    /// CL-11: a 65 MiB source image yields a thumbnail-only row. The source
    /// byte count is what the cap is about, so the test states it rather than
    /// generating sixty-five megabytes of pixels to prove the same branch.
    #[test]
    fn an_oversized_image_is_kept_as_a_thumbnail_only() {
        let (dir, mut s) = store("bigimage");
        let img = image::RgbImage::from_fn(300, 200, |x, _| image::Rgb([x as u8, 20, 90]));
        let mut png = Vec::new();
        image::DynamicImage::ImageRgb8(img)
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();

        let id = s
            .insert(
                Captured {
                    image_png: Some(png),
                    image_source_bytes: MAX_IMAGE_BYTES as u64 + 1,
                    ..Default::default()
                },
                1,
            )
            .unwrap();
        let item = s.get(&id).unwrap();
        let image = item.image.as_ref().unwrap();
        assert!(image.blob.is_none(), "the full-size image is not kept");
        assert!(!image.thumb.is_empty(), "the thumbnail is");
        assert_eq!((image.width, image.height), (300, 200));
        assert!(item.truncated_by_cap, "and the row is badged");
        std::fs::remove_dir_all(dir).ok();
    }

    // The preview read (CL-17, QL-3) ---------------------------------------

    /// The pane asks for a pane's worth. An 8 MiB clip used to cross the bridge
    /// whole on every arrow key press.
    #[test]
    fn a_preview_stops_at_the_preview_cap_and_says_so() {
        let (dir, mut s) = store("previewcap");
        let id = s.insert(text(&"x".repeat(MAX_TEXT_BYTES)), 1).unwrap();

        let p = preview(&mut s, &id).unwrap();
        assert_eq!(p.text.as_ref().unwrap().len(), MAX_PREVIEW_TEXT_BYTES);
        assert!(p.text_truncated, "and the pane is told it was cut");
        // The paste path is untouched: it still reads the whole payload.
        assert_eq!(
            content(&mut s, &id).unwrap().text.unwrap().len(),
            MAX_TEXT_BYTES
        );

        let short = s.insert(text("small"), 2).unwrap();
        assert!(!preview(&mut s, &short).unwrap().text_truncated);
        std::fs::remove_dir_all(dir).ok();
    }

    /// CL-14: a payload that will not come back is a refusal, and the preview
    /// reads that off the row rather than re-discovering it — the inline copy
    /// it would otherwise draw is not what pasting this row would produce.
    #[test]
    fn a_preview_of_an_unavailable_item_refuses() {
        let dir = temp("previewgone");
        let mut s = Store::open(&dir, DEFAULT_BUDGET_BYTES, None);
        let id = s
            .insert(text(&"q".repeat(BLOB_SPILL_BYTES + 10)), 1)
            .unwrap();
        s.flush().unwrap();
        let BlobRef::File(name) = s.get(&id).unwrap().text_blob.clone().unwrap() else {
            panic!("expected a spilled blob");
        };
        std::fs::remove_file(dir.join(BLOB_DIR).join(&name)).unwrap();

        // `open`'s one pass is what notices, as it does for the list.
        let mut s = Store::open(&dir, DEFAULT_BUDGET_BYTES, None);
        let refused = preview(&mut s, &id).unwrap();
        assert!(refused.unavailable);
        assert!(preview(&mut s, "nothing").is_err());
        std::fs::remove_dir_all(dir).ok();
    }

    /// And the reason the preview does not read that blob at all: the inline
    /// copy the row already carries is `BLOB_SPILL_BYTES` long, which is more
    /// than the preview cap, so reading megabytes back to cut them to 16 KiB
    /// would be pure waste.
    const _: () = assert!(BLOB_SPILL_BYTES > MAX_PREVIEW_TEXT_BYTES);

    #[test]
    fn a_preview_reads_the_inline_copy_rather_than_the_blob() {
        let (dir, mut s) = store("previewinline");
        let id = s
            .insert(text(&"q".repeat(BLOB_SPILL_BYTES + 10)), 1)
            .unwrap();
        assert!(s.get(&id).unwrap().text_blob.is_some());

        let p = preview(&mut s, &id).unwrap();
        assert_eq!(p.text.unwrap().len(), MAX_PREVIEW_TEXT_BYTES);
        assert!(p.text_truncated && !p.unavailable);
        std::fs::remove_dir_all(dir).ok();
    }

    /// The thumbnail is the preview, even for a row whose full-size PNG is
    /// still on disk: it is 256 px of JPEG against megabytes of base64.
    #[test]
    fn a_preview_of_an_image_is_the_thumbnail() {
        let (dir, mut s) = store("previewimage");
        let img = image::RgbImage::from_fn(300, 200, |x, _| image::Rgb([x as u8, 20, 90]));
        let mut png = Vec::new();
        image::DynamicImage::ImageRgb8(img)
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();
        let id = s
            .insert(
                Captured {
                    image_png: Some(png),
                    image_source_bytes: 1_000,
                    ..Default::default()
                },
                1,
            )
            .unwrap();

        let p = preview(&mut s, &id).unwrap();
        assert!(p.image.unwrap().starts_with("data:image/jpeg;base64,"));
        assert!(!p.image_too_large);

        // A row from before there were thumbnails: the full PNG stands in for
        // one while it is small, and is named rather than sent when it is not.
        let image = s.index.items[0].image.as_mut().unwrap();
        image.thumb.clear();
        assert!(preview(&mut s, &id)
            .unwrap()
            .image
            .unwrap()
            .starts_with("data:image/png;base64,"));

        let image = s.index.items[0].image.as_mut().unwrap();
        image.bytes = MAX_PREVIEW_IMAGE_BYTES + 1;
        let p = preview(&mut s, &id).unwrap();
        assert!(p.image.is_none() && p.image_too_large);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_thumbnail_fits_inside_the_longest_edge() {
        let img = image::RgbImage::from_fn(900, 300, |_, _| image::Rgb([10, 10, 10]));
        let mut png = Vec::new();
        image::DynamicImage::ImageRgb8(img)
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();
        let (thumb, w, h) = thumbnail(&png).unwrap();
        assert_eq!((w, h), (900, 300), "the recorded size is the original's");
        let decoded = image::load_from_memory(&thumb).unwrap();
        assert!(decoded.width() <= THUMB_EDGE && decoded.height() <= THUMB_EDGE);
        assert_eq!(decoded.width(), THUMB_EDGE, "scaled to the longest edge");
    }

    #[test]
    fn a_file_list_is_capped_at_a_thousand_and_twenty_four() {
        let (dir, mut s) = store("files");
        let files: Vec<String> = (0..MAX_FILES + 50).map(|i| format!("f{i}.txt")).collect();
        let id = s
            .insert(
                Captured {
                    files: Some(files),
                    ..Default::default()
                },
                1,
            )
            .unwrap();
        let item = s.get(&id).unwrap();
        assert_eq!(item.files.as_ref().unwrap().len(), MAX_FILES);
        assert!(item.truncated_by_cap);
        std::fs::remove_dir_all(dir).ok();
    }

    // CL-12 -----------------------------------------------------------------

    #[test]
    fn the_budget_evicts_the_oldest_and_leaves_the_pinned_alone() {
        let dir = temp("budget");
        // The floor is 128 MiB, so the budget test runs at the floor with
        // items sized to suit rather than pretending a 10 MiB budget is legal.
        let mut s = Store::open(&dir, MIN_BUDGET_BYTES, None);
        let item = |n: usize| Captured {
            text: Some(format!("{n}{}", "x".repeat(8 * 1024 * 1024 - 8))),
            ..Default::default()
        };

        let first = s.insert(item(0), 1000).unwrap();
        s.set_pinned(&first, true).unwrap();
        for n in 1..40 {
            s.insert(item(n), 1000 + n as u64).unwrap();
        }

        assert!(
            s.used_bytes() <= MIN_BUDGET_BYTES,
            "the store stays inside its budget"
        );
        assert!(s.get(&first).is_some(), "a pinned item survives eviction");
        assert!(s.counters.evicted > 0, "something was evicted");
        assert!(
            s.len() < 40,
            "the oldest unpinned rows are gone, not every row"
        );
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn eviction_leaves_headroom_rather_than_running_every_insert() {
        let dir = temp("headroom");
        let mut s = Store::open(&dir, MIN_BUDGET_BYTES, None);
        let big = |n: usize| Captured {
            text: Some(format!("{n}{}", "y".repeat(8 * 1024 * 1024 - 8))),
            ..Default::default()
        };
        // Fill past the budget, then count how many of the next inserts have to
        // evict anything at all. CL-12's point is that the 10% headroom buys a
        // run of quiet inserts — the old assertion allowed three evictions in
        // four inserts and would have passed a store that evicted almost every
        // time.
        for n in 0..24 {
            s.insert(big(n), 1000 + n as u64).unwrap();
        }
        assert!(
            s.counters.evicted > 0,
            "the budget is being enforced at all"
        );

        // What headroom actually buys, stated so it does not depend on the item
        // size: an insert that evicts leaves the store under the 90% target
        // rather than at the limit, so quiet inserts follow it.
        let target = (MIN_BUDGET_BYTES as f64 * 0.9) as u64;
        let mut evicting = 0;
        let mut quiet_run = 0;
        let mut longest_quiet_run = 0;
        for n in 24..40 {
            let before = s.counters.evicted;
            s.insert(big(n), 1000 + n as u64).unwrap();
            if s.counters.evicted > before {
                evicting += 1;
                quiet_run = 0;
                assert!(
                    s.used_bytes() <= target,
                    "an eviction left the store at {} bytes, over the {target}-byte target: \
                     it evicted to the limit, which means it will evict again next insert",
                    s.used_bytes()
                );
            } else {
                quiet_run += 1;
                longest_quiet_run = longest_quiet_run.max(quiet_run);
            }
        }

        assert!(evicting > 0, "the budget is still being enforced");
        assert!(
            evicting < 16,
            "eviction ran on every single one of 16 inserts"
        );
        assert!(
            longest_quiet_run >= 1,
            "no insert avoided eviction, so the headroom bought nothing"
        );
        assert!(
            s.used_bytes() <= MIN_BUDGET_BYTES,
            "and the store is still inside its budget"
        );
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn pinning_past_the_ceiling_is_refused_with_the_spec_wording() {
        let dir = temp("pincap");
        let mut s = Store::open(&dir, DEFAULT_BUDGET_BYTES, None);
        let mut ids = Vec::new();
        for n in 0..40 {
            ids.push(
                s.insert(
                    Captured {
                        text: Some(format!("{n}{}", "z".repeat(8 * 1024 * 1024 - 8))),
                        ..Default::default()
                    },
                    1000 + n,
                )
                .unwrap(),
            );
        }
        let mut refused = None;
        for id in &ids {
            if let Err(e) = s.set_pinned(id, true) {
                refused = Some(e);
                break;
            }
        }
        assert_eq!(
            refused.as_deref(),
            Some("you have pinned as much as Flux will hold")
        );
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn the_item_ceiling_comes_from_the_setting_not_the_constant() {
        let dir = temp("maxitems");
        let mut s = Store::open(&dir, DEFAULT_BUDGET_BYTES, None);
        s.set_max_items(3);
        let first = s.insert(text("one"), 1000).unwrap();
        for n in 1..4 {
            s.insert(text(&format!("item {n}")), 1000 + n).unwrap();
        }

        assert_eq!(s.len(), 3, "the fourth insert evicts down to the ceiling");
        assert!(
            s.get(&first).is_none(),
            "the oldest row is the one that goes"
        );
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn age_pruning_spares_pinned_items() {
        let dir = temp("age");
        let mut s = Store::open(&dir, DEFAULT_BUDGET_BYTES, None);
        let old = s
            .insert(text("ancient"), now_ms() - 10 * 86_400_000)
            .unwrap();
        let pinned = s
            .insert(text("ancient but kept"), now_ms() - 10 * 86_400_000)
            .unwrap();
        s.set_pinned(&pinned, true).unwrap();
        let fresh = s.insert(text("today"), now_ms()).unwrap();

        s.set_max_age_days(Some(7));

        assert!(s.get(&old).is_none(), "the old unpinned row is pruned");
        assert!(s.get(&pinned).is_some(), "pinning survives the age policy");
        assert!(s.get(&fresh).is_some());
        std::fs::remove_dir_all(dir).ok();
    }

    // CL-10 / PA-43 ---------------------------------------------------------

    #[test]
    fn the_store_round_trips_through_the_sealed_index() {
        let dir = temp("roundtrip");
        let mut s = Store::open(&dir, DEFAULT_BUDGET_BYTES, None);
        let id = s.insert(text("the sentinel string"), 42).unwrap();
        s.flush().unwrap();
        drop(s);

        let mut reopened = Store::open(&dir, DEFAULT_BUDGET_BYTES, None);
        assert_eq!(reopened.len(), 1);
        assert_eq!(
            content(&mut reopened, &id).unwrap().text.as_deref(),
            Some("the sentinel string")
        );
        std::fs::remove_dir_all(dir).ok();
    }

    /// PA-43's own acceptance: copy a known sentinel, then grep the file for
    /// it. On Windows this is DPAPI; off Windows the seal is a no-op and the
    /// assertion would be false, so it runs where it means something.
    #[test]
    #[cfg(windows)]
    fn the_sentinel_is_not_readable_in_the_file() {
        let dir = temp("sealed");
        let mut s = Store::open(&dir, DEFAULT_BUDGET_BYTES, None);
        s.insert(text("correct-horse-battery-staple"), 1).unwrap();
        s.flush().unwrap();

        let bytes = std::fs::read(dir.join(INDEX_FILE)).unwrap();
        let needle = b"correct-horse-battery-staple";
        assert!(
            !bytes.windows(needle.len()).any(|w| w == needle),
            "the copied string is in the store file in the clear"
        );
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    #[cfg(windows)]
    fn sealing_round_trips() {
        let plain = b"a clipboard payload".to_vec();
        let sealed = seal(&plain).unwrap();
        assert_ne!(sealed, plain);
        assert_eq!(unseal(&sealed).unwrap(), plain);
    }

    #[test]
    #[cfg(windows)]
    fn a_blob_is_sealed_on_disk_too() {
        let dir = temp("blobseal");
        let mut s = Store::open(&dir, DEFAULT_BUDGET_BYTES, None);
        let body = format!("{}SECRETMARKER", "a".repeat(BLOB_SPILL_BYTES));
        let id = s.insert(text(&body), 1).unwrap();
        let item = s.get(&id).unwrap();
        let BlobRef::File(name) = item.text_blob.as_ref().unwrap() else {
            panic!("a payload over the spill threshold should be its own file");
        };
        assert!(
            name.starts_with(&id),
            "blob names are the item id, not the content"
        );
        let raw = std::fs::read(dir.join(BLOB_DIR).join(name)).unwrap();
        assert!(
            !raw.windows(12).any(|w| w == b"SECRETMARKER"),
            "the blob is in the clear on disk"
        );
        std::fs::remove_dir_all(dir).ok();
    }

    // CL-14 -----------------------------------------------------------------

    #[test]
    fn a_corrupt_index_is_kept_aside_and_the_store_still_opens() {
        let dir = temp("corrupt");
        let mut s = Store::open(&dir, DEFAULT_BUDGET_BYTES, None);
        s.insert(text("something"), 1).unwrap();
        s.flush().unwrap();
        drop(s);

        // Truncate the sealed index mid-file, which is what a bad shutdown
        // during a write looks like from the outside.
        let path = dir.join(INDEX_FILE);
        let bytes = std::fs::read(&path).unwrap();
        std::fs::write(&path, &bytes[..bytes.len() / 2]).unwrap();

        let recovered = Store::open(&dir, DEFAULT_BUDGET_BYTES, None);
        assert!(recovered.is_empty());
        // Truncated sealed bytes do not unseal at all on Windows, which is
        // §2.5's DPAPI row; off-Windows `unseal` is a passthrough, so the same
        // bytes reach `serde_json` and fail there instead. Both are recoveries
        // and each gets its own sentence.
        assert_eq!(
            recovered.recovered,
            Some(if cfg!(windows) {
                Recovery::Undecryptable
            } else {
                Recovery::Unreadable
            })
        );
        assert!(dir.join("clip.db.bak").exists(), "the bytes are kept");
        std::fs::remove_dir_all(dir).ok();
    }

    /// CL-14's own half: bytes that decrypt and will not parse.
    #[test]
    fn an_index_that_decrypts_but_will_not_parse_is_the_other_recovery() {
        let dir = temp("unparseable");
        let _ = std::fs::create_dir_all(&dir);
        std::fs::write(dir.join(INDEX_FILE), seal(b"{not json").unwrap()).unwrap();

        let recovered = Store::open(&dir, DEFAULT_BUDGET_BYTES, None);
        assert!(recovered.is_empty());
        assert_eq!(recovered.recovered, Some(Recovery::Unreadable));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_missing_blob_marks_one_item_rather_than_failing_the_query() {
        let dir = temp("blobgone");
        let mut s = Store::open(&dir, DEFAULT_BUDGET_BYTES, None);
        let big = s
            .insert(text(&"q".repeat(BLOB_SPILL_BYTES + 10)), 1)
            .unwrap();
        let small = s.insert(text("still fine"), 2).unwrap();

        let BlobRef::File(name) = s.get(&big).unwrap().text_blob.clone().unwrap() else {
            panic!("expected a spilled blob");
        };
        std::fs::remove_file(dir.join(BLOB_DIR).join(&name)).unwrap();

        // The read is what notices — the list path does not stat 10,000 blobs
        // on every keystroke — and what it notices, it records.
        assert!(content(&mut s, &big).unwrap().unavailable);

        let rows = search(&s, "", 50);
        assert_eq!(rows.len(), 2, "the query still returns every row");
        assert!(
            rows.iter().find(|r| r.id == big).unwrap().unavailable,
            "and the row says so from then on, without another stat"
        );
        assert!(!rows.iter().find(|r| r.id == small).unwrap().unavailable);
        assert_eq!(
            content(&mut s, &small).unwrap().text.as_deref(),
            Some("still fine"),
            "the other items still read"
        );
        std::fs::remove_dir_all(dir).ok();
    }

    /// The other half of the caching: a blob that goes missing while the app is
    /// not running is caught by the one pass `open` makes, so the row is right
    /// before anybody clicks it.
    #[test]
    fn a_blob_that_vanished_while_the_app_was_off_is_noticed_at_open() {
        let dir = temp("gonebetween");
        let mut s = Store::open(&dir, DEFAULT_BUDGET_BYTES, None);
        let id = s
            .insert(text(&"v".repeat(BLOB_SPILL_BYTES + 10)), 1)
            .unwrap();
        s.flush().unwrap();
        let BlobRef::File(name) = s.get(&id).unwrap().text_blob.clone().unwrap() else {
            panic!("expected a spilled blob");
        };
        drop(s);

        std::fs::remove_file(dir.join(BLOB_DIR).join(&name)).unwrap();

        let reopened = Store::open(&dir, DEFAULT_BUDGET_BYTES, None);
        assert!(
            search(&reopened, "", 10)[0].unavailable,
            "the row is marked from the first listing"
        );
        std::fs::remove_dir_all(dir).ok();
    }

    // Pin, delete, clear ----------------------------------------------------

    #[test]
    fn pinned_rows_sort_above_newer_unpinned_ones() {
        let (dir, mut s) = store("sort");
        let old = s.insert(text("old but pinned"), 1).unwrap();
        s.insert(text("new"), 2).unwrap();
        s.set_pinned(&old, true).unwrap();
        let rows = search(&s, "", 10);
        assert_eq!(rows[0].id, old);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn pinning_survives_a_reopen() {
        let dir = temp("pinsurvive");
        let mut s = Store::open(&dir, DEFAULT_BUDGET_BYTES, None);
        let id = s.insert(text("keep me"), 1).unwrap();
        s.set_pinned(&id, true).unwrap();
        s.flush().unwrap();
        drop(s);

        let reopened = Store::open(&dir, DEFAULT_BUDGET_BYTES, None);
        assert!(reopened.get(&id).unwrap().pinned);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn deleting_takes_the_blob_with_it() {
        let dir = temp("delete");
        let mut s = Store::open(&dir, DEFAULT_BUDGET_BYTES, None);
        let id = s
            .insert(text(&"w".repeat(BLOB_SPILL_BYTES + 10)), 1)
            .unwrap();
        let BlobRef::File(name) = s.get(&id).unwrap().text_blob.clone().unwrap() else {
            panic!("expected a spilled blob");
        };
        assert!(dir.join(BLOB_DIR).join(&name).exists());
        s.delete(&id).unwrap();
        assert!(!dir.join(BLOB_DIR).join(&name).exists());
        assert!(s.delete(&id).is_err(), "deleting twice says it is gone");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn clearing_leaves_no_rows_and_no_blob_files() {
        let dir = temp("clear");
        let mut s = Store::open(&dir, DEFAULT_BUDGET_BYTES, None);
        let id = s
            .insert(text(&"e".repeat(BLOB_SPILL_BYTES + 10)), 1)
            .unwrap();
        s.set_pinned(&id, true).unwrap();
        s.insert(text("small"), 2).unwrap();
        s.clear();
        s.flush().unwrap();

        assert!(s.is_empty(), "pinned items are cleared too");
        let left: Vec<_> = std::fs::read_dir(dir.join(BLOB_DIR))
            .unwrap()
            .flatten()
            .collect();
        assert!(left.is_empty(), "no blob files survive a clear");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn search_finds_by_text_and_by_source() {
        let (dir, mut s) = store("search");
        s.insert(
            Captured {
                text: Some("the quick brown fox".into()),
                source_exe: Some("code.exe".into()),
                ..Default::default()
            },
            1,
        )
        .unwrap();
        s.insert(text("something else"), 2).unwrap();

        assert_eq!(
            search(&s, "BROWN", 10).len(),
            1,
            "search is case-insensitive"
        );
        assert_eq!(search(&s, "code.exe", 10).len(), 1);
        assert_eq!(search(&s, "", 10).len(), 2);
        assert_eq!(search(&s, "", 1).len(), 1, "the limit holds");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn ids_sort_by_creation_time() {
        let a = new_ulid(1_700_000_000_000);
        let b = new_ulid(1_700_000_001_000);
        assert!(a < b, "{a} should sort before {b}");
        assert_eq!(a.len(), 26);
        assert_ne!(new_ulid(1), new_ulid(1), "same millisecond, different id");
    }

    #[test]
    fn turning_capture_off_with_the_checkbox_leaves_nothing() {
        let dir = temp("destroy");
        let mut s = Store::open(&dir, DEFAULT_BUDGET_BYTES, None);
        s.insert(text(&"r".repeat(BLOB_SPILL_BYTES + 10)), 1)
            .unwrap();
        s.flush().unwrap();
        s.destroy();

        assert!(s.is_empty());
        assert!(!dir.join(INDEX_FILE).exists(), "no index file is left");
        assert!(
            std::fs::read_dir(dir.join(BLOB_DIR))
                .unwrap()
                .flatten()
                .next()
                .is_none(),
            "no blob files are left"
        );
        std::fs::remove_dir_all(dir).ok();
    }

    /// The prune thread must end when the app does. An hour-long sleep cannot
    /// be interrupted; this wait can, and `shutdown` depends on it.
    #[test]
    fn a_stopped_pruner_wakes_out_of_its_interval_at_once() {
        let pruner = std::sync::Arc::new(Pruner::new());
        let stopper = pruner.clone();
        let started = std::time::Instant::now();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(20));
            stopper.stop();
        });
        assert_eq!(
            pruner.wait(std::time::Duration::from_secs(3_600)),
            Prune::Stopping
        );
        assert!(
            started.elapsed() < std::time::Duration::from_secs(30),
            "the wait sat out the whole hour"
        );
        // And it stays stopped: a loop that called `wait` again would spin
        // rather than park, so the caller has to return on `Stopping`.
        assert_eq!(
            pruner.wait(std::time::Duration::from_secs(3_600)),
            Prune::Stopping
        );
    }

    /// An interval that passes with no stop is a prune, not a shutdown.
    #[test]
    fn an_elapsed_interval_is_due() {
        let pruner = Pruner::new();
        assert_eq!(pruner.wait(std::time::Duration::from_millis(5)), Prune::Due);
    }
}
