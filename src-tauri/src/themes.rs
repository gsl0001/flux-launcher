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

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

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
const MAX_BYTES: u64 = 256 * 1024;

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
}

pub fn themes_dir() -> Option<PathBuf> {
    crate::diag::local_root().map(|d| d.join("themes"))
}

/// `name:`, `hint:` and `base:` lines from the file's leading comment. Every
/// one is optional: a bare stylesheet is a theme named after its file.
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
        base: "slate".into(),
        css,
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
                    "base" if !value.is_empty() => theme.base = value,
                    _ => {}
                }
            }
        }
    }
    theme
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
                tracing::warn!("flux: widget theme {stem} is over 256 KB; skipped");
                return None;
            }
            match std::fs::read_to_string(&path) {
                Ok(css) => Some(parse(&stem, css)),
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
    crate::apps::open(&dir.to_string_lossy())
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
        assert_eq!(names, ["Alpha", "Zed"]);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
