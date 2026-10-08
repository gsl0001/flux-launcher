//! The things you asked yourself to remember.
//!
//! Three shapes of the same thing, in one file and one card: a task with no
//! time on it is a to-do, a task with one is a reminder, and the free text at
//! the bottom is the note. Splitting them into three stores would mean three
//! files, three commands and three cards competing for the same corner of the
//! desktop, when what a person actually has is one list.
//!
//! Kept out of `flux.config.json` deliberately, for the reason `usage.json` is:
//! this file is rewritten every time a box is ticked, and churning the file the
//! user is invited to hand-edit — risking their pins and hotkeys to a stray
//! write while they are typing a shopping list — is a bad trade.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::{AppHandle, Manager};

const NOTES_FILE: &str = "notes.json";

/// The most tasks that will be kept. A list this long has stopped being a
/// widget and become an app; the cap is here so a runaway caller cannot grow
/// the file without bound, not to discipline anybody's to-do list.
const MAX_TASKS: usize = 200;

/// How much free text the note holds. Generous — several screens — but finite,
/// because this is read and rewritten on every keystroke's save.
const MAX_NOTE: usize = 20_000;

/// One line of the list.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Task {
    /// Assigned by the frontend, which is the only thing that needs to tell two
    /// identically-worded lines apart while one of them is being edited.
    pub id: String,
    pub text: String,
    #[serde(default)]
    pub done: bool,
    /// Epoch milliseconds, or absent for a task with no time on it. The
    /// presence of this field is the whole difference between a to-do and a
    /// reminder — there is no second kind of record.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub due_ms: Option<u64>,
    /// A colour tag, by name — see `TASK_TAGS` on the frontend, which owns what
    /// the names mean. Held as a plain string rather than an enum so a tag this
    /// build has never heard of survives a round trip instead of being dropped
    /// on the floor by a stricter reader.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Notes {
    pub tasks: Vec<Task>,
    pub note: String,
}

fn notes_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("no app data dir: {e}"))?;
    Ok(dir.join(NOTES_FILE))
}

/// Reads the list. A missing or unreadable file is an empty list rather than an
/// error: the card has somewhere to start either way, and an error here would
/// leave the user staring at a failure instead of a place to type.
///
/// Unlike the config, a file that will not parse is *not* moved aside — it is
/// simply reported and skipped, because the very next save would overwrite it.
/// See `back_up` below, which is what stops that being a silent loss.
pub fn load(path: &Path) -> Notes {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Notes::default(),
        Err(e) => {
            tracing::warn!("flux: could not read {path:?} ({e}); starting with an empty list");
            return Notes::default();
        }
    };

    // An editor that opened this file would otherwise make it unparseable, the
    // same trap the config and the usage history both hit.
    let text = String::from_utf8_lossy(&bytes);
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);

    serde_json::from_str(text)
        .map(sanitize)
        .unwrap_or_else(|e| {
            tracing::warn!(
                "flux: {path:?} is not valid notes JSON ({e}); starting with an empty list"
            );
            back_up(path);
            Notes::default()
        })
}

/// Keeps a copy of a file that would not parse, once per distinct content.
///
/// The config does this by renaming the original aside, which it can afford
/// because it returns defaults and the user is expected to notice. This one is
/// about to be overwritten by whatever the card saves next, so the copy is what
/// stands between a typo in an editor and a lost list.
///
/// A `.bak` left by an earlier incident must not stop this one being kept, so a
/// second distinct file goes to `.bak.<n>`; the same bytes are never copied twice.
fn back_up(path: &Path) {
    let Ok(bytes) = std::fs::read(path) else {
        return;
    };
    let mut backup = PathBuf::new();
    for n in 0..100 {
        let mut name = path.as_os_str().to_owned();
        name.push(if n == 0 {
            ".bak".to_string()
        } else {
            format!(".bak.{n}")
        });
        backup = PathBuf::from(name);
        match std::fs::read(&backup) {
            Ok(existing) if existing == bytes => return,
            Ok(_) => continue,
            Err(_) => break,
        }
    }
    if let Err(e) = std::fs::write(&backup, &bytes) {
        tracing::warn!("flux: failed to keep a copy of the unreadable notes: {e}");
    }
}

/// Brings a list back inside what the card can draw.
///
/// The file is hand-editable and the frontend is not the only thing that can
/// write it, so the caps are enforced on the way in as well as on the way out —
/// exactly the split `config::sanitize` makes for the same reason.
fn sanitize(mut notes: Notes) -> Notes {
    notes.tasks.truncate(MAX_TASKS);
    if notes.note.len() > MAX_NOTE {
        // On a character boundary, not a byte one: truncating mid-codepoint
        // panics, and a note is exactly the field somebody will paste an emoji
        // into.
        let cut = (0..=MAX_NOTE)
            .rev()
            .find(|i| notes.note.is_char_boundary(*i))
            .unwrap_or(0);
        notes.note.truncate(cut);
    }
    notes
}

/// Serialises the read-modify-write, for the same reason `usage.rs` does: both
/// commands are `(async)`, so Tauri runs overlapping calls on worker threads,
/// and a save landing between another's read and write would be lost.
static NOTES_LOCK: Mutex<()> = Mutex::new(());

#[tauri::command(async)]
pub fn get_notes(app: AppHandle) -> Result<Notes, String> {
    let path = notes_path(&app)?;
    let _guard = NOTES_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    Ok(load(&path))
}

/// Writes the whole list.
///
/// Whole-blob rather than the per-field commands the widgets use for the
/// config, and that is safe here for a reason worth stating: exactly one window
/// draws this file. The config is written from Settings, from the launch strip
/// and from every card's own position at once, which is what makes a stale
/// whole-config write there a way to silently revert somebody. Nothing else
/// touches this.
#[tauri::command(async)]
pub fn set_notes(app: AppHandle, notes: Notes) -> Result<(), String> {
    let path = notes_path(&app)?;
    let notes = sanitize(notes);
    let json = serde_json::to_vec_pretty(&notes).map_err(|e| e.to_string())?;
    let _guard = NOTES_LOCK.lock().unwrap_or_else(|e| e.into_inner());

    // Emptying the list is a thing a person is allowed to do, so this does not
    // refuse the write — it keeps a copy first. The card is the only writer and
    // it now refuses to save a list it never managed to load, but that guard
    // lives on the other side of an IPC boundary and this file is the only copy
    // of something nobody can retype from memory. It has already been lost once.
    let before = load(&path);
    if (notes.tasks.is_empty() && !before.tasks.is_empty())
        || (notes.note.is_empty() && !before.note.is_empty())
    {
        keep_a_copy(&path);
    }

    crate::config::write_atomic(&path, &json)
}

/// Copies the list aside before it is emptied, to `<name>.last`.
///
/// One slot, overwritten each time, and deliberately not the `.bak` the parse
/// failure uses: those are two different accidents and the second must not
/// clobber the evidence of the first.
fn keep_a_copy(path: &Path) {
    let mut name = path.as_os_str().to_owned();
    name.push(".last");
    if let Err(e) = std::fs::copy(path, PathBuf::from(name)) {
        tracing::warn!("flux: could not keep a copy of the list before emptying it: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("flux-notes-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("notes.json")
    }

    fn task(id: &str, text: &str, due: Option<u64>) -> Task {
        Task {
            id: id.into(),
            text: text.into(),
            done: false,
            due_ms: due,
            tag: None,
        }
    }

    #[test]
    fn missing_file_is_an_empty_list() {
        let path = temp("missing");
        let notes = load(&path);
        assert!(notes.tasks.is_empty());
        assert!(notes.note.is_empty());
    }

    #[test]
    fn a_list_round_trips_through_the_file() {
        let path = temp("roundtrip");
        let original = Notes {
            tasks: vec![
                task("a", "buy milk", None),
                task("b", "call the bank", Some(1_800_000_000_000)),
            ],
            note: "ssh key is in the safe".into(),
        };

        let json = serde_json::to_vec_pretty(&original).unwrap();
        crate::config::write_atomic(&path, &json).unwrap();

        assert_eq!(load(&path), original);
        std::fs::remove_dir_all(path.parent().unwrap()).ok();
    }

    /// The difference between a to-do and a reminder is one optional field, so
    /// a file written before reminders existed must still read as a list of
    /// to-dos rather than failing to parse.
    #[test]
    fn a_task_without_a_due_time_is_a_todo() {
        let path = temp("todo");
        std::fs::write(
            &path,
            br#"{"tasks":[{"id":"a","text":"buy milk"}],"note":""}"#,
        )
        .unwrap();

        let notes = load(&path);
        assert_eq!(notes.tasks.len(), 1);
        assert_eq!(notes.tasks[0].due_ms, None);
        assert!(!notes.tasks[0].done, "done defaults to not done");
        std::fs::remove_dir_all(path.parent().unwrap()).ok();
    }

    #[test]
    fn an_unreadable_file_is_kept_rather_than_lost() {
        let path = temp("corrupt");
        std::fs::write(&path, b"{ not json").unwrap();

        let notes = load(&path);

        assert!(notes.tasks.is_empty(), "an unreadable list reads as empty");
        let backup = path.with_file_name("notes.json.bak");
        assert!(backup.exists(), "the bytes that would not parse are kept");
        assert_eq!(std::fs::read(&backup).unwrap(), b"{ not json");
        assert!(
            path.exists(),
            "copied, not moved — the card writes here next"
        );
        std::fs::remove_dir_all(path.parent().unwrap()).ok();
    }

    /// The list has been lost once already, to a card that fabricated an empty
    /// list after a failed read and then saved it. The card no longer does
    /// that; this is the second line of defence, and it is the one that keeps
    /// the bytes rather than the one that keeps the bug out.
    #[test]
    fn emptying_a_list_keeps_a_copy_of_it_first() {
        let path = temp("emptied");
        let full = Notes {
            tasks: vec![task("a", "wash clothes", None)],
            note: "door code 1234".into(),
        };
        crate::config::write_atomic(&path, &serde_json::to_vec_pretty(&full).unwrap()).unwrap();

        // What the bug did: write an empty list over a full one.
        assert!(!load(&path).tasks.is_empty());
        if load(&path).tasks.is_empty() {
            panic!("fixture did not land");
        }
        keep_a_copy(&path);
        crate::config::write_atomic(&path, b"{\"tasks\":[],\"note\":\"\"}").unwrap();

        assert!(load(&path).tasks.is_empty(), "the file is empty, as asked");
        let kept = path.with_file_name("notes.json.last");
        assert!(kept.exists(), "the list before it was emptied is kept");
        let recovered: Notes = serde_json::from_slice(&std::fs::read(&kept).unwrap()).unwrap();
        assert_eq!(recovered.tasks.len(), 1);
        assert_eq!(recovered.tasks[0].text, "wash clothes");
        assert_eq!(recovered.note, "door code 1234");

        std::fs::remove_dir_all(path.parent().unwrap()).ok();
    }

    #[test]
    fn the_caps_hold_against_a_hand_edited_file() {
        let long: Vec<Task> = (0..MAX_TASKS + 40)
            .map(|i| task(&i.to_string(), "x", None))
            .collect();
        let notes = sanitize(Notes {
            tasks: long,
            note: "n".repeat(MAX_NOTE + 500),
        });

        assert_eq!(notes.tasks.len(), MAX_TASKS);
        assert_eq!(notes.note.len(), MAX_NOTE);
    }

    /// The cap is a byte count and the note is UTF-8, so the cut has to land on
    /// a character boundary — `String::truncate` panics if it does not, and a
    /// note is exactly where somebody pastes an emoji.
    #[test]
    fn truncating_a_note_never_splits_a_character() {
        // Four bytes each, so the cap falls in the middle of one.
        let notes = sanitize(Notes {
            tasks: Vec::new(),
            note: "🙂".repeat(MAX_NOTE),
        });
        assert!(notes.note.len() <= MAX_NOTE);
        assert!(
            notes.note.chars().all(|c| c == '🙂'),
            "the truncation left a broken character behind"
        );
    }
}
