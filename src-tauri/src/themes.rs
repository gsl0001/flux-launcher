//! Widget themes you write yourself.
//!
//! A theme is one `.css` file in `%LocalAppData%\Flux\themes\`. When it is the
//! picked theme, every widget window injects it after the built-in styles, so
//! it can override any `--w-*` token and restyle any card part by its
//! `data-card` / `data-part` hooks — see `docs/widget-themes.md`.
//!
//! CSS rather than a token file, because a token file only reaches what the
//! cards already parameterised, which is colours again. The widget CSP still
//! applies: no script, and no `url()` or `@import` that leaves the machine.
//!
//! A file Flux cannot use (too large, not UTF-8, a `format` it does not read) is
//! still listed, with a reason code and no CSS, so Settings can say why.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use cssparser::{Parser, ParserInput, Token};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

/// Broadcast when a file in the themes folder changes. Must match
/// `THEMES_CHANGED_EVENT` in `commands.ts`.
pub const THEMES_CHANGED_EVENT: &str = "flux:themes-changed";

/// What `widget_theme` stores for a theme from this folder: `user:<file stem>`,
/// so a file called `glass.css` cannot shadow the built-in Glass.
pub const ID_PREFIX: &str = "user:";

/// A theme bigger than this is not a stylesheet, it is something else with a
/// `.css` extension, and every widget window would have to parse it.
pub(crate) const MAX_BYTES: u64 = 256 * 1024;

/// The built-in themes, in `WIDGET_THEMES` order (`widgetTheme.ts`); a Vitest
/// test reads this list and checks the two agree.
pub const BUILTIN_THEMES: [&str; 23] = [
    "noir",
    "slate",
    "glass",
    "carbon",
    "paper",
    "everforest",
    "kanagawa",
    "dawn",
    "matrix",
    "halftone",
    "aura",
    "holo",
    "gunmetal",
    "poster",
    "tokyo",
    "caelestia",
    "liquid",
    "thermal",
    "toybox",
    "playroom",
    "prism",
    "pebble",
    "pebble-dark",
];

/// What a theme with no `base`, or one this Flux does not have, is painted on.
const FALLBACK_BASE: &str = "slate";

/// The newest `format` this Flux reads.
const FORMAT_MAX: u32 = 2;

// Why a file is not used. The strings are reason codes: `widgetTheme.ts` maps
// each to the sentence Settings shows, and a Vitest test checks the two sets.
pub const REFUSED_TOO_LARGE: &str = "too-large";
pub const REFUSED_NOT_UTF8: &str = "not-utf8";
pub const REFUSED_FORMAT_NEWER: &str = "format-newer";
pub const REFUSED_FORMAT_UNREADABLE: &str = "format-unreadable";
pub const REFUSED_URL: &str = "url-not-image-data";
pub const REFUSED_IMPORT: &str = "import";
pub const REFUSED_FONT_FACE_URL: &str = "font-face-url";

const EXAMPLE_NAME: &str = "example.css";
const EXAMPLE: &str = include_str!("../../docs/widget-theme-example.css");

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct UserTheme {
    pub id: String,
    pub name: String,
    pub hint: String,
    /// The built-in theme this one starts from; its tokens apply first.
    pub base: String,
    pub css: String,
    /// The header's `format`; 1 when it has none.
    pub format: u32,
    /// Why the file is not used, as one of the `REFUSED_*` codes; `None` for a
    /// usable theme. A refused theme's `css` is empty, so it cannot be injected.
    pub refused: Option<&'static str>,
}

pub fn themes_dir() -> Option<PathBuf> {
    crate::diag::local_root().map(|d| d.join("themes"))
}

/// A whole number: 1 and 2 are read, anything larger is newer than this Flux,
/// and anything that is not plain digits is unreadable.
fn parse_format(value: &str) -> Result<u32, &'static str> {
    if value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
        return Err(REFUSED_FORMAT_UNREADABLE);
    }
    match value.parse::<u32>() {
        Ok(0) => Err(REFUSED_FORMAT_UNREADABLE),
        Ok(n) if n <= FORMAT_MAX => Ok(n),
        _ => Err(REFUSED_FORMAT_NEWER),
    }
}

fn resolve_base(value: &str) -> String {
    let lower = value.to_ascii_lowercase();
    if BUILTIN_THEMES.contains(&lower.as_str()) {
        lower
    } else {
        FALLBACK_BASE.into()
    }
}

/// A file listed so Settings can say why it is not used.
/// Its header still names it and picks its base, read from `head` (the file's
/// first bytes, decoded leniently), so a refused pick paints the base it asked
/// for rather than Slate.
pub(crate) fn refused(stem: &str, head: &[u8], reason: &'static str) -> UserTheme {
    let header = parse(stem, String::from_utf8_lossy(head).into_owned());
    UserTheme {
        css: String::new(),
        refused: Some(reason),
        ..header
    }
}

/// Enough of an oversized file to read its header without loading the rest.
pub(crate) const HEAD_BYTES: u64 = 4096;

pub(crate) fn read_head(path: &Path) -> Vec<u8> {
    use std::io::Read;
    let mut head = Vec::new();
    if let Ok(file) = std::fs::File::open(path) {
        let _ = file.take(HEAD_BYTES).read_to_end(&mut head);
    }
    head
}

/// `name:`, `hint:`, `base:` and `format:` lines from the file's leading
/// comment. Every one is optional: a bare stylesheet is a theme named after its
/// file.
fn parse(stem: &str, css: String) -> UserTheme {
    // Notepad and PowerShell 5 save UTF-8 with a BOM. Left in, it hides the
    // header and turns the first selector into one that matches nothing.
    let css = match css.strip_prefix('\u{feff}') {
        Some(rest) => rest.to_string(),
        None => css,
    };
    let mut theme = UserTheme {
        id: format!("{ID_PREFIX}{stem}"),
        name: stem.to_string(),
        hint: "Your theme".into(),
        base: FALLBACK_BASE.into(),
        css,
        format: 1,
        refused: None,
    };
    let head = theme.css.trim_start();
    if let Some(body) = head
        .strip_prefix("/*")
        .and_then(|rest| rest.split("*/").next())
    {
        for line in body.lines() {
            let line = line.trim().trim_start_matches('*').trim();
            if let Some((key, value)) = line.split_once(':') {
                let value = value.trim().to_string();
                match key.trim().to_ascii_lowercase().as_str() {
                    "name" if !value.is_empty() => theme.name = value,
                    "hint" => theme.hint = value,
                    "base" if !value.is_empty() => theme.base = resolve_base(&value),
                    "format" if !value.is_empty() => match parse_format(&value) {
                        Ok(n) => theme.format = n,
                        Err(reason) => theme.refused = Some(reason),
                    },
                    _ => {}
                }
            }
        }
    }
    if theme.refused.is_none() {
        theme.refused = scan_urls(&theme.css);
    }
    if theme.refused.is_some() {
        theme.css.clear();
    }
    theme
}

#[derive(Clone, Copy, Default)]
struct Scope {
    /// Inside `@font-face { … }`: any URL at all is refused.
    font_face: bool,
    /// Inside `url(`, `src(`, `image-set(` or `-webkit-image-set(`: a string is a URL.
    strings_are_urls: bool,
}

/// The first reason the stylesheet's URLs make it unusable, or `None`. The
/// tokenizer decodes escapes and skips comments, so `u\72l(` is a `url(` and a
/// commented-out `@import` is nothing.
fn scan_urls(css: &str) -> Option<&'static str> {
    let mut input = ParserInput::new(css);
    let mut parser = Parser::new(&mut input);
    scan(&mut parser, Scope::default())
}

fn check_url(url: &str, scope: Scope) -> Option<&'static str> {
    if scope.font_face {
        return Some(REFUSED_FONT_FACE_URL);
    }
    let lower = url.trim().to_ascii_lowercase();
    (!lower.starts_with("data:image/")).then_some(REFUSED_URL)
}

fn scan(parser: &mut Parser<'_, '_>, scope: Scope) -> Option<&'static str> {
    let mut font_face_next = false;
    loop {
        let token = match parser.next_including_whitespace_and_comments() {
            Ok(t) => t.clone(),
            Err(_) => return None,
        };
        let found = match token {
            Token::UnquotedUrl(ref u) => check_url(u, scope),
            Token::BadUrl(_) => Some(if scope.font_face {
                REFUSED_FONT_FACE_URL
            } else {
                REFUSED_URL
            }),
            Token::QuotedString(ref s) if scope.strings_are_urls => check_url(s, scope),
            Token::AtKeyword(ref name) if name.eq_ignore_ascii_case("import") => {
                Some(REFUSED_IMPORT)
            }
            Token::AtKeyword(ref name) => {
                font_face_next = name.eq_ignore_ascii_case("font-face");
                None
            }
            Token::Function(ref name) => {
                let n = name.to_ascii_lowercase();
                let inner = Scope {
                    strings_are_urls: matches!(
                        n.as_str(),
                        "url" | "src" | "image-set" | "-webkit-image-set"
                    ),
                    ..scope
                };
                nested(parser, inner)
            }
            Token::CurlyBracketBlock => {
                let inner = Scope {
                    font_face: scope.font_face || font_face_next,
                    ..scope
                };
                font_face_next = false;
                nested(parser, inner)
            }
            Token::ParenthesisBlock | Token::SquareBracketBlock => nested(parser, scope),
            Token::Semicolon => {
                font_face_next = false;
                None
            }
            _ => None,
        };
        if found.is_some() {
            return found;
        }
    }
}

fn nested(parser: &mut Parser<'_, '_>, scope: Scope) -> Option<&'static str> {
    parser
        .parse_nested_block(|p| {
            let found = scan(p, scope);
            // `parse_nested_block` fails unless the block is fully consumed.
            while p.next_including_whitespace_and_comments().is_ok() {}
            Ok::<_, cssparser::ParseError<'_, ()>>(found)
        })
        .unwrap_or(None)
}

/// A file's verdict from its raw bytes: size, then UTF-8, then the text itself.
pub(crate) fn check_bytes(stem: &str, bytes: Vec<u8>) -> UserTheme {
    if bytes.len() as u64 > MAX_BYTES {
        let head = &bytes[..bytes.len().min(HEAD_BYTES as usize)];
        return refused(stem, head, REFUSED_TOO_LARGE);
    }
    match String::from_utf8(bytes) {
        Ok(css) => parse(stem, css),
        Err(e) => refused(stem, e.as_bytes(), REFUSED_NOT_UTF8),
    }
}

fn read_dir(dir: &Path) -> Vec<UserTheme> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut themes: Vec<UserTheme> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if !path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("css"))
            {
                return None;
            }
            let stem = path.file_stem()?.to_str()?.to_string();
            if entry.metadata().ok()?.len() > MAX_BYTES {
                tracing::warn!("flux: widget theme {stem} is over 256 KB; refused");
                return Some(refused(&stem, &read_head(&path), REFUSED_TOO_LARGE));
            }
            match std::fs::read(&path) {
                Ok(bytes) => Some(check_bytes(&stem, bytes)),
                Err(e) => {
                    tracing::warn!("flux: could not read widget theme {stem}: {e}");
                    None
                }
            }
        })
        .collect();
    themes.sort_by_key(|t| t.name.to_lowercase());
    themes
}

#[tauri::command(async)]
pub fn list_widget_themes() -> Vec<UserTheme> {
    themes_dir().map(|d| read_dir(&d)).unwrap_or_default()
}

/// Where Windows really keeps the themes folder for a packaged Flux: writes
/// under `%LOCALAPPDATA%` from an MSIX package land in the package's
/// `LocalCache\Local`. Flux itself never needs this, because its own reads are
/// redirected the same way; Explorer, outside the package, does.
fn redirected_themes_dir(local_app_data: &Path, family: &str) -> PathBuf {
    local_app_data
        .join("Packages")
        .join(family)
        .join("LocalCache")
        .join("Local")
        .join("Flux")
        .join("themes")
}

/// The folder to show in Explorer.
fn folder_to_open(dir: &Path) -> PathBuf {
    if crate::startup::is_packaged() {
        if let (Some(local), Some(family)) = (
            dirs::data_local_dir(),
            crate::startup::package_family_name(),
        ) {
            let real = redirected_themes_dir(&local, &family);
            if real.is_dir() {
                return real;
            }
        }
    }
    dir.to_path_buf()
}

/// Opens the folder in Explorer, creating it — with an example to copy — the
/// first time, so there is never an empty folder and no idea what goes in it.
#[tauri::command(async)]
pub fn open_themes_folder() -> Result<(), String> {
    let dir = themes_dir().ok_or("no local data folder")?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // Only when the example is not there at all: a list that came back empty
    // may just mean the user's edited copy no longer parses, and overwriting it
    // would throw their edits away.
    let example = dir.join(EXAMPLE_NAME);
    if read_dir(&dir).is_empty() && !example.exists() {
        std::fs::write(example, EXAMPLE).map_err(|e| e.to_string())?;
    }
    crate::apps::open(&folder_to_open(&dir).to_string_lossy())
}

/// Every file's name, size and write time, or `None` while the folder does not
/// exist. Per file rather than the newest time: an Explorer copy keeps the
/// source's write time, which may be older than another file's.
fn stamp(dir: &Path) -> Option<Vec<(std::ffi::OsString, u64, SystemTime)>> {
    let mut entries: Vec<_> = std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            Some((e.file_name(), meta.len(), meta.modified().ok()?))
        })
        .collect();
    entries.sort();
    Some(entries)
}

/// Saving a theme file redraws the widgets, so a theme is written with the
/// result on screen rather than through a restart.
///
/// ponytail: one `read_dir` a second on a folder of a few files; a
/// `ReadDirectoryChangesW` watcher if anyone ever keeps hundreds of themes.
pub fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let Some(dir) = themes_dir() else { return };
        let mut last = stamp(&dir);
        loop {
            std::thread::sleep(Duration::from_secs(1));
            let now = stamp(&dir);
            if now != last {
                last = now;
                // Its own event rather than the config one: every drag-end
                // announces a config change, and re-reading every theme file
                // in every widget window on each of those was wasted work.
                if let Err(e) = app.emit(THEMES_CHANGED_EVENT, ()) {
                    tracing::warn!("flux: could not announce a theme change: {e}");
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_packaged_folder_is_under_the_package_local_cache() {
        let local = std::path::Path::new(r"C:\Users\u\AppData\Local");
        assert_eq!(
            redirected_themes_dir(local, "Flux_abc123"),
            std::path::PathBuf::from(
                r"C:\Users\u\AppData\Local\Packages\Flux_abc123\LocalCache\Local\Flux\themes"
            ),
        );
    }

    #[derive(serde::Deserialize)]
    struct Case {
        refused: Option<String>,
        format: u32,
    }

    #[test]
    fn every_shared_fixture_gets_its_expected_verdict() {
        let dir =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/lib/__fixtures__/theme-import");
        let cases: std::collections::BTreeMap<String, Case> =
            serde_json::from_str(&std::fs::read_to_string(dir.join("cases.json")).unwrap())
                .unwrap();
        assert!(cases.len() >= 27);
        for (file, case) in cases {
            let bytes = std::fs::read(dir.join(&file)).unwrap();
            let stem = file.trim_end_matches(".css");
            let t = check_bytes(stem, bytes);
            assert_eq!(t.refused.map(str::to_string), case.refused, "{file}");
            assert_eq!(t.format, case.format, "{file}");
        }
    }

    #[test]
    fn the_size_limit_is_inclusive() {
        let ok = check_bytes("x", vec![b' '; MAX_BYTES as usize]);
        assert_eq!(ok.refused, None);
        let big = check_bytes("x", vec![b' '; MAX_BYTES as usize + 1]);
        assert_eq!(big.refused, Some(REFUSED_TOO_LARGE));
    }

    #[test]
    fn a_bare_stylesheet_is_named_after_its_file() {
        let t = parse("neon", ".x { color: red }".into());
        assert_eq!(t.id, "user:neon");
        assert_eq!(t.name, "neon");
        assert_eq!(t.base, "slate");
    }

    #[test]
    fn the_leading_comment_names_it_and_picks_a_base() {
        let t = parse(
            "neon",
            "/*\n * name: Neon Tube\n * hint: Pink glow, mono numbers\n * base: carbon\n */\n:root{}".into(),
        );
        assert_eq!(t.name, "Neon Tube");
        assert_eq!(t.hint, "Pink glow, mono numbers");
        assert_eq!(t.base, "carbon");
    }

    #[test]
    fn a_byte_order_mark_is_stripped() {
        let t = parse("x", "\u{feff}/* name: Marked */\n:root{}".into());
        assert_eq!(t.name, "Marked");
        assert!(t.css.starts_with("/*"));
    }

    #[test]
    fn a_comment_further_down_is_not_metadata() {
        let t = parse("x", ".a{}\n/* name: Nope */".into());
        assert_eq!(t.name, "x");
    }

    #[test]
    fn the_folder_lists_css_only_sorted_by_name() {
        let dir = std::env::temp_dir().join(format!("flux-themes-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("b.css"), "/* name: Zed */").unwrap();
        std::fs::write(dir.join("a.css"), "/* name: Alpha */").unwrap();
        std::fs::write(dir.join("notes.txt"), "not a theme").unwrap();
        std::fs::write(dir.join("huge.css"), vec![b' '; MAX_BYTES as usize + 1]).unwrap();

        let names: Vec<_> = read_dir(&dir).into_iter().map(|t| t.name).collect();
        assert_eq!(names, ["Alpha", "huge", "Zed"]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn format_defaults_to_one_and_accepts_one_and_two() {
        assert_eq!(parse("x", "/* name: A */".into()).format, 1);
        assert_eq!(parse("x", "/* format: 1 */".into()).format, 1);
        let t = parse("x", "/*\n * format: 2\n */\n.a{}".into());
        assert_eq!(t.format, 2);
        assert_eq!(t.refused, None);
    }

    #[test]
    fn a_newer_format_is_refused() {
        for v in ["3", "10", "99999999999999999999"] {
            let t = parse("x", format!("/* format: {v} */\n.a{{}}"));
            assert_eq!(t.refused, Some(REFUSED_FORMAT_NEWER), "format {v}");
            assert!(t.css.is_empty(), "a refused theme carries no css");
        }
    }

    #[test]
    fn an_unreadable_format_is_refused() {
        for v in ["2.0", "two", "0", "-1", "+2", "2 beta"] {
            let t = parse("x", format!("/* format: {v} */\n.a{{}}"));
            assert_eq!(t.refused, Some(REFUSED_FORMAT_UNREADABLE), "format {v}");
        }
    }

    #[test]
    fn an_empty_format_line_means_one() {
        assert_eq!(parse("x", "/* format: */".into()).format, 1);
    }

    #[test]
    fn an_unknown_or_missing_base_is_slate() {
        assert_eq!(parse("x", "/* base: sparkle */".into()).base, "slate");
        assert_eq!(parse("x", "/* name: A */".into()).base, "slate");
        assert_eq!(parse("x", "/* base: Carbon */".into()).base, "carbon");
        assert_eq!(
            parse("x", "/* base: Pebble-Dark */".into()).base,
            "pebble-dark"
        );
    }

    #[test]
    fn oversized_and_non_utf8_files_are_listed_as_refused() {
        let dir = std::env::temp_dir().join(format!("flux-themes-refused-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("huge.css"), vec![b' '; MAX_BYTES as usize + 1]).unwrap();
        std::fs::write(dir.join("latin.css"), [b'/', b'*', 0xE9, b'*', b'/']).unwrap();
        std::fs::write(dir.join("edge.css"), vec![b' '; MAX_BYTES as usize]).unwrap();

        let listed = read_dir(&dir);
        let by_id = |id: &str| listed.iter().find(|t| t.id == id).unwrap().clone();
        assert_eq!(by_id("user:huge").refused, Some(REFUSED_TOO_LARGE));
        assert_eq!(by_id("user:latin").refused, Some(REFUSED_NOT_UTF8));
        assert_eq!(
            by_id("user:edge").refused,
            None,
            "exactly 256 KB is allowed"
        );
        assert!(by_id("user:huge").css.is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_refused_file_keeps_the_name_and_base_its_header_gives() {
        let dir =
            std::env::temp_dir().join(format!("flux-themes-refused-head-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut big = b"/*\n * name: Big Paper\n * base: paper\n */\n".to_vec();
        big.resize(MAX_BYTES as usize + 1, b' ');
        std::fs::write(dir.join("big.css"), big).unwrap();
        std::fs::write(
            dir.join("latin.css"),
            b"/* name: Latin\n * base: carbon */\n.a{content:\"\xE9\"}",
        )
        .unwrap();

        let listed = read_dir(&dir);
        let by_id = |id: &str| listed.iter().find(|t| t.id == id).unwrap().clone();
        let big = by_id("user:big");
        assert_eq!(
            (big.name.as_str(), big.base.as_str()),
            ("Big Paper", "paper")
        );
        assert_eq!(big.refused, Some(REFUSED_TOO_LARGE));
        assert!(big.css.is_empty());
        let latin = by_id("user:latin");
        assert_eq!(
            (latin.name.as_str(), latin.base.as_str()),
            ("Latin", "carbon")
        );
        assert_eq!(latin.refused, Some(REFUSED_NOT_UTF8));
        assert!(latin.css.is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn every_bundled_theme_is_a_usable_format_one_file() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../docs/themes");
        let listed = read_dir(&dir);
        assert_eq!(listed.len(), 6);
        for t in listed {
            assert_eq!(t.refused, None, "{}", t.id);
            assert_eq!(t.format, 1, "{}", t.id);
            assert!(BUILTIN_THEMES.contains(&t.base.as_str()), "{}", t.id);
        }
    }

    #[test]
    fn the_example_is_a_format_two_theme() {
        let t = parse("example", EXAMPLE.into());
        assert_eq!(t.format, 2);
        assert_eq!(t.refused, None);
        assert_eq!(t.base, "carbon");
    }
}
