//! Importing a theme file in one step (theme builder piece 4).
//!
//! The page never sends a path: Rust shows the picker, reads the file, runs the
//! same validator the themes folder uses, and writes a copy under a name it
//! made itself.

use std::io::Write;
use std::path::Path;

/// Longest slug, so a file name stays readable in Explorer and in Settings.
const SLUG_MAX: usize = 48;

/// Device names Windows reserves in every folder, whatever the extension.
const RESERVED: [&str; 22] = [
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
    "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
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
        for name in ["CON", "prn", "Aux", "NUL", "COM1", "com9", "LPT1", "lpt9"] {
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
        let dir = std::env::temp_dir().join(format!("flux-import-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let a = write_unique(&dir, "ember", b"one").unwrap();
        let b = write_unique(&dir, "ember", b"two").unwrap();
        let c = write_unique(&dir, "ember", b"three").unwrap();
        assert_eq!(a, "ember");
        assert_eq!(b, "ember-2");
        assert_eq!(c, "ember-3");
        assert_eq!(std::fs::read(dir.join("ember.css")).unwrap(), b"one");
        assert_eq!(std::fs::read(dir.join("ember-2.css")).unwrap(), b"two");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
