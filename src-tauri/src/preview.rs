//! Quick Look's backend — one command that describes a file well enough for the
//! overlay to draw it, and never well enough to run it (04, QL-1…QL-15).
//!
//! # The trust boundary
//!
//! The webview may only ask about paths it was given: every `file:` result row
//! carries the path the recents ledger, the index or Windows Search put in it,
//! and `QuickLook.tsx` strips that path off the highlighted row's key. Nothing
//! in the frontend composes a path of its own, and nothing here trusts that.
//!
//! What this side enforces, before it touches the disk (`validate_path`):
//!
//! * absolute, drive-qualified or a plain UNC share — a relative path would
//!   resolve against whatever the process' current directory happens to be;
//! * no `..` and no `.` component, so a path cannot walk out of the tree the
//!   row named;
//! * no device namespace (`\\?\`, `\\.\`) — those reach `\\.\PhysicalDrive0`
//!   and the volume handles the indexer service is the only thing allowed to
//!   open (PA-52);
//! * no wildcard or shell metacharacter, which a legitimate row never has and
//!   an injected string usually does.
//!
//! And what it never does, whatever the path says: execute, open with the
//! registered application, parse an Office document, or write anything. Every
//! branch below either reads bytes, lists a directory, asks the shell for a
//! cached thumbnail, or hands the frontend a URL for an element to stream
//! (QL-15).
//!
//! # The asset protocol is granted per file, never per tree (PA-55)
//!
//! An `http://asset.localhost/...` request is served by Tauri's own protocol
//! handler and reaches none of the checks above — so the *scope* is the
//! boundary, not this file. `tauri.conf.json` therefore keeps the icon cache and
//! nothing else, and the four classes that must reach the webview by URL
//! (image, PDF, video, audio) are granted one path at a time, here, after
//! `validate_path` and the classification have both passed.
//!
//! **Grants are allow-only, and a grant lasts until the process exits.**
//! `Scope::forbid_file` appends to a forbidden list that `is_allowed` consults
//! first and that has no removal API (`tauri` 2.11), so a "revoked" path is dead
//! for the life of the process and a later `allow_file` on it does nothing —
//! which made every file previewed once un-previewable after the next hide. So
//! nothing here forbids, and the ledger below is a deduplicator, not a security
//! control: without it every re-preview would push another pattern onto Tauri's
//! allowed list, which is walked on every `is_allowed`. Nor is the ledger ever
//! emptied — it is per-process and bounded by the number of distinct paths the
//! session previewed, and emptying it would only re-`allow_file` paths that are
//! already allowed.
//!
//! The residual is stated rather than hidden: a path granted for a preview stays
//! servable over `http://asset.localhost` until Flux exits. Grant *lifetime* was
//! never the load-bearing control — a renderer that can run script can ask
//! `preview_file` for a fresh grant on any path `validate_path` admits. What the
//! narrow static scope buys is that a path Flux was never asked to preview is
//! not servable at all, and that property is untouched by dropping `forbid_file`.
//!
//! `grant` still returns whether the scope will *actually* serve the path,
//! asking the scope rather than trusting the ledger; a `false` falls through to
//! the shell thumbnail and then to the metadata card (QL-8 → QL-10), which is
//! the same degradation every undecodable file already gets. It is never a blank
//! pane (PS-16).

use std::collections::HashSet;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, UNIX_EPOCH};

use serde::Serialize;

/// Text, code and Markdown are read whole up to this (QL-11). Past it the file
/// is shown head-and-tail, which is what makes a 2 GB log open instantly.
pub const TEXT_CAP: u64 = 2 * 1024 * 1024;
/// The head slice of an over-cap text file.
pub const HEAD_CAP: usize = 1024 * 1024;
/// The tail slice of an over-cap text file.
pub const TAIL_CAP: usize = 256 * 1024;
/// Over this, an image is described by its shell thumbnail rather than handed
/// to the webview to decode (QL-11).
pub const IMAGE_CAP: u64 = 128 * 1024 * 1024;
/// Decoded pixels, over which the webview is not asked to decode an image
/// however small the file is (QL-11). A 100 MP PNG is a few megabytes on disk
/// and 400 MB of RGBA in the renderer.
pub const PIXEL_CAP: u64 = 100_000_000;
/// How many children a folder preview lists (QL-9).
pub const FOLDER_CAP: usize = 200;
/// What the uncached shell thumbnail extraction is given before the preview
/// falls through to the metadata card (QL-8).
pub const THUMBNAIL_TIMEOUT: Duration = Duration::from_secs(2);
/// The shell icon on the metadata card (QL-10).
const ICON_PX: i32 = 96;
/// The header read that decides a file whose extension lies (QL-4).
const SNIFF: usize = 4096;

/// What the file is, before any of it has been read.
///
/// Kept separate from the renderer so the routing table is testable without a
/// filesystem: `classify` is a pure function of an extension and 4 KB of bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Class {
    Image,
    /// An image format WebView2 will not decode — the shell draws it instead.
    ImageOpaque,
    Pdf,
    Text,
    Markdown,
    Video,
    Audio,
    /// Office and unsupported media containers: described, never opened.
    Opaque,
    /// `zip 7z rar tar gz` — the metadata card and nothing else. QL-4 makes
    /// entry listing a non-goal, and an archive's shell thumbnail is the
    /// generic folder-with-a-zip glyph, which tells the user nothing the icon on
    /// the card does not.
    Archive,
    Folder,
    Unknown,
}

/// Metadata every variant carries (QL-10, QL-14's summary line).
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct FileMeta {
    pub path: String,
    pub name: String,
    /// Lower-case, without the dot. Empty for an extensionless file.
    pub extension: String,
    pub size_bytes: u64,
    pub created_ms: Option<u64>,
    pub modified_ms: Option<u64>,
    pub accessed_ms: Option<u64>,
    pub read_only: bool,
    pub hidden: bool,
    pub system: bool,
    pub is_dir: bool,
    /// The shell's 96 px icon as a PNG data URL (QL-10). Filled in only for the
    /// previews that draw the metadata card, because it is a shell round trip
    /// and every other renderer would pay for a picture it never shows.
    pub icon_data_url: Option<String>,
    /// The version resource's product name, for an `.exe` or a `.dll` (QL-10).
    pub product_name: Option<String>,
    /// The version resource's product version, for an `.exe` or a `.dll`.
    pub product_version: Option<String>,
}

/// One child of a previewed folder (QL-9).
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct FolderEntry {
    pub name: String,
    pub is_dir: bool,
    /// `None` for a directory: a recursive size is unbounded work for a
    /// preview, and the number would be wrong while it computed (QL-9).
    pub size_bytes: Option<u64>,
    pub modified_ms: Option<u64>,
}

/// Which element streams a media URL.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum MediaKind {
    Video,
    Audio,
}

/// The renderable half of a preview. Tagged by `type`, so the frontend switches
/// on one field and TypeScript can make the union exhaustive.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum PreviewBody {
    /// `body` is the file, or its first `HEAD_CAP` bytes when `truncated_head`
    /// is set; `tail` is the last `TAIL_CAP` bytes when `truncated_tail` is.
    /// The divider the frontend draws between them reads `omitted_bytes`.
    Text {
        body: String,
        tail: Option<String>,
        truncated_head: bool,
        truncated_tail: bool,
        omitted_bytes: u64,
        total_bytes: u64,
        /// A highlight.js language id from the curated set, or `None` to let
        /// the chunk auto-detect.
        language_hint: Option<String>,
    },
    /// Markdown source. Rendered with raw HTML disabled, `R` toggles to the
    /// source rendered through the code path above (QL-7).
    ///
    /// Head-and-tail over the cap, exactly as `Text` is: QL-11's row covers
    /// "text / code / markdown" in one, so an over-cap `.md` gets the same two
    /// slices and the same divider rather than a silently amputated document.
    Markdown {
        body: String,
        tail: Option<String>,
        truncated_head: bool,
        truncated_tail: bool,
        omitted_bytes: u64,
        total_bytes: u64,
    },
    /// Streamed by an `<img>` over the asset protocol — never inlined, so an
    /// SVG cannot execute (QL-4, QL-15).
    Image {
        url: String,
    },
    /// WebView2's own viewer in an iframe (QL-5).
    ///
    /// `thumbnail_data_url` is page 1 out of the shell's cache, carried so the
    /// 1500 ms fallback has a picture to show beside "Open in your PDF reader"
    /// rather than a bare refusal. Cache-only, so it costs no disk work on a
    /// path with a 600 ms budget; `None` when the cache has never seen the file.
    Pdf {
        url: String,
        thumbnail_data_url: Option<String>,
    },
    Media {
        url: String,
        kind: MediaKind,
    },
    Folder {
        entries: Vec<FolderEntry>,
        /// The true child count, which the footer states ("200 of 4,312").
        total: usize,
    },
    /// The Windows thumbnail cache's answer for an Office document or an image
    /// the webview cannot decode (QL-8).
    Thumbnail {
        png_data_url: String,
    },
    /// The terminal case: the metadata card, with the reason it is all there
    /// is (QL-10, PS-16). Never an empty panel and never a spinner.
    Unavailable {
        reason: String,
    },
}

/// What `preview_file` answers with. Metadata is on the envelope rather than in
/// each variant, which is how QL-10's card can be drawn under any of them.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Preview {
    pub meta: FileMeta,
    pub body: PreviewBody,
}

/// Extensions routed by name alone (QL-4). The sniff below only gets a say when
/// the extension is unknown or claims something the bytes contradict.
fn class_for_extension(ext: &str) -> Option<Class> {
    Some(match ext {
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "avif" | "svg" => Class::Image,
        // WebView2 decodes none of these, so the shell draws them (QL-4).
        "ico" | "tif" | "tiff" | "heic" | "heif" | "cr2" | "nef" | "arw" | "dng" => {
            Class::ImageOpaque
        }
        "pdf" => Class::Pdf,
        "md" | "markdown" | "mdx" => Class::Markdown,
        "mp4" | "m4v" | "webm" | "mov" => Class::Video,
        "mp3" | "m4a" | "wav" | "flac" | "ogg" | "opus" => Class::Audio,
        // Containers WebView2 will not play, and documents Flux never renders.
        "mkv" | "avi" | "wmv" | "flv" | "ts" | "docx" | "xlsx" | "pptx" | "doc" | "xls" | "ppt"
        | "odt" | "one" | "msg" => Class::Opaque,
        // QL-4: archives are metadata only in v1.
        "zip" | "7z" | "rar" | "tar" | "gz" => Class::Archive,
        // Everything the highlighter has a language for is text, and so is the
        // list below it of text files that get no highlighting.
        _ if language_hint(ext).is_some() || TEXT_EXTRA.contains(&ext) => Class::Text,
        _ => return None,
    })
}

/// Text extensions with no highlighter of their own.
const TEXT_EXTRA: &[&str] = &[
    "txt",
    "log",
    "csv",
    "tsv",
    "text",
    "cfg",
    "conf",
    "env",
    "lock",
    "gitignore",
    "editorconfig",
    "properties",
    "srt",
    "vtt",
    "tex",
    "r",
    "lua",
    "pl",
    "m",
    "asm",
    "bat",
    "cmd",
    "vb",
    "vbs",
    "gradle",
    "make",
    "mk",
    "dockerfile",
    "gitattributes",
    "npmrc",
    "nvmrc",
];

/// The curated highlight.js language set (QL-6) — 25 languages, keyed by the
/// extensions that reach them. The same list is mirrored in
/// `src/lib/preview/languages.ts`, which builds the lazy chunk; a test on each
/// side keeps them the same length.
pub fn language_hint(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "js" | "mjs" | "cjs" => "javascript",
        "ts" | "mts" | "cts" => "typescript",
        "tsx" => "typescript",
        "jsx" => "javascript",
        "json" | "jsonc" => "json",
        "rs" => "rust",
        "py" | "pyw" => "python",
        "go" => "go",
        "c" | "h" => "c",
        "cpp" | "cc" | "cxx" | "hpp" | "hh" => "cpp",
        "cs" => "csharp",
        "java" => "java",
        "kt" | "kts" => "kotlin",
        "swift" => "swift",
        "rb" => "ruby",
        "php" => "php",
        "sql" => "sql",
        "sh" | "bash" | "zsh" => "bash",
        "ps1" | "psm1" | "psd1" => "powershell",
        "yml" | "yaml" => "yaml",
        "toml" => "toml",
        "xml" | "svgz" | "plist" | "csproj" | "xaml" => "xml",
        "html" | "htm" => "xml",
        "css" => "css",
        "scss" | "sass" => "scss",
        "diff" | "patch" => "diff",
        "ini" => "ini",
        _ => return None,
    })
}

/// A fixed magic-number table — no crate, per QL-4.
fn sniff(header: &[u8]) -> Option<Class> {
    const MAGIC: &[(&[u8], Class)] = &[
        (b"\x89PNG\r\n\x1a\n", Class::Image),
        (b"\xff\xd8\xff", Class::Image),
        (b"GIF87a", Class::Image),
        (b"GIF89a", Class::Image),
        (b"BM", Class::Image),
        (b"%PDF-", Class::Pdf),
        (b"PK\x03\x04", Class::Archive),
        (b"Rar!\x1a\x07", Class::Archive),
        (b"7z\xbc\xaf\x27\x1c", Class::Archive),
        (b"\x1f\x8b", Class::Archive),
        (b"MZ", Class::Unknown),
        (b"\x00\x00\x01\x00", Class::ImageOpaque),
        (b"II*\x00", Class::ImageOpaque),
        (b"MM\x00*", Class::ImageOpaque),
        (b"OggS", Class::Audio),
        (b"fLaC", Class::Audio),
        (b"ID3", Class::Audio),
    ];
    for (magic, class) in MAGIC {
        if header.starts_with(magic) {
            return Some(*class);
        }
    }
    // RIFF containers name themselves at byte 8.
    if header.len() >= 12 && header.starts_with(b"RIFF") {
        return match &header[8..12] {
            b"WEBP" => Some(Class::Image),
            b"WAVE" => Some(Class::Audio),
            b"AVI " => Some(Class::Opaque),
            _ => None,
        };
    }
    // ISO base media: `ftyp` at byte 4. `M4A`/`mp4a` is audio, the rest video.
    if header.len() >= 12 && &header[4..8] == b"ftyp" {
        return Some(if header[8..12].starts_with(b"M4A") {
            Class::Audio
        } else {
            Class::Video
        });
    }
    if looks_textual(header) {
        return Some(Class::Text);
    }
    None
}

/// True when a header decodes as UTF-8 or UTF-16 text (QL-4's content sniff).
///
/// A BOM settles it outright. Without one, the test is that the bytes hold no
/// NUL and decode as UTF-8 — the last few bytes are allowed to be a truncated
/// multi-byte sequence, because the header is a slice of a larger file.
pub fn looks_textual(header: &[u8]) -> bool {
    if header.is_empty() {
        return true;
    }
    if header.starts_with(&[0xEF, 0xBB, 0xBF])
        || header.starts_with(&[0xFF, 0xFE])
        || header.starts_with(&[0xFE, 0xFF])
    {
        return true;
    }
    if header.contains(&0) {
        return false;
    }
    match std::str::from_utf8(header) {
        Ok(_) => true,
        // Only a cut multi-byte character at the very end is forgiven.
        Err(e) => e.error_len().is_none() && header.len() - e.valid_up_to() < 4,
    }
}

/// Extension first, bytes second (QL-4).
///
/// The sniff overrules the extension only where believing the extension would
/// be a mistake — a `.txt` that is a PNG, an extensionless file — and never for
/// Markdown, whose "magic" is that somebody named it `.md`.
pub fn classify(ext: &str, header: &[u8], is_dir: bool) -> Class {
    if is_dir {
        return Class::Folder;
    }
    let named = class_for_extension(ext);
    let sniffed = sniff(header);
    match (named, sniffed) {
        (Some(Class::Markdown), _) => Class::Markdown,
        // A named text extension whose bytes are plainly binary is a lie worth
        // catching: the file gets the sniff's answer.
        (Some(Class::Text), Some(other)) if other != Class::Text => other,
        (Some(named), _) => named,
        (None, Some(sniffed)) => sniffed,
        (None, None) => Class::Unknown,
    }
}

/// How a file's bytes are to be read, decided once from its first three bytes.
///
/// It has to be decided once and applied to every slice: only the head carries
/// the BOM, so a tail read from the end of a UTF-16 file has nothing in it that
/// says what it is, and decoding that slice as UTF-8 turns it into NUL-strewn
/// mojibake (QL-11's tail on a UTF-16 log).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Encoding {
    Utf8,
    Utf16Le,
    Utf16Be,
}

/// The encoding a file's head names, or UTF-8 when it names none.
pub fn encoding_of(head: &[u8]) -> Encoding {
    if head.starts_with(&[0xFF, 0xFE]) {
        Encoding::Utf16Le
    } else if head.starts_with(&[0xFE, 0xFF]) {
        Encoding::Utf16Be
    } else {
        Encoding::Utf8
    }
}

/// Decodes one slice in a known encoding, dropping a BOM if the slice opens
/// with one.
///
/// Lossy on purpose: a preview of a file with one bad byte is a preview with
/// one replacement character in it, not a refusal.
pub fn decode_with(encoding: Encoding, bytes: &[u8]) -> String {
    match encoding {
        Encoding::Utf16Le => decode_utf16(
            bytes.strip_prefix(&[0xFF, 0xFE]).unwrap_or(bytes),
            u16::from_le_bytes,
        ),
        Encoding::Utf16Be => decode_utf16(
            bytes.strip_prefix(&[0xFE, 0xFF]).unwrap_or(bytes),
            u16::from_be_bytes,
        ),
        Encoding::Utf8 => {
            let body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
            String::from_utf8_lossy(body).into_owned()
        }
    }
}

fn decode_utf16(bytes: &[u8], unit: fn([u8; 2]) -> u16) -> String {
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| unit(*pair))
        .collect();
    String::from_utf16_lossy(&units)
}

/// `encodeURIComponent`, so `asset_url` produces byte-for-byte what
/// `convertFileSrc` produces on the frontend. The unreserved set is JS'.
fn encode_uri_component(s: &str) -> String {
    const KEEP: &[u8] = b"-_.!~*'()";
    let mut out = String::with_capacity(s.len());
    for byte in s.as_bytes() {
        if byte.is_ascii_alphanumeric() || KEEP.contains(byte) {
            out.push(*byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// The asset-protocol URL for a path, as WebView2 sees it.
///
/// Tauri serves the asset protocol on Windows from `http://asset.localhost`,
/// and this is the same string `@tauri-apps/api/core`'s `convertFileSrc`
/// builds. Built here rather than on the frontend so the renderer never holds a
/// path it could compose something else from — it holds a URL and nothing else.
/// PA-53's CSP admits it under `img-src`/`media-src` as `http://asset.localhost`.
///
/// Takes the `Path` the grant was issued for rather than the metadata's string,
/// so the URL the webview is handed and the path the scope was told about
/// cannot come apart.
pub fn asset_url(path: &Path) -> String {
    format!(
        "http://asset.localhost/{}",
        encode_uri_component(&path.to_string_lossy())
    )
}

/// The runtime asset-protocol scope, as the two calls this file makes of it.
///
/// A trait rather than `tauri::scope::fs::Scope` directly so the grant ledger
/// can be exercised without an `AppHandle` — the tests below drive a
/// `MemoryScope`. There is no `forbid`: PA-55 is allow-only, because Tauri's
/// forbidden list has no removal (module header).
pub trait AssetScope {
    fn allow(&self, path: &Path);
    fn is_allowed(&self, path: &Path) -> bool;
}

impl AssetScope for tauri::scope::fs::Scope {
    fn allow(&self, path: &Path) {
        if let Err(e) = self.allow_file(path) {
            tracing::warn!(?path, error = %e, "preview: asset grant refused");
        }
    }
    fn is_allowed(&self, path: &Path) -> bool {
        tauri::scope::fs::Scope::is_allowed(self, path)
    }
}

/// PA-55's grant ledger: the paths this session has already handed the asset
/// protocol.
///
/// This is a **deduplication ledger, not a security control**. Nothing is ever
/// withdrawn from it and it is never emptied — a granted path stays servable
/// until the process exits, so forgetting one would only make the next preview
/// re-`allow_file` a path that is already allowed — and its only job is to keep
/// a re-preview from pushing a second copy of the same pattern onto Tauri's
/// allowed list, which is walked on every `is_allowed`. It is therefore
/// unbounded and unordered: a plain set of the paths already spoken for, one
/// entry per distinct path this process has previewed.
#[derive(Default)]
pub struct PreviewGrants(Mutex<HashSet<PathBuf>>);

impl PreviewGrants {
    /// Grant one path, telling the scope about it only the first time.
    ///
    /// Returns whether the scope will *actually* serve it, which is asked of the
    /// scope rather than inferred from the ledger. A `false` is not an error:
    /// the caller falls through to the shell thumbnail and then to the metadata
    /// card.
    pub fn grant(&self, scope: &dyn AssetScope, path: &Path) -> bool {
        {
            let mut granted = self.0.lock().unwrap_or_else(|e| e.into_inner());
            if granted.insert(path.to_path_buf()) {
                scope.allow(path);
            }
        }
        scope.is_allowed(path)
    }

    /// How many paths the ledger remembers, for a test.
    #[cfg(test)]
    pub fn remembered(&self) -> usize {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).len()
    }
}

/// QL-3's backend half: the newest generation the command has been asked for.
///
/// The frontend already drops a late answer; this stops the *read* as well, so
/// twenty arrow presses in 200 ms cost one completed read rather than twenty.
#[derive(Default)]
pub struct Generations(AtomicU64);

impl Generations {
    /// Record that generation `n` has been asked for.
    pub fn begin(&self, n: u64) {
        self.0.fetch_max(n, Ordering::SeqCst);
    }

    /// True once a newer generation has been asked for — checked between the
    /// two seeks of a capped read and either side of the classification.
    pub fn superseded(&self, n: u64) -> bool {
        self.0.load(Ordering::SeqCst) > n
    }
}

/// Everything `preview_path` needs from the app, so the routing stays testable.
#[derive(Default)]
pub struct PreviewState {
    pub grants: PreviewGrants,
    pub generations: Generations,
}

/// Why a path was refused. The frontend never shows these — a refusal is a bug
/// in the caller, not something a user can provoke — but the message is what
/// makes it obvious in a log.
pub fn validate_path(raw: &str) -> Result<PathBuf, String> {
    if raw.is_empty() {
        return Err("empty path".into());
    }
    if raw.len() > 32_000 {
        return Err("path too long".into());
    }
    // Windows accepts either separator in a device-namespace prefix, so the
    // prefix test is made against one spelling of the path rather than four.
    let separators_normalised = raw.replace('/', "\\");
    if separators_normalised.starts_with("\\\\?\\") || separators_normalised.starts_with("\\\\.\\")
    {
        return Err("device namespace paths are not previewable".into());
    }
    if raw.contains('\0') {
        return Err("path contains a NUL".into());
    }
    // A wildcard or a redirection character never appears in a path a result
    // row carries, and is the shape an injected string has.
    if raw.contains(['*', '?', '<', '>', '|', '"']) {
        return Err("path contains a wildcard or shell metacharacter".into());
    }
    let path = PathBuf::from(raw);
    for component in path.components() {
        match component {
            Component::ParentDir => return Err("path contains ..".into()),
            Component::CurDir => return Err("path contains .".into()),
            _ => {}
        }
    }
    // `RootDir` alone (`\foo`) is drive-relative, which resolves against the
    // process' current drive — not the path the row named.
    // A drive letter and a UNC share are both `Prefix` components; `RootDir`
    // without one is not.
    // And a prefix alone is not enough: `C:foo` is relative to that drive's
    // current directory. `is_absolute` needs the root after a drive letter.
    let rooted =
        matches!(path.components().next(), Some(Component::Prefix(_))) && path.is_absolute();
    if !rooted {
        return Err("path is not absolute".into());
    }
    Ok(path)
}

fn ms(time: std::io::Result<std::time::SystemTime>) -> Option<u64> {
    time.ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as u64)
}

/// The metadata card's contents, read once (QL-10).
pub fn meta_for(path: &Path) -> FileMeta {
    let md = std::fs::metadata(path).ok();
    let attributes = md.as_ref().map(attributes).unwrap_or_default();
    FileMeta {
        path: path.to_string_lossy().into_owned(),
        name: path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| path.to_string_lossy().into_owned()),
        extension: path
            .extension()
            .map(|e| e.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default(),
        size_bytes: md.as_ref().map(|m| m.len()).unwrap_or_default(),
        created_ms: md.as_ref().and_then(|m| ms(m.created())),
        modified_ms: md.as_ref().and_then(|m| ms(m.modified())),
        accessed_ms: md.as_ref().and_then(|m| ms(m.accessed())),
        read_only: attributes.0,
        hidden: attributes.1,
        system: attributes.2,
        is_dir: md.as_ref().is_some_and(|m| m.is_dir()),
        // Filled in by `preview_path` for the metadata card alone (QL-10).
        icon_data_url: None,
        product_name: None,
        product_version: None,
    }
}

/// `(read_only, hidden, system)` — QL-10's attribute row.
fn attributes(md: &std::fs::Metadata) -> (bool, bool, bool) {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const HIDDEN: u32 = 0x2;
        const SYSTEM: u32 = 0x4;
        let bits = md.file_attributes();
        (
            md.permissions().readonly(),
            bits & HIDDEN != 0,
            bits & SYSTEM != 0,
        )
    }
    #[cfg(not(windows))]
    {
        (md.permissions().readonly(), false, false)
    }
}

/// Where one child sorts: directories first, then name, case-folded (QL-9).
///
/// `Ord` is the *display* order, so the greatest rank is the entry a capped
/// listing drops first — which is what makes the heap below a bounded top-N.
#[derive(PartialEq, Eq)]
struct Rank {
    is_dir: bool,
    folded: String,
}

impl Ord for Rank {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        other
            .is_dir
            .cmp(&self.is_dir)
            .then_with(|| self.folded.cmp(&other.folded))
    }
}

impl PartialOrd for Rank {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

/// A child and its rank, ordered by the rank alone.
struct Ranked {
    rank: Rank,
    entry: FolderEntry,
}

impl PartialEq for Ranked {
    fn eq(&self, other: &Self) -> bool {
        self.rank == other.rank
    }
}

impl Eq for Ranked {}

impl Ord for Ranked {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        self.rank.cmp(&other.rank)
    }
}

impl PartialOrd for Ranked {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

/// The `FOLDER_CAP` children that sort first, and how many there were.
///
/// A heap of at most `FOLDER_CAP + 1` rather than a sorted `Vec` of everything:
/// a folder with 300,000 children is an ordinary place for a preview to land,
/// and collecting and sorting all of them to then throw away all but 200 is the
/// work QL-9's cap exists to avoid. The iterator is walked once and nothing
/// beyond the cap is held.
fn top_entries(children: impl Iterator<Item = FolderEntry>) -> (Vec<FolderEntry>, usize) {
    let mut kept: std::collections::BinaryHeap<Ranked> =
        std::collections::BinaryHeap::with_capacity(FOLDER_CAP + 1);
    let mut total = 0usize;
    for entry in children {
        total += 1;
        kept.push(Ranked {
            rank: Rank {
                is_dir: entry.is_dir,
                folded: entry.name.to_lowercase(),
            },
            entry,
        });
        if kept.len() > FOLDER_CAP {
            kept.pop();
        }
    }
    let entries = kept
        .into_sorted_vec()
        .into_iter()
        .map(|ranked| ranked.entry)
        .collect();
    (entries, total)
}

/// Directories first, then files, each alphabetical, capped at `FOLDER_CAP`
/// (QL-9). The total is the true count, not the capped one.
pub fn folder_entries(dir: &Path) -> Result<(Vec<FolderEntry>, usize), String> {
    let read = std::fs::read_dir(dir).map_err(|e| e.to_string())?;
    Ok(top_entries(read.flatten().map(|e| {
        let md = e.metadata().ok();
        let is_dir = md.as_ref().is_some_and(|m| m.is_dir());
        FolderEntry {
            name: e.file_name().to_string_lossy().into_owned(),
            is_dir,
            size_bytes: md.as_ref().filter(|_| !is_dir).map(|m| m.len()),
            modified_ms: md.as_ref().and_then(|m| ms(m.modified())),
        }
    })))
}

/// What one capped read yields: the head, the tail when there is one, and how
/// many bytes lie between them (QL-11's divider states that count).
type Slices = (Vec<u8>, Option<Vec<u8>>, u64);

/// Reads at most `HEAD_CAP + TAIL_CAP` bytes, wherever they are in the file.
///
/// The whole point of QL-11: a 2 GB log costs two seeks and 1.25 MiB, so it
/// opens as fast as a 2 KB one.
/// `Ok(None)` when a newer selection arrived between the two seeks (QL-3).
///
/// `total` is what the metadata said, and it is only ever a hint: the file may
/// have grown since it was measured — a log being written to is the ordinary
/// case — so the cap is enforced by the reader, which stops at `TEXT_CAP + 1`
/// bytes, and a file that turns out to be longer takes the head-and-tail path
/// against the length it actually has.
fn read_capped(
    path: &Path,
    total: u64,
    cancelled: &dyn Fn() -> bool,
) -> Result<Option<Slices>, String> {
    let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    if total <= TEXT_CAP {
        let mut buf = Vec::new();
        (&mut file)
            .take(TEXT_CAP + 1)
            .read_to_end(&mut buf)
            .map_err(|e| e.to_string())?;
        if buf.len() as u64 <= TEXT_CAP {
            return Ok(Some((buf, None, 0)));
        }
    }
    let length = file.seek(SeekFrom::End(0)).map_err(|e| e.to_string())?;
    file.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
    let mut head = vec![0u8; HEAD_CAP];
    file.read_exact(&mut head).map_err(|e| e.to_string())?;
    // The one place a preview can be abandoned mid-flight: the head is a MiB,
    // and the arrow key that supersedes this read usually lands during it.
    if cancelled() {
        return Ok(None);
    }
    let mut tail = vec![0u8; TAIL_CAP];
    file.seek(SeekFrom::End(-(TAIL_CAP as i64)))
        .map_err(|e| e.to_string())?;
    file.read_exact(&mut tail).map_err(|e| e.to_string())?;
    let omitted = length.saturating_sub((HEAD_CAP + TAIL_CAP) as u64);
    Ok(Some((head, Some(tail), omitted)))
}

/// Decoded pixel count read out of an image header, or `None` when the format
/// does not name its dimensions in the first `SNIFF` bytes (QL-11).
///
/// Hand-rolled over five container headers rather than decoded: the whole point
/// of the cap is to decide *before* anything is decoded, and `image`'s reader
/// covers three of the five formats Flux routes to `<img>`.
pub fn image_pixels(header: &[u8]) -> Option<u64> {
    let be32 = |b: &[u8]| u32::from_be_bytes([b[0], b[1], b[2], b[3]]) as u64;
    let le16 = |b: &[u8]| u16::from_le_bytes([b[0], b[1]]) as u64;

    // PNG: IHDR is always the first chunk, and its width and height lead it.
    if header.starts_with(b"\x89PNG\r\n\x1a\n") && header.len() >= 24 && &header[12..16] == b"IHDR"
    {
        return Some(be32(&header[16..20]) * be32(&header[20..24]));
    }
    // GIF: the logical screen descriptor, right after the signature.
    if (header.starts_with(b"GIF87a") || header.starts_with(b"GIF89a")) && header.len() >= 10 {
        return Some(le16(&header[6..8]) * le16(&header[8..10]));
    }
    // BMP: BITMAPINFOHEADER's signed dimensions — a negative height is a
    // top-down bitmap, not a negative size.
    if header.starts_with(b"BM") && header.len() >= 26 {
        let w = i32::from_le_bytes([header[18], header[19], header[20], header[21]]).unsigned_abs();
        let h = i32::from_le_bytes([header[22], header[23], header[24], header[25]]).unsigned_abs();
        return Some(w as u64 * h as u64);
    }
    if header.len() >= 30 && header.starts_with(b"RIFF") && &header[8..12] == b"WEBP" {
        return webp_pixels(header);
    }
    if header.starts_with(b"\xff\xd8\xff") {
        return jpeg_pixels(header);
    }
    None
}

/// WebP's three sub-formats each state the canvas differently.
fn webp_pixels(h: &[u8]) -> Option<u64> {
    match &h[12..16] {
        // Extended: a 24-bit canvas width-1 and height-1.
        b"VP8X" => {
            let w = u32::from_le_bytes([h[24], h[25], h[26], 0]) as u64 + 1;
            let ht = u32::from_le_bytes([h[27], h[28], h[29], 0]) as u64 + 1;
            Some(w * ht)
        }
        // Lossy: after the 3-byte frame tag and the start code.
        b"VP8 " => {
            let w = (u16::from_le_bytes([h[26], h[27]]) & 0x3FFF) as u64;
            let ht = (u16::from_le_bytes([h[28], h[29]]) & 0x3FFF) as u64;
            Some(w * ht)
        }
        // Lossless: two 14-bit fields packed after the signature byte.
        b"VP8L" => {
            let bits = u32::from_le_bytes([h[21], h[22], h[23], h[24]]);
            Some(((bits & 0x3FFF) as u64 + 1) * (((bits >> 14) & 0x3FFF) as u64 + 1))
        }
        _ => None,
    }
}

/// Walks JPEG's segment chain to the frame header, which is the only place the
/// dimensions live. `None` when a large EXIF block pushes it past the sniff.
fn jpeg_pixels(h: &[u8]) -> Option<u64> {
    let mut at = 2;
    while at + 9 < h.len() {
        if h[at] != 0xFF || h[at + 1] == 0xFF {
            at += 1;
            continue;
        }
        let marker = h[at + 1];
        // Standalone markers carry no length.
        if (0xD0..=0xD9).contains(&marker) || marker == 0x01 {
            at += 2;
            continue;
        }
        let len = u16::from_be_bytes([h[at + 2], h[at + 3]]) as usize;
        // SOF0…SOF15, minus the three markers that share the range and are not
        // frame headers (DHT, JPG, DAC).
        if (0xC0..=0xCF).contains(&marker) && !matches!(marker, 0xC4 | 0xC8 | 0xCC) {
            let ht = u16::from_be_bytes([h[at + 5], h[at + 6]]) as u64;
            let w = u16::from_be_bytes([h[at + 7], h[at + 8]]) as u64;
            return Some(w * ht);
        }
        if len < 2 {
            return None;
        }
        at += 2 + len;
    }
    None
}

fn read_header(path: &Path) -> Vec<u8> {
    let Ok(mut file) = std::fs::File::open(path) else {
        return Vec::new();
    };
    let mut buf = vec![0u8; SNIFF];
    let read = file.read(&mut buf).unwrap_or(0);
    buf.truncate(read);
    buf
}

/// QL-8's two calls, with the second one bounded.
///
/// The cached call is instant by construction, so it stays on the caller's
/// thread; the uncached one is allowed to walk the disk and invoke a shell
/// extension, which is unbounded work by any other name, so it runs on a worker
/// and gets `timeout`. On a timeout the worker is left to finish and its answer
/// dropped — a COM call in a shell extension cannot be cancelled, and the
/// alternative is holding the preview open behind it.
///
/// Split from `shell_thumbnail` so a test can inject a slow extractor.
pub fn thumbnail_through<C, U>(timeout: Duration, cached: C, uncached: U) -> Option<String>
where
    C: FnOnce() -> Option<String>,
    U: FnOnce() -> Option<String> + Send + 'static,
{
    if let Some(hit) = cached() {
        return Some(hit);
    }
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(uncached());
    });
    match rx.recv_timeout(timeout) {
        Ok(answer) => answer,
        Err(_) => {
            tracing::debug!(?timeout, "preview: shell thumbnail timed out (QL-8)");
            None
        }
    }
}

/// One `IShellItemImageFactory::GetImage`, encoded as a PNG data URL.
///
/// `flags` is what separates the three callers: the cached and uncached
/// thumbnail passes of QL-8, and QL-10's 96 px icon.
#[cfg(windows)]
fn shell_image(path: &Path, px: i32, flags: windows::Win32::UI::Shell::SIIGBF) -> Option<String> {
    use windows::core::{Interface, HSTRING};
    use windows::Win32::Foundation::SIZE;
    use windows::Win32::Graphics::Gdi::{DeleteObject, HGDIOBJ};
    use windows::Win32::UI::Shell::{
        IShellItem, IShellItemImageFactory, SHCreateItemFromParsingName,
    };

    let _com = crate::packaged::ComGuard::new();
    let size = SIZE { cx: px, cy: px };
    // SAFETY: the path is validated and NUL-free, and every bitmap handed back
    // is deleted below before this returns.
    unsafe {
        let item: IShellItem =
            SHCreateItemFromParsingName(&HSTRING::from(path.as_os_str()), None).ok()?;
        let factory: IShellItemImageFactory = item.cast().ok()?;
        let bitmap = factory.GetImage(size, flags).ok()?;
        let png = crate::packaged::bitmap_png(bitmap);
        let _ = DeleteObject(HGDIOBJ(bitmap.0));
        png.map(|bytes| {
            use base64::Engine;
            format!(
                "data:image/png;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(bytes)
            )
        })
    }
}

/// The shell's cached thumbnail as a PNG data URL (QL-8).
#[cfg(windows)]
fn shell_thumbnail(path: &Path, timeout: Duration) -> Option<String> {
    use windows::Win32::UI::Shell::{SIIGBF_INCACHEONLY, SIIGBF_THUMBNAILONLY};
    let owned = path.to_path_buf();
    thumbnail_through(
        timeout,
        || shell_image(path, 1024, SIIGBF_THUMBNAILONLY | SIIGBF_INCACHEONLY),
        move || shell_image(&owned, 1024, SIIGBF_THUMBNAILONLY),
    )
}

/// Only the cache, for the callers that have no time to wait for an extraction
/// — QL-5's PDF, whose whole budget is 600 ms.
#[cfg(windows)]
fn cached_thumbnail(path: &Path) -> Option<String> {
    use windows::Win32::UI::Shell::{SIIGBF_INCACHEONLY, SIIGBF_THUMBNAILONLY};
    shell_image(path, 1024, SIIGBF_THUMBNAILONLY | SIIGBF_INCACHEONLY)
}

/// QL-10's 96 px icon. `ICONONLY` because the card is a card and not a preview:
/// a thumbnail here would be the picture the renderer above already refused.
#[cfg(windows)]
fn shell_icon(path: &Path) -> Option<String> {
    use windows::Win32::UI::Shell::{SIIGBF_BIGGERSIZEOK, SIIGBF_ICONONLY};
    shell_image(path, ICON_PX, SIIGBF_ICONONLY | SIIGBF_BIGGERSIZEOK)
}

/// The version resource's `ProductName` and `ProductVersion` (QL-10).
///
/// Read through the translation table rather than assuming `040904b0`: a
/// localised binary states its own language and code page, and the American
/// English guess returns nothing for it.
#[cfg(windows)]
fn version_resource(path: &Path) -> (Option<String>, Option<String>) {
    use windows::core::HSTRING;
    use windows::Win32::Storage::FileSystem::{
        GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
    };

    let wide = HSTRING::from(path.as_os_str());
    // SAFETY: `block` outlives every pointer `VerQueryValueW` hands back — the
    // buffer owns the strings, and each is copied out before this returns.
    unsafe {
        let size = GetFileVersionInfoSizeW(&wide, None);
        if size == 0 {
            return (None, None);
        }
        let mut block = vec![0u8; size as usize];
        if GetFileVersionInfoW(&wide, None, size, block.as_mut_ptr().cast()).is_err() {
            return (None, None);
        }
        let mut table = std::ptr::null_mut();
        let mut len = 0u32;
        let key = HSTRING::from("\\VarFileInfo\\Translation");
        if !VerQueryValueW(block.as_ptr().cast(), &key, &mut table, &mut len).as_bool() || len < 4 {
            return (None, None);
        }
        let language = *table.cast::<u16>();
        let codepage = *table.cast::<u16>().add(1);
        let read = |name: &str| -> Option<String> {
            let query = HSTRING::from(format!(
                "\\StringFileInfo\\{language:04x}{codepage:04x}\\{name}"
            ));
            let mut value = std::ptr::null_mut();
            let mut chars = 0u32;
            if !VerQueryValueW(block.as_ptr().cast(), &query, &mut value, &mut chars).as_bool()
                || chars == 0
            {
                return None;
            }
            let text = String::from_utf16_lossy(std::slice::from_raw_parts(
                value.cast::<u16>(),
                chars as usize,
            ));
            let text = text.trim_end_matches('\0').trim().to_owned();
            (!text.is_empty()).then_some(text)
        };
        (read("ProductName"), read("ProductVersion"))
    }
}

#[cfg(not(windows))]
fn shell_thumbnail(_path: &Path, _timeout: Duration) -> Option<String> {
    None
}

#[cfg(not(windows))]
fn cached_thumbnail(_path: &Path) -> Option<String> {
    None
}

#[cfg(not(windows))]
fn shell_icon(_path: &Path) -> Option<String> {
    None
}

#[cfg(not(windows))]
fn version_resource(_path: &Path) -> (Option<String>, Option<String>) {
    (None, None)
}

/// Everything but the Tauri wrapper, so the routing can be exercised without an
/// `AppHandle` (and so a test can point it at a temp directory).
///
/// `Ok(None)` is QL-3's cancellation: a newer generation was asked for while
/// this read was in flight, so the answer is dropped rather than painted.
pub fn preview_path(
    state: &PreviewState,
    scope: &dyn AssetScope,
    raw: &str,
    generation: u64,
    thumbnail_timeout: Duration,
) -> Result<Option<Preview>, String> {
    preview_path_with(state, scope, raw, generation, &|path| {
        shell_thumbnail(path, thumbnail_timeout)
    })
}

/// `preview_path` with QL-8's shell round trip injected, so a test can decide
/// what the shell answers rather than depending on what this machine's
/// thumbnail cache happens to hold.
pub fn preview_path_with(
    state: &PreviewState,
    scope: &dyn AssetScope,
    raw: &str,
    generation: u64,
    thumbnail: &dyn Fn(&Path) -> Option<String>,
) -> Result<Option<Preview>, String> {
    state.generations.begin(generation);
    let path = validate_path(raw)?;
    let mut meta = meta_for(&path);
    if !path.exists() {
        return Ok(Some(Preview {
            meta,
            body: PreviewBody::Unavailable {
                reason: "This file is no longer there.".into(),
            },
        }));
    }
    let header = if meta.is_dir {
        Vec::new()
    } else {
        read_header(&path)
    };
    if state.generations.superseded(generation) {
        return Ok(None);
    }
    let class = classify(&meta.extension, &header, meta.is_dir);
    let cancelled = || state.generations.superseded(generation);
    let Some(body) = render(
        &Render {
            grants: &state.grants,
            scope,
            thumbnail,
            cancelled: &cancelled,
        },
        &path,
        &meta,
        class,
        &header,
    ) else {
        return Ok(None);
    };
    // QL-10's card is the only renderer that draws these, and both are a shell
    // round trip, so nothing else pays for them — including the selection that
    // has already moved on.
    if state.generations.superseded(generation) {
        return Ok(None);
    }
    if matches!(body, PreviewBody::Unavailable { .. }) {
        meta.icon_data_url = shell_icon(&path);
        if matches!(meta.extension.as_str(), "exe" | "dll") {
            let (name, version) = version_resource(&path);
            meta.product_name = name;
            meta.product_version = version;
        }
    }
    Ok(Some(Preview { meta, body }))
}

/// What `render` needs beyond the path: the grant ledger PA-55 bounds, the
/// scope it grants into, QL-8's budget, and QL-3's cancellation check.
struct Render<'a> {
    grants: &'a PreviewGrants,
    scope: &'a dyn AssetScope,
    thumbnail: &'a dyn Fn(&Path) -> Option<String>,
    cancelled: &'a dyn Fn() -> bool,
}

/// `None` is cancellation, as above.
fn render(
    ctx: &Render,
    path: &Path,
    meta: &FileMeta,
    class: Class,
    header: &[u8],
) -> Option<PreviewBody> {
    let no_preview = |what: &str| PreviewBody::Unavailable {
        reason: format!("No preview for {what}."),
    };
    // PA-55: the asset protocol is opened for this one file, and only once the
    // path has been validated and classified as something that must stream.
    let grant = || ctx.grants.grant(ctx.scope, path);
    // QL-11: over 100 MP the webview is not asked to decode, whatever the file
    // size says. An unrecognised header is not a refusal — it is a `None`, and
    // the image renders.
    let within_pixels = || image_pixels(header).is_none_or(|pixels| pixels <= PIXEL_CAP);

    Some(match class {
        Class::Folder => match folder_entries(path) {
            Ok((entries, total)) => PreviewBody::Folder { entries, total },
            Err(_) => PreviewBody::Unavailable {
                reason: "Permission denied — Flux cannot read this folder.".into(),
            },
        },
        Class::Image if meta.size_bytes <= IMAGE_CAP && within_pixels() && grant() => {
            PreviewBody::Image {
                url: asset_url(path),
            }
        }
        Class::Pdf if grant() => PreviewBody::Pdf {
            url: asset_url(path),
            thumbnail_data_url: cached_thumbnail(path),
        },
        Class::Video if grant() => PreviewBody::Media {
            url: asset_url(path),
            kind: MediaKind::Video,
        },
        Class::Audio if grant() => PreviewBody::Media {
            url: asset_url(path),
            kind: MediaKind::Audio,
        },
        Class::Text | Class::Markdown => match read_capped(path, meta.size_bytes, ctx.cancelled) {
            Ok(None) => return None,
            Ok(Some((head, tail, omitted))) => {
                // One encoding for both slices: only the head carries the BOM.
                let encoding = encoding_of(&head);
                let body = decode_with(encoding, &head);
                let tail = tail.as_deref().map(|bytes| decode_with(encoding, bytes));
                if class == Class::Markdown {
                    PreviewBody::Markdown {
                        body,
                        truncated_tail: tail.is_some(),
                        tail,
                        truncated_head: omitted > 0,
                        omitted_bytes: omitted,
                        total_bytes: meta.size_bytes,
                    }
                } else {
                    PreviewBody::Text {
                        body,
                        truncated_tail: tail.is_some(),
                        tail,
                        truncated_head: omitted > 0,
                        omitted_bytes: omitted,
                        total_bytes: meta.size_bytes,
                        language_hint: language_hint(&meta.extension).map(str::to_owned),
                    }
                }
            }
            Err(_) => PreviewBody::Unavailable {
                reason: "Flux could not read this file.".into(),
            },
        },
        // QL-4: an archive is metadata only in v1 — straight to QL-10's card,
        // never to the shell, whose answer is a generic zip glyph.
        Class::Archive if meta.extension.is_empty() => no_preview("archives"),
        Class::Archive => no_preview(&format!(".{} archives", meta.extension)),
        // Everything the webview must not decode goes to the shell, and a
        // thumbnail miss falls through to the metadata card (QL-8 → QL-10).
        Class::Image
        | Class::ImageOpaque
        | Class::Opaque
        | Class::Unknown
        | Class::Pdf
        | Class::Video
        | Class::Audio => {
            // The one branch that can take seconds, so the selection is asked
            // once more before it is entered (QL-3).
            if (ctx.cancelled)() {
                return None;
            }
            match (ctx.thumbnail)(path) {
                Some(png_data_url) => PreviewBody::Thumbnail { png_data_url },
                None if meta.extension.is_empty() => no_preview("this file"),
                None => no_preview(&format!(".{} files", meta.extension)),
            }
        }
    })
}

/// Quick Look's one command (QL-1).
///
/// `async` so the shell's thumbnail extraction — the only branch that can take
/// seconds — runs on a worker rather than blocking the main thread, which is
/// what keeps the arrow keys moving while a preview loads (QL-3, PS-15).
///
/// `generation` is the selection this read belongs to. A `null` answer means a
/// newer one arrived while it was in flight; the panel drops it (QL-3).
#[tauri::command(async)]
pub fn preview_file(
    app: tauri::AppHandle,
    state: tauri::State<'_, PreviewState>,
    path: String,
    generation: u64,
) -> Result<Option<Preview>, String> {
    use tauri::Manager;
    preview_path(
        &state,
        &app.asset_protocol_scope(),
        &path,
        generation,
        THUMBNAIL_TIMEOUT,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    /// Tauri's scope semantics without Tauri, for the half PA-55 still uses:
    /// a path is servable once it has been allowed, and nothing takes it back.
    #[derive(Default)]
    struct MemoryScope {
        allowed: Mutex<HashSet<PathBuf>>,
        /// How many times the scope was told about a path, which is what the
        /// dedup ledger exists to keep down.
        allows: std::sync::atomic::AtomicUsize,
    }

    impl AssetScope for MemoryScope {
        fn allow(&self, path: &Path) {
            self.allows.fetch_add(1, Ordering::SeqCst);
            self.allowed.lock().unwrap().insert(path.to_path_buf());
        }
        fn is_allowed(&self, path: &Path) -> bool {
            self.allowed.lock().unwrap().contains(path)
        }
    }

    impl MemoryScope {
        fn allows(&self) -> usize {
            self.allows.load(Ordering::SeqCst)
        }
    }

    /// The command's arguments, minus the `AppHandle` a unit test has no way to
    /// build: generation 1, and a thumbnail budget short enough that a machine
    /// with no shell thumbnail for a fixture does not spend two seconds on it.
    fn preview_of(path: &Path) -> Preview {
        let state = PreviewState::default();
        let scope = MemoryScope::default();
        preview_path(
            &state,
            &scope,
            &path.to_string_lossy(),
            1,
            Duration::from_millis(200),
        )
        .unwrap()
        .expect("nothing supersedes a single read")
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "flux-preview-{tag}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn under_the_cap_is_one_whole_slice() {
        let dir = temp_dir("small");
        let path = dir.join("small.txt");
        std::fs::write(&path, b"hello").unwrap();
        let (head, tail, omitted) = read_capped(&path, 5, &|| false).unwrap().unwrap();
        assert_eq!(head, b"hello");
        assert!(tail.is_none());
        assert_eq!(omitted, 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// QL-11: the head is the first MiB, the tail the last 256 KiB, and the
    /// omitted count is what the divider states. A file far larger than the cap
    /// costs only those two slices.
    #[test]
    fn a_large_file_reads_only_its_ends() {
        let dir = temp_dir("big");
        let path = dir.join("huge.log");
        let mut body = vec![b'a'; HEAD_CAP];
        body.extend(vec![b'm'; 3 * 1024 * 1024]);
        body.extend(vec![b'z'; TAIL_CAP]);
        std::fs::write(&path, &body).unwrap();

        let preview = preview_of(&path);
        let PreviewBody::Text {
            body,
            tail,
            truncated_head,
            truncated_tail,
            omitted_bytes,
            ..
        } = preview.body
        else {
            panic!("a .log is text");
        };
        assert!(truncated_head && truncated_tail);
        assert_eq!(body.len(), HEAD_CAP);
        assert!(body.starts_with('a'));
        assert!(tail.expect("a tail").ends_with('z'));
        assert_eq!(omitted_bytes, 3 * 1024 * 1024);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn folders_cap_at_two_hundred_and_state_the_total() {
        let dir = temp_dir("folder");
        for i in 0..250 {
            std::fs::write(dir.join(format!("f{i:04}.txt")), b"x").unwrap();
        }
        std::fs::create_dir(dir.join("zzz-subfolder")).unwrap();

        let (entries, total) = folder_entries(&dir).unwrap();
        assert_eq!(entries.len(), FOLDER_CAP);
        assert_eq!(total, 251);
        // Directories first, whatever they are called (QL-9).
        assert!(entries[0].is_dir);
        assert_eq!(entries[0].name, "zzz-subfolder");
        assert!(entries[1].size_bytes.is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn language_hints_come_off_the_extension() {
        assert_eq!(language_hint("rs"), Some("rust"));
        assert_eq!(language_hint("tsx"), Some("typescript"));
        assert_eq!(language_hint("ps1"), Some("powershell"));
        // An .html file is previewed as code, never as HTML (QL-15).
        assert_eq!(language_hint("html"), Some("xml"));
        assert_eq!(language_hint("psd"), None);
    }

    /// QL-4: extension first, sniff second, and the sniff wins where the
    /// extension lied.
    #[test]
    fn routing_prefers_the_extension_until_the_bytes_disagree() {
        assert_eq!(classify("png", b"", false), Class::Image);
        assert_eq!(classify("md", b"# hi", false), Class::Markdown);
        // A .txt that is really a PNG.
        assert_eq!(classify("txt", b"\x89PNG\r\n\x1a\n", false), Class::Image);
        // Extensionless UTF-16LE.
        assert_eq!(classify("", &[0xFF, 0xFE, b'h', 0], false), Class::Text);
        // Unknown binary.
        assert_eq!(classify("", &[0, 1, 2, 3, 4], false), Class::Unknown);
        assert_eq!(classify("", b"", true), Class::Folder);
        assert_eq!(classify("docx", b"PK\x03\x04", false), Class::Opaque);
        // QL-4: an archive is its own class, and the `.docx` above proves the
        // extension still wins over the same magic number.
        assert_eq!(classify("zip", b"PK\x03\x04", false), Class::Archive);
        assert_eq!(classify("", b"7z\xbc\xaf\x27\x1c", false), Class::Archive);
    }

    /// QL-4: an archive goes to the metadata card, not to the shell — whose
    /// answer for a `.zip` is a generic glyph that says nothing.
    #[test]
    fn an_archive_is_the_metadata_card() {
        let dir = temp_dir("archive");
        let path = dir.join("bundle.zip");
        std::fs::write(&path, b"PK\x03\x04rest of it").unwrap();
        let preview = preview_of(&path);
        let PreviewBody::Unavailable { reason } = preview.body else {
            panic!("an archive is metadata only in v1");
        };
        assert!(reason.contains(".zip"), "{reason}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// QL-11's second image cap. Dimensions come out of the header, so the
    /// decision is made before anything is decoded.
    #[test]
    fn image_dimensions_come_off_the_header() {
        let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
        png.extend_from_slice(&13u32.to_be_bytes());
        png.extend_from_slice(b"IHDR");
        png.extend_from_slice(&20_000u32.to_be_bytes());
        png.extend_from_slice(&10_000u32.to_be_bytes());
        assert_eq!(image_pixels(&png), Some(200_000_000));
        assert!(image_pixels(&png).unwrap() > PIXEL_CAP);

        let mut gif = b"GIF89a".to_vec();
        gif.extend_from_slice(&640u16.to_le_bytes());
        gif.extend_from_slice(&480u16.to_le_bytes());
        assert_eq!(image_pixels(&gif), Some(640 * 480));

        // JPEG: the frame header, reached through the segment chain.
        let mut jpg = vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00];
        jpg.extend_from_slice(&[0xFF, 0xC0, 0x00, 0x11, 0x08]);
        jpg.extend_from_slice(&1080u16.to_be_bytes());
        jpg.extend_from_slice(&1920u16.to_be_bytes());
        jpg.extend_from_slice(&[0u8; 8]);
        assert_eq!(image_pixels(&jpg), Some(1920 * 1080));

        // An unrecognised header is not a refusal.
        assert_eq!(image_pixels(b"not an image at all"), None);
    }

    /// QL-11: a 100 MP image is described by the shell rather than handed to
    /// the webview, however few bytes it takes on disk.
    #[test]
    fn an_over_cap_image_is_never_handed_to_the_webview() {
        let dir = temp_dir("pixels");
        let path = dir.join("enormous.png");
        let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
        png.extend_from_slice(&13u32.to_be_bytes());
        png.extend_from_slice(b"IHDR");
        png.extend_from_slice(&20_000u32.to_be_bytes());
        png.extend_from_slice(&10_000u32.to_be_bytes());
        std::fs::write(&path, &png).unwrap();
        let preview = preview_of(&path);
        assert!(
            !matches!(preview.body, PreviewBody::Image { .. }),
            "200 MP is over QL-11's 100 MP cap: {:?}",
            preview.body
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// QL-11: an over-cap `.md` gets the same two slices and the same divider a
    /// `.log` does, rather than a silently amputated document.
    #[test]
    fn over_cap_markdown_is_head_and_tail_like_text() {
        let dir = temp_dir("bigmd");
        let path = dir.join("book.md");
        let mut body = vec![b'a'; HEAD_CAP];
        body.extend(vec![b'm'; 2 * 1024 * 1024]);
        body.extend(vec![b'z'; TAIL_CAP]);
        std::fs::write(&path, &body).unwrap();

        let PreviewBody::Markdown {
            body,
            tail,
            truncated_head,
            truncated_tail,
            omitted_bytes,
            ..
        } = preview_of(&path).body
        else {
            panic!("a .md is markdown");
        };
        assert!(truncated_head && truncated_tail);
        assert_eq!(body.len(), HEAD_CAP);
        assert!(tail.expect("a tail").ends_with('z'));
        assert_eq!(omitted_bytes, 2 * 1024 * 1024);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// QL-8: the uncached call is bounded, and a shell extension that never
    /// answers costs the timeout rather than the preview.
    #[test]
    fn a_slow_thumbnail_factory_times_out_into_the_card() {
        let started = std::time::Instant::now();
        let answer = thumbnail_through(
            Duration::from_millis(80),
            || None,
            || {
                std::thread::sleep(Duration::from_secs(3));
                Some("data:image/png;base64,LATE".to_owned())
            },
        );
        assert_eq!(answer, None);
        assert!(
            started.elapsed() < Duration::from_secs(1),
            "the timeout, not the extractor, decides how long this takes",
        );

        // The cache hit never reaches the worker at all.
        assert_eq!(
            thumbnail_through(
                Duration::from_millis(80),
                || Some("cached".to_owned()),
                || unreachable!("a cache hit short-circuits the extraction"),
            ),
            Some("cached".to_owned()),
        );

        // And an extractor that answers inside the budget is used.
        assert_eq!(
            thumbnail_through(Duration::from_secs(2), || None, || Some("slow".to_owned())),
            Some("slow".to_owned()),
        );
    }

    /// PA-55, part 1: the *configured* scope is the icon cache and nothing
    /// else. `$HOME/**` served any renderer-side script every file in the
    /// user's profile, and the asset protocol does not run through this module.
    #[test]
    fn the_configured_scope_is_the_icon_cache_alone() {
        let conf = include_str!("../tauri.conf.json");
        let json: serde_json::Value = serde_json::from_str(conf).unwrap();
        let scope = json["app"]["security"]["assetProtocol"]["scope"]
            .as_array()
            .expect("an asset protocol scope");
        let entries: Vec<&str> = scope.iter().filter_map(|v| v.as_str()).collect();
        assert!(
            // PA-55: "when the icon cache moves to %LocalAppData% the scope
            // moves with it and is not widened". PA-42 moved it.
            entries
                .iter()
                .all(|e| e.starts_with("$LOCALDATA/Flux/icons")),
            "the scope is the icon cache and nothing else: {entries:?}",
        );
        for wide in ["$HOME", "$HOME/**", "$DOCUMENT", "$DOWNLOAD", "$PROFILE"] {
            assert!(
                !entries.iter().any(|e| e.starts_with(wide)),
                "{wide} is back in the static scope: {entries:?}",
            );
        }
    }

    /// PA-55: a path Flux was never asked to preview is not servable and a
    /// previewed one is. The grant is never withdrawn — it cannot be — and the
    /// ledger that deduplicates it is never emptied either.
    #[test]
    fn a_grant_is_issued_once_per_path_and_lasts_the_process() {
        let dir = temp_dir("grants");
        let previewed = dir.join("holiday.png");
        let untouched = dir.join("id_rsa");
        std::fs::write(&previewed, b"\x89PNG\r\n\x1a\n").unwrap();
        std::fs::write(&untouched, b"-----BEGIN").unwrap();

        let scope = MemoryScope::default();
        let grants = PreviewGrants::default();
        assert!(
            !scope.is_allowed(&untouched),
            "never asked for, never served"
        );

        assert!(grants.grant(&scope, &previewed));
        assert!(scope.is_allowed(&previewed));
        assert!(!scope.is_allowed(&untouched));
        // Granting the same path twice is one ledger entry and one `allow`.
        assert!(grants.grant(&scope, &previewed));
        assert_eq!(grants.remembered(), 1);
        assert_eq!(scope.allows(), 1);
        assert!(!scope.is_allowed(&untouched));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// PA-55: the ledger deduplicates without a cap. The cap existed only to
    /// drive LRU eviction, and eviction only made sense while eviction meant
    /// `forbid_file`; a forgotten entry is not a withdrawn one, so capping it
    /// would only re-`allow_file` paths that are already allowed.
    #[test]
    fn the_ledger_deduplicates_and_is_not_capped() {
        let scope = MemoryScope::default();
        let grants = PreviewGrants::default();
        let paths: Vec<PathBuf> = (0..200)
            .map(|i| PathBuf::from(format!("C:\\flux-grants\\{i}.png")))
            .collect();
        for path in &paths {
            assert!(grants.grant(&scope, path));
            assert!(grants.grant(&scope, path));
        }
        assert_eq!(grants.remembered(), paths.len());
        assert!(scope.is_allowed(&paths[0]), "the oldest is still servable");
    }

    /// PA-55's regression test for the 2026-09-04 ruling: a file previewed
    /// twice — across a hide, which now touches nothing — still renders *as
    /// itself* rather than as the thumbnail or metadata-card degradation
    /// `forbid_file` used to force, and the scope is told about it once.
    #[test]
    fn a_re_preview_does_not_re_allow_the_same_path() {
        let dir = temp_dir("re-preview");
        let path = dir.join("holiday.png");
        std::fs::write(&path, b"\x89PNG\r\n\x1a\n").unwrap();

        let state = PreviewState::default();
        let scope = MemoryScope::default();
        let preview = |generation: u64| {
            preview_path(
                &state,
                &scope,
                &path.to_string_lossy(),
                generation,
                Duration::from_millis(200),
            )
            .unwrap()
            .expect("nothing supersedes a single read")
        };

        let first = preview(1);
        assert!(
            matches!(first.body, PreviewBody::Image { .. }),
            "an image renders as an image, not {:?}",
            first.body
        );
        assert!(scope.is_allowed(&path));

        // The overlay hides, which does nothing to the ledger, and the file is
        // previewed again.
        let second = preview(2);
        assert!(
            matches!(second.body, PreviewBody::Image { .. }),
            "and the second look is the same look, not {:?}",
            second.body
        );
        assert!(scope.is_allowed(&path));
        assert_eq!(
            scope.allows(),
            1,
            "two previews of one path are one grant, not two patterns",
        );
        assert_eq!(state.grants.remembered(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// QL-3: twenty results in 200 ms leave at most one completed read. Each
    /// thread announces its generation before it starts reading, so every read
    /// but the newest finds itself superseded between the head and the tail.
    #[test]
    fn twenty_moves_leave_one_completed_read() {
        let dir = temp_dir("cancel");
        let path = dir.join("huge.log");
        let mut body = vec![b'a'; HEAD_CAP];
        body.extend(vec![b'z'; TAIL_CAP + 1]);
        std::fs::write(&path, &body).unwrap();

        let state = Arc::new(PreviewState::default());
        let start = Arc::new(std::sync::Barrier::new(20));
        let raw = path.to_string_lossy().into_owned();
        let done: Vec<_> = (1..=20u64)
            .map(|generation| {
                let state = Arc::clone(&state);
                let start = Arc::clone(&start);
                let raw = raw.clone();
                std::thread::spawn(move || {
                    // The twenty keypresses land first; the reads follow.
                    state.generations.begin(generation);
                    start.wait();
                    let scope = MemoryScope::default();
                    preview_path(&state, &scope, &raw, generation, Duration::from_millis(200))
                        .unwrap()
                        .is_some()
                })
            })
            .collect();
        let completed = done
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .filter(|read_to_the_end| *read_to_the_end)
            .count();
        assert_eq!(completed, 1, "only the newest selection is read to the end");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn utf16_decodes_through_its_bom() {
        let mut bytes = vec![0xFF, 0xFE];
        for unit in "hi".encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        assert_eq!(encoding_of(&bytes), Encoding::Utf16Le);
        assert_eq!(decode_with(Encoding::Utf16Le, &bytes), "hi");
        // And a slice of the same file with no BOM of its own — QL-11's tail.
        assert_eq!(decode_with(Encoding::Utf16Le, &bytes[2..]), "hi");
    }

    /// The trust boundary (see the module header): everything the webview must
    /// not be able to ask for.
    #[test]
    fn path_validation_refuses_what_a_result_row_never_holds() {
        assert!(validate_path("C:\\Users\\me\\notes.txt").is_ok());
        assert!(validate_path("\\\\server\\share\\file.txt").is_ok());
        assert!(validate_path("").is_err());
        assert!(validate_path("notes.txt").is_err());
        assert!(validate_path("\\notes.txt").is_err());
        assert!(validate_path("C:\\Users\\..\\..\\Windows\\notes.txt").is_err());
        assert!(validate_path("\\\\.\\PhysicalDrive0").is_err());
        assert!(validate_path("\\\\?\\C:\\pagefile.sys").is_err());
        // The same two namespaces spelled with forward slashes, which Windows
        // accepts and the prefix test used to miss.
        assert!(validate_path("//./PhysicalDrive0").is_err());
        assert!(validate_path("\\\\./PhysicalDrive0").is_err());
        assert!(validate_path("//?/C:\\pagefile.sys").is_err());
        assert!(validate_path("C:\\Users\\*.txt").is_err());
        assert!(validate_path("C:\\Users\\a\0b").is_err());
    }

    /// A refused path never reaches the disk — the command answers `Err`, and
    /// no branch below `validate_path` runs. No grant is issued either: PA-55's
    /// grant sits below the validation, not beside it.
    #[test]
    fn the_command_refuses_a_relative_path() {
        let state = PreviewState::default();
        let scope = MemoryScope::default();
        assert!(preview_path(
            &state,
            &scope,
            "..\\..\\secrets.env",
            1,
            Duration::from_millis(200)
        )
        .is_err());
        assert_eq!(state.grants.remembered(), 0);
    }

    /// The asset URL is the string `convertFileSrc` builds, and the encoding is
    /// what keeps a space or a `#` in a path from truncating it.
    #[test]
    fn asset_urls_are_encoded_like_convert_file_src() {
        assert_eq!(
            asset_url(Path::new("C:\\my files\\a#b.png")),
            "http://asset.localhost/C%3A%5Cmy%20files%5Ca%23b.png"
        );
    }

    /// QL-10 is terminal: a path with no renderer still answers with a card.
    /// The shell is injected, so the answer does not depend on what this
    /// machine's thumbnail cache holds for a `.psd`.
    #[test]
    fn an_unknown_type_still_answers() {
        let dir = temp_dir("unknown");
        let path = dir.join("thing.psd");
        std::fs::write(&path, [0u8, 1, 2, 3]).unwrap();
        let state = PreviewState::default();
        let scope = MemoryScope::default();
        let preview = preview_path_with(&state, &scope, &path.to_string_lossy(), 1, &|_| None)
            .unwrap()
            .expect("nothing supersedes a single read");
        assert_eq!(preview.meta.size_bytes, 4);
        let PreviewBody::Unavailable { reason } = preview.body else {
            panic!("a shell with no thumbnail leaves QL-10's card");
        };
        assert_eq!(reason, "No preview for .psd files.");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The same routing with a shell that *does* answer: QL-8's thumbnail is
    /// the preview, and the card is the fall-through rather than the rule.
    #[test]
    fn a_shell_thumbnail_is_preferred_to_the_card() {
        let dir = temp_dir("thumb");
        let path = dir.join("thing.psd");
        std::fs::write(&path, [0u8, 1, 2, 3]).unwrap();
        let state = PreviewState::default();
        let scope = MemoryScope::default();
        let preview = preview_path_with(&state, &scope, &path.to_string_lossy(), 1, &|_| {
            Some("data:image/png;base64,SHELL".to_owned())
        })
        .unwrap()
        .expect("nothing supersedes a single read");
        assert_eq!(
            preview.body,
            PreviewBody::Thumbnail {
                png_data_url: "data:image/png;base64,SHELL".to_owned()
            }
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// QL-11's cap is enforced by the reader, not by the metadata: a file that
    /// grew since it was measured is still read head-and-tail rather than
    /// whole. The stale size is simulated by handing `read_capped` a `total`
    /// smaller than the file on disk, which is what a growing log looks like.
    #[test]
    fn a_file_larger_than_its_reported_size_is_still_capped() {
        let dir = temp_dir("grew");
        let path = dir.join("growing.log");
        std::fs::write(&path, vec![b'a'; TEXT_CAP as usize + 1]).unwrap();

        let (head, tail, omitted) = read_capped(&path, 5, &|| false).unwrap().unwrap();
        assert_eq!(head.len(), HEAD_CAP, "the head is capped whatever it said");
        assert_eq!(tail.expect("a tail").len(), TAIL_CAP);
        assert_eq!(omitted, TEXT_CAP + 1 - (HEAD_CAP + TAIL_CAP) as u64);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// QL-11 again, from the other side: only the head carries the BOM, so the
    /// tail of a UTF-16 file has to be decoded in the encoding the head named.
    /// Decoded as UTF-8 it would come back interleaved with NULs.
    #[test]
    fn an_over_cap_utf16_file_decodes_both_slices_the_same_way() {
        let dir = temp_dir("utf16");
        let path = dir.join("wide.txt");
        let mut bytes = vec![0xFF, 0xFE];
        let unit = |ch: u8, count: usize| -> Vec<u8> { [ch, 0].repeat(count) };
        bytes.extend(unit(b'a', HEAD_CAP / 2));
        bytes.extend(unit(b'm', TEXT_CAP as usize / 2));
        bytes.extend(unit(b'z', TAIL_CAP / 2));
        std::fs::write(&path, &bytes).unwrap();

        let PreviewBody::Text { body, tail, .. } = preview_of(&path).body else {
            panic!("a .txt with a UTF-16 BOM is text");
        };
        assert!(body.starts_with('a') && !body.contains('\0'));
        let tail = tail.expect("a tail");
        assert!(tail.ends_with('z'), "the tail decoded as UTF-16LE");
        assert!(
            !tail.contains('\0'),
            "a UTF-16 tail read as UTF-8 is NUL-strewn: {:?}",
            &tail[..8.min(tail.len())],
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// QL-9's cap is applied while walking, not after: ten thousand children
    /// cost one pass and a heap of two hundred.
    #[test]
    fn a_huge_folder_keeps_only_the_cap() {
        let seen = std::cell::Cell::new(0usize);
        let children = (0..10_000).map(|i| {
            seen.set(seen.get() + 1);
            FolderEntry {
                name: format!("f{i:05}.txt"),
                is_dir: i == 9_999,
                size_bytes: Some(1),
                modified_ms: None,
            }
        });
        let (entries, total) = top_entries(children);
        assert_eq!(seen.get(), 10_000, "the iterator is walked lazily, once");
        assert_eq!(entries.len(), FOLDER_CAP);
        assert_eq!(total, 10_000);
        // Directories first, then the alphabetical head of the files.
        assert!(entries[0].is_dir && entries[0].name == "f09999.txt");
        assert_eq!(entries[1].name, "f00000.txt");
        assert_eq!(entries[FOLDER_CAP - 1].name, "f00198.txt");
    }

    /// The two read paths' failure branches. Neither is an error the user can
    /// provoke, and both end at PS-16's named refusal rather than a panic.
    #[test]
    fn an_unreadable_folder_and_an_unreadable_file_answer_with_errors() {
        let missing = Path::new("C:\\flux-does-not-exist\\locked");
        assert!(folder_entries(missing).is_err());
        assert!(read_capped(&missing.join("x.txt"), 5, &|| false).is_err());

        // A file where a directory was expected: `read_dir` refuses it the same
        // way a permission-denied directory does.
        let dir = temp_dir("notadir");
        let file = dir.join("plain.txt");
        std::fs::write(&file, b"x").unwrap();
        assert!(folder_entries(&file).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// QL-4: an archive with no extension is still named in one whole phrase.
    #[test]
    fn an_extensionless_archive_names_itself_without_a_stray_dot() {
        let dir = temp_dir("bare-archive");
        let path = dir.join("bundle");
        std::fs::write(&path, b"7z\xbc\xaf\x27\x1crest of it").unwrap();
        let PreviewBody::Unavailable { reason } = preview_of(&path).body else {
            panic!("an archive is metadata only in v1");
        };
        assert_eq!(reason, "No preview for archives.");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// QL-3 over the branch that can take seconds: nineteen superseded reads
    /// never reach the shell at all.
    #[test]
    fn twenty_moves_leave_one_thumbnail_extraction() {
        let dir = temp_dir("cancel-thumb");
        let path = dir.join("art.psd");
        std::fs::write(&path, [0u8, 1, 2, 3]).unwrap();

        let state = Arc::new(PreviewState::default());
        let start = Arc::new(std::sync::Barrier::new(20));
        let extractions = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let raw = path.to_string_lossy().into_owned();
        let done: Vec<_> = (1..=20u64)
            .map(|generation| {
                let state = Arc::clone(&state);
                let start = Arc::clone(&start);
                let extractions = Arc::clone(&extractions);
                let raw = raw.clone();
                std::thread::spawn(move || {
                    state.generations.begin(generation);
                    start.wait();
                    let scope = MemoryScope::default();
                    preview_path_with(&state, &scope, &raw, generation, &|_| {
                        extractions.fetch_add(1, Ordering::SeqCst);
                        std::thread::sleep(Duration::from_millis(20));
                        Some("data:image/png;base64,SHELL".to_owned())
                    })
                    .unwrap()
                    .is_some()
                })
            })
            .collect();
        let completed = done
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .filter(|painted| *painted)
            .count();
        assert_eq!(completed, 1);
        assert_eq!(
            extractions.load(Ordering::SeqCst),
            1,
            "a superseded read never enters the shell branch",
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_missing_file_is_unavailable_not_an_error() {
        let preview = preview_of(Path::new("C:\\flux-does-not-exist\\nope.txt"));
        assert!(matches!(preview.body, PreviewBody::Unavailable { .. }));
    }
}
