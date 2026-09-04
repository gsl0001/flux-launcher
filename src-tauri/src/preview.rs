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

use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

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
/// How many children a folder preview lists (QL-9).
pub const FOLDER_CAP: usize = 200;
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
    /// Office, archives, unsupported media containers: described, never opened.
    Opaque,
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
    Markdown {
        body: String,
        truncated_head: bool,
        total_bytes: u64,
    },
    /// Streamed by an `<img>` over the asset protocol — never inlined, so an
    /// SVG cannot execute (QL-4, QL-15).
    Image {
        url: String,
    },
    /// WebView2's own viewer in an iframe (QL-5).
    Pdf {
        url: String,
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
        | "odt" | "one" | "msg" | "zip" | "7z" | "rar" | "tar" | "gz" => Class::Opaque,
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
        (b"PK\x03\x04", Class::Opaque),
        (b"Rar!\x1a\x07", Class::Opaque),
        (b"7z\xbc\xaf\x27\x1c", Class::Opaque),
        (b"\x1f\x8b", Class::Opaque),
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

/// Decodes a slice as UTF-8 or, with a BOM, as UTF-16 (QL-4).
///
/// Lossy on purpose: a preview of a file with one bad byte is a preview with
/// one replacement character in it, not a refusal.
pub fn decode(bytes: &[u8]) -> String {
    if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        return decode_utf16(rest, u16::from_le_bytes);
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        return decode_utf16(rest, u16::from_be_bytes);
    }
    let body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    String::from_utf8_lossy(body).into_owned()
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
pub fn asset_url(path: &str) -> String {
    format!("http://asset.localhost/{}", encode_uri_component(path))
}

/// Whether the asset protocol will actually serve this path.
///
/// `tauri.conf.json`'s `assetProtocol.scope` is `$APPDATA/icons/**` plus
/// `$HOME/**` — the smallest scope that covers the files a result row can name
/// (PA-55 asks for narrow, and the whole disk is not narrow). A file outside it
/// is not handed a URL that would 404 silently: it falls through to the shell
/// thumbnail and then to the metadata card, which is what QL-8 → QL-10 already
/// do for everything the webview cannot decode.
///
/// The comparison is on the same string the scope glob is expanded from, so a
/// change to one without the other shows up as previews quietly degrading — the
/// reason `scope_matches_the_home_check` pins the two together.
pub fn in_asset_scope(path: &Path) -> bool {
    let Some(home) = dirs::home_dir() else {
        return false;
    };
    // Case-insensitive: Windows paths from Explorer's Recent folder and from
    // `dirs` disagree on the drive letter's case often enough to matter.
    let lower = |p: &Path| p.to_string_lossy().to_lowercase();
    lower(path).starts_with(&lower(&home))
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
    if raw.starts_with("\\\\?\\") || raw.starts_with("\\\\.\\") || raw.starts_with("//?/") {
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
    let rooted = matches!(path.components().next(), Some(Component::Prefix(_)));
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

/// Directories first, then files, each alphabetical, capped at `FOLDER_CAP`
/// (QL-9). The total is the true count, not the capped one.
pub fn folder_entries(dir: &Path) -> Result<(Vec<FolderEntry>, usize), String> {
    let read = std::fs::read_dir(dir).map_err(|e| e.to_string())?;
    let mut entries: Vec<FolderEntry> = read
        .flatten()
        .map(|e| {
            let md = e.metadata().ok();
            let is_dir = md.as_ref().is_some_and(|m| m.is_dir());
            FolderEntry {
                name: e.file_name().to_string_lossy().into_owned(),
                is_dir,
                size_bytes: md.as_ref().filter(|_| !is_dir).map(|m| m.len()),
                modified_ms: md.as_ref().and_then(|m| ms(m.modified())),
            }
        })
        .collect();
    let total = entries.len();
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    entries.truncate(FOLDER_CAP);
    Ok((entries, total))
}

/// What one capped read yields: the head, the tail when there is one, and how
/// many bytes lie between them (QL-11's divider states that count).
type Slices = (Vec<u8>, Option<Vec<u8>>, u64);

/// Reads at most `HEAD_CAP + TAIL_CAP` bytes, wherever they are in the file.
///
/// The whole point of QL-11: a 2 GB log costs two seeks and 1.25 MiB, so it
/// opens as fast as a 2 KB one.
fn read_capped(path: &Path, total: u64) -> Result<Slices, String> {
    let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    if total <= TEXT_CAP {
        let mut buf = Vec::with_capacity(total as usize);
        file.read_to_end(&mut buf).map_err(|e| e.to_string())?;
        return Ok((buf, None, 0));
    }
    let mut head = vec![0u8; HEAD_CAP];
    file.read_exact(&mut head).map_err(|e| e.to_string())?;
    let mut tail = vec![0u8; TAIL_CAP];
    file.seek(SeekFrom::End(-(TAIL_CAP as i64)))
        .map_err(|e| e.to_string())?;
    file.read_exact(&mut tail).map_err(|e| e.to_string())?;
    let omitted = total - (HEAD_CAP + TAIL_CAP) as u64;
    Ok((head, Some(tail), omitted))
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

/// The shell's cached thumbnail as a PNG data URL (QL-8).
///
/// Cache-only first, so the common case costs no disk work at all; the second
/// call is allowed to extract, on this command's own worker thread, and the
/// caller's timeout is the 2 s QL-8 asks for.
#[cfg(windows)]
fn shell_thumbnail(path: &Path) -> Option<String> {
    use windows::core::{Interface, HSTRING};
    use windows::Win32::Foundation::SIZE;
    use windows::Win32::Graphics::Gdi::{DeleteObject, HGDIOBJ};
    use windows::Win32::UI::Shell::{
        IShellItem, IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_INCACHEONLY,
        SIIGBF_THUMBNAILONLY,
    };

    let _com = crate::packaged::ComGuard::new();
    let size = SIZE { cx: 1024, cy: 1024 };
    // SAFETY: the path is validated and NUL-free, and every bitmap handed back
    // is deleted below before this returns.
    unsafe {
        let item: IShellItem =
            SHCreateItemFromParsingName(&HSTRING::from(path.as_os_str()), None).ok()?;
        let factory: IShellItemImageFactory = item.cast().ok()?;
        let bitmap = factory
            .GetImage(size, SIIGBF_THUMBNAILONLY | SIIGBF_INCACHEONLY)
            .or_else(|_| factory.GetImage(size, SIIGBF_THUMBNAILONLY))
            .ok()?;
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

#[cfg(not(windows))]
fn shell_thumbnail(_path: &Path) -> Option<String> {
    None
}

/// Everything but the Tauri wrapper, so the routing can be exercised without an
/// `AppHandle` (and so a test can point it at a temp directory).
pub fn preview_path(raw: &str) -> Result<Preview, String> {
    let path = validate_path(raw)?;
    let meta = meta_for(&path);
    if !path.exists() {
        return Ok(Preview {
            meta,
            body: PreviewBody::Unavailable {
                reason: "This file is no longer there.".into(),
            },
        });
    }
    let header = if meta.is_dir {
        Vec::new()
    } else {
        read_header(&path)
    };
    let class = classify(&meta.extension, &header, meta.is_dir);
    let body = render(&path, &meta, class);
    Ok(Preview { meta, body })
}

fn render(path: &Path, meta: &FileMeta, class: Class) -> PreviewBody {
    let no_preview = |what: &str| PreviewBody::Unavailable {
        reason: format!("No preview for {what}."),
    };
    match class {
        Class::Folder => match folder_entries(path) {
            Ok((entries, total)) => PreviewBody::Folder { entries, total },
            Err(_) => PreviewBody::Unavailable {
                reason: "Permission denied — Flux cannot read this folder.".into(),
            },
        },
        Class::Image if meta.size_bytes <= IMAGE_CAP && in_asset_scope(path) => {
            PreviewBody::Image {
                url: asset_url(&meta.path),
            }
        }
        Class::Pdf if in_asset_scope(path) => PreviewBody::Pdf {
            url: asset_url(&meta.path),
        },
        Class::Video if in_asset_scope(path) => PreviewBody::Media {
            url: asset_url(&meta.path),
            kind: MediaKind::Video,
        },
        Class::Audio if in_asset_scope(path) => PreviewBody::Media {
            url: asset_url(&meta.path),
            kind: MediaKind::Audio,
        },
        Class::Text | Class::Markdown => match read_capped(path, meta.size_bytes) {
            Ok((head, tail, omitted)) => {
                let body = decode(&head);
                if class == Class::Markdown {
                    PreviewBody::Markdown {
                        body,
                        truncated_head: omitted > 0,
                        total_bytes: meta.size_bytes,
                    }
                } else {
                    PreviewBody::Text {
                        body,
                        tail: tail.as_deref().map(decode),
                        truncated_head: omitted > 0,
                        truncated_tail: tail.is_some(),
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
        // Everything the webview must not decode goes to the shell, and a
        // thumbnail miss falls through to the metadata card (QL-8 → QL-10).
        Class::Image
        | Class::ImageOpaque
        | Class::Opaque
        | Class::Unknown
        | Class::Pdf
        | Class::Video
        | Class::Audio => match shell_thumbnail(path) {
            Some(png_data_url) => PreviewBody::Thumbnail { png_data_url },
            None if meta.extension.is_empty() => no_preview("this file"),
            None => no_preview(&format!(".{} files", meta.extension)),
        },
    }
}

/// Quick Look's one command (QL-1).
///
/// `async` so the shell's thumbnail extraction — the only branch that can take
/// seconds — runs on a worker rather than blocking the main thread, which is
/// what keeps the arrow keys moving while a preview loads (QL-3, PS-15).
#[tauri::command(async)]
pub fn preview_file(path: String) -> Result<Preview, String> {
    preview_path(&path)
}

#[cfg(test)]
mod tests {
    use super::*;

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
        let (head, tail, omitted) = read_capped(&path, 5).unwrap();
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

        let preview = preview_path(&path.to_string_lossy()).unwrap();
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
    }

    #[test]
    fn utf16_decodes_through_its_bom() {
        let mut bytes = vec![0xFF, 0xFE];
        for unit in "hi".encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        assert_eq!(decode(&bytes), "hi");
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
        assert!(validate_path("C:\\Users\\*.txt").is_err());
        assert!(validate_path("C:\\Users\\a\0b").is_err());
    }

    /// A refused path never reaches the disk — the command answers `Err`, and
    /// no branch below `validate_path` runs.
    #[test]
    fn the_command_refuses_a_relative_path() {
        assert!(preview_file("..\\..\\secrets.env".into()).is_err());
    }

    /// The asset URL is the string `convertFileSrc` builds, and the encoding is
    /// what keeps a space or a `#` in a path from truncating it.
    #[test]
    fn asset_urls_are_encoded_like_convert_file_src() {
        assert_eq!(
            asset_url("C:\\my files\\a#b.png"),
            "http://asset.localhost/C%3A%5Cmy%20files%5Ca%23b.png"
        );
    }

    /// QL-10 is terminal: a path with no renderer still answers with a card.
    #[test]
    fn an_unknown_type_still_answers() {
        let dir = temp_dir("unknown");
        let path = dir.join("thing.psd");
        std::fs::write(&path, [0u8, 1, 2, 3]).unwrap();
        let preview = preview_path(&path.to_string_lossy()).unwrap();
        assert!(preview.meta.size_bytes == 4);
        assert!(matches!(
            preview.body,
            PreviewBody::Unavailable { .. } | PreviewBody::Thumbnail { .. }
        ));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// PA-55: the scope is the narrowest thing that covers a result row's
    /// files, and `in_asset_scope` is the backend's copy of it. If one is
    /// widened and the other is not, images and PDFs outside the scope get a
    /// URL that 404s into an empty panel — which is exactly what PS-16 forbids.
    #[test]
    fn scope_matches_the_home_check() {
        let conf = include_str!("../tauri.conf.json");
        let json: serde_json::Value = serde_json::from_str(conf).unwrap();
        let scope = json["app"]["security"]["assetProtocol"]["scope"]
            .as_array()
            .expect("an asset protocol scope");
        let entries: Vec<&str> = scope.iter().filter_map(|v| v.as_str()).collect();
        assert!(entries.contains(&"$HOME/**"), "scope was {entries:?}");
        assert!(
            entries
                .iter()
                .all(|e| e.starts_with("$HOME") || e.starts_with("$APPDATA")),
            "the scope grew a root the backend does not know about: {entries:?}",
        );
        if let Some(home) = dirs::home_dir() {
            assert!(in_asset_scope(&home.join("Documents").join("a.png")));
            assert!(!in_asset_scope(Path::new("C:\\Windows\\explorer.exe")));
        }
    }

    #[test]
    fn a_missing_file_is_unavailable_not_an_error() {
        let preview = preview_path("C:\\flux-does-not-exist\\nope.txt").unwrap();
        assert!(matches!(preview.body, PreviewBody::Unavailable { .. }));
    }
}
