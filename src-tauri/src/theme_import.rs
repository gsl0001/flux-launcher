//! Importing a theme file in one step (theme builder piece 4).
//!
//! The page never sends a path: Rust shows the picker, reads the file, runs the
//! same validator the themes folder uses, and writes a copy under a name it
//! made itself.

use std::io::Write;
use std::path::Path;

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::themes::{self, ID_PREFIX, THEMES_CHANGED_EVENT};

/// Longest slug, so a file name stays readable in Explorer and in Settings.
const SLUG_MAX: usize = 48;

/// Device names Windows reserves in every folder, whatever the extension.
const RESERVED: [&str; 24] = [
    "con", "prn", "aux", "nul", "com0", "com1", "com2", "com3", "com4", "com5", "com6", "com7",
    "com8", "com9", "lpt0", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

/// A file stem made from a theme's display name: lowercase `a-z`, `0-9` and
/// single dashes, at most 48 characters, `theme` when nothing is left, and
/// never a reserved device name. Everything else, path separators and the
/// colon of an alternate data stream included, becomes a dash, so the result
/// can only ever name a file directly inside the themes folder.
pub(crate) fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    }
    out.truncate(SLUG_MAX);
    let out = out.trim_end_matches('-').to_string();
    if out.is_empty() {
        "theme".into()
    } else if RESERVED.contains(&out.as_str()) {
        format!("{out}-theme")
    } else {
        out
    }
}

/// Writes `bytes` to `<dir>/<stem>.css`, or `<stem>-2.css`, `-3` and so on when
/// that name is taken, and returns the stem used. `create_new`, so an existing
/// file is never opened for writing, let alone overwritten.
pub(crate) fn write_unique(dir: &Path, stem: &str, bytes: &[u8]) -> Result<String, String> {
    for n in 1..=999u32 {
        let candidate = if n == 1 {
            stem.to_string()
        } else {
            format!("{stem}-{n}")
        };
        let path = dir.join(format!("{candidate}.css"));
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut file) => {
                if let Err(e) = file.write_all(bytes).and_then(|()| file.sync_all()) {
                    drop(file);
                    let _ = std::fs::remove_file(&path);
                    return Err(format!("could not write the theme: {e}"));
                }
                return Ok(candidate);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("could not write the theme: {e}")),
        }
    }
    Err("the themes folder already has 999 themes with this name".into())
}

/// Whether `path` itself (not what it points at) is a junction, symlink or
/// other reparse point.
fn is_reparse_point(path: &Path) -> Result<bool, String> {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    let meta = std::fs::symlink_metadata(path)
        .map_err(|e| format!("could not read the themes folder: {e}"))?;
    Ok(meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0)
}

/// What an import did. Tagged so the page can switch on `status`.
// The enum shares its name with a variant because the wire status is "imported".
#[allow(clippy::enum_variant_names)]
#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum Imported {
    /// The user closed the picker.
    Cancelled,
    /// The validator said no; nothing was written.
    Refused { name: String, reason: String },
    /// Written as `file` in the themes folder; `id` is what `widget_theme` now holds.
    Imported {
        id: String,
        name: String,
        file: String,
    },
}

/// Reads, validates and copies one file into `dir`. Split from the command so
/// it has tests without a dialog or a config.
pub(crate) fn import_from(source: &Path, dir: &Path) -> Result<Imported, String> {
    let stem = source
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("theme")
        .to_string();
    let len = std::fs::metadata(source)
        .map_err(|e| format!("could not read the file: {e}"))?
        .len();
    let theme = if len > themes::MAX_BYTES {
        themes::refused(&stem, &themes::read_head(source), themes::REFUSED_TOO_LARGE)
    } else {
        let bytes = std::fs::read(source).map_err(|e| format!("could not read the file: {e}"))?;
        let verdict = themes::check_bytes(&stem, bytes.clone());
        if verdict.refused.is_none() {
            std::fs::create_dir_all(dir)
                .map_err(|e| format!("could not create the themes folder: {e}"))?;
            // The slug can only name a file directly inside `dir`, but the
            // folder itself could be a junction or a link swapped in to take
            // the write somewhere else.
            if is_reparse_point(dir)? {
                return Err("the themes folder is a link, so nothing was written".into());
            }
            let file_stem = write_unique(dir, &slug(&verdict.name), &bytes)?;
            return Ok(Imported::Imported {
                id: format!("{ID_PREFIX}{file_stem}"),
                name: verdict.name,
                file: format!("{file_stem}.css"),
            });
        }
        verdict
    };
    Ok(Imported::Refused {
        name: theme.name,
        reason: theme
            .refused
            .unwrap_or(themes::REFUSED_NOT_UTF8)
            .to_string(),
    })
}

/// Settings → Appearance → Import theme…: pick, read, validate, copy, and make
/// it the theme, with the launcher following it.
#[tauri::command(async)]
pub fn import_theme(app: AppHandle, window: tauri::WebviewWindow) -> Result<Imported, String> {
    let Some(source) = crate::savedialog::open_file(
        crate::savedialog::owner_of(&window),
        "Import a Flux theme",
        "Import",
        "Flux theme",
        "*.css",
    )?
    else {
        return Ok(Imported::Cancelled);
    };
    let dir = themes::themes_dir().ok_or("no local data folder")?;
    let out = import_from(&source, &dir)?;
    if let Imported::Imported { id, file, .. } = &out {
        // The copy is already in the folder, so a failure here must say so:
        // the theme is in the picker even though it was not switched on.
        let picked = |e: String| {
            format!("{file} was copied to the themes folder, but could not be picked: {e}")
        };
        let path = crate::config::config_path(&app).map_err(picked)?;
        crate::config::update(&path, |cfg| {
            cfg.widget_theme = id.clone();
            cfg.launcher_follows_widgets = true;
            true
        })
        .map_err(picked)?;
        if let Err(e) = app.emit(THEMES_CHANGED_EVENT, ()) {
            tracing::warn!("flux: could not announce the imported theme: {e}");
        }
        // Also what Settings' `useConfig` listens to, so the open page re-reads.
        crate::widgets::announce_change(&app);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_becomes_a_lowercase_slug() {
        assert_eq!(slug("Ember Glow"), "ember-glow");
        assert_eq!(slug("  Neon__Night!!  "), "neon-night");
        assert_eq!(slug("Café 2"), "caf-2");
    }

    #[test]
    fn path_and_stream_characters_cannot_escape_the_folder() {
        assert_eq!(slug("..\\..\\evil"), "evil");
        assert_eq!(slug("../x/y"), "x-y");
        assert_eq!(
            slug("theme.css:Zone.Identifier"),
            "theme-css-zone-identifier"
        );
        assert_eq!(slug("C:\\Windows\\win.ini"), "c-windows-win-ini");
    }

    #[test]
    fn reserved_device_names_get_a_suffix() {
        for name in [
            "CON", "prn", "Aux", "NUL", "COM0", "COM1", "com9", "LPT0", "LPT1", "lpt9",
        ] {
            let s = slug(name);
            assert_eq!(s, format!("{}-theme", name.to_ascii_lowercase()), "{name}");
        }
        assert_eq!(slug("console"), "console");
        assert_eq!(slug("com10"), "com10");
    }

    #[test]
    fn an_empty_or_symbol_only_name_is_theme() {
        assert_eq!(slug(""), "theme");
        assert_eq!(slug("!!!"), "theme");
        assert_eq!(slug("日本"), "theme");
    }

    #[test]
    fn a_slug_is_at_most_48_characters_and_never_ends_in_a_dash() {
        let long = "a".repeat(47) + " b c";
        let s = slug(&long);
        assert!(s.len() <= 48, "{s}");
        assert!(!s.ends_with('-'), "{s}");
        assert_eq!(slug(&"x".repeat(100)), "x".repeat(48));
    }

    #[test]
    fn a_second_import_with_the_same_name_gets_a_number() {
        let dir = temp("numbered");
        let a = write_unique(&dir, "ember", b"one").unwrap();
        let b = write_unique(&dir, "ember", b"two").unwrap();
        let c = write_unique(&dir, "ember", b"three").unwrap();
        assert_eq!(a, "ember");
        assert_eq!(b, "ember-2");
        assert_eq!(c, "ember-3");
        assert_eq!(std::fs::read(dir.join("ember.css")).unwrap(), b"one");
        assert_eq!(std::fs::read(dir.join("ember-2.css")).unwrap(), b"two");
    }

    /// A fresh folder, removed again when the test ends.
    struct Temp(std::path::PathBuf);

    impl std::ops::Deref for Temp {
        type Target = Path;
        fn deref(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn temp(name: &str) -> Temp {
        let dir = std::env::temp_dir().join(format!("flux-import-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Temp(dir)
    }

    #[test]
    fn a_themes_folder_that_is_a_junction_is_not_written_through() {
        let src = temp("src-junction");
        let target = temp("target-junction");
        let parent = temp("parent-junction");
        let link = parent.join("themes");
        let made = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(&link)
            .arg(&*target)
            .output()
            .unwrap();
        assert!(made.status.success(), "{made:?}");
        std::fs::write(src.join("a.css"), b"/* name: A */").unwrap();
        let out = import_from(&src.join("a.css"), &link);
        // The link only, before the folders go: never through it.
        std::fs::remove_dir(&link).unwrap();
        assert!(out.unwrap_err().contains("link"));
        assert_eq!(std::fs::read_dir(&*target).unwrap().count(), 0);
    }

    #[test]
    fn a_good_file_is_copied_byte_for_byte_under_its_header_name() {
        let src = temp("src-good");
        let dest = temp("dest-good");
        let body = b"\xEF\xBB\xBF/*\r\n * name: Ember Glow\r\n * format: 2\r\n */\r\n[data-widget-theme] { --w-bg: #111; }\r\n";
        std::fs::write(src.join("download (1).css"), body).unwrap();
        let out = import_from(&src.join("download (1).css"), &dest).unwrap();
        assert_eq!(
            out,
            Imported::Imported {
                id: "user:ember-glow".into(),
                name: "Ember Glow".into(),
                file: "ember-glow.css".into()
            }
        );
        assert_eq!(std::fs::read(dest.join("ember-glow.css")).unwrap(), body);
    }

    #[test]
    fn a_headerless_file_is_named_after_its_own_file() {
        let src = temp("src-bare");
        let dest = temp("dest-bare");
        std::fs::write(
            src.join("My Theme.css"),
            b"[data-part~=\"card\"] { color: red; }",
        )
        .unwrap();
        let out = import_from(&src.join("My Theme.css"), &dest).unwrap();
        assert!(matches!(out, Imported::Imported { ref id, .. } if id == "user:my-theme"));
    }

    #[test]
    fn a_refused_file_is_not_written() {
        let src = temp("src-bad");
        let dest = temp("dest-bad");
        std::fs::write(
            src.join("bad.css"),
            b"/* name: Bad */ a { background: url(a.png) }",
        )
        .unwrap();
        let out = import_from(&src.join("bad.css"), &dest).unwrap();
        assert_eq!(
            out,
            Imported::Refused {
                name: "Bad".into(),
                reason: crate::themes::REFUSED_URL.into()
            }
        );
        assert_eq!(std::fs::read_dir(&*dest).unwrap().count(), 0);
    }

    #[test]
    fn an_oversized_file_is_refused_without_reading_it_all() {
        let src = temp("src-big");
        let dest = temp("dest-big");
        let mut body = b"/* name: Big */\n".to_vec();
        body.resize(256 * 1024 + 1, b' ');
        std::fs::write(src.join("big.css"), &body).unwrap();
        let out = import_from(&src.join("big.css"), &dest).unwrap();
        assert_eq!(
            out,
            Imported::Refused {
                name: "Big".into(),
                reason: crate::themes::REFUSED_TOO_LARGE.into()
            }
        );
    }

    #[test]
    fn the_destination_folder_is_created_when_missing() {
        let src = temp("src-mk");
        let parent = temp("dest-mk");
        let dest = parent.join("themes");
        std::fs::write(src.join("a.css"), b"/* name: A */").unwrap();
        assert!(matches!(
            import_from(&src.join("a.css"), &dest).unwrap(),
            Imported::Imported { .. }
        ));
        assert!(dest.join("a.css").exists());
    }
}
