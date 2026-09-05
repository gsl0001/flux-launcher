//! KB-8's three Explorer verbs, as commands rather than as console shims.
//!
//! Each of these used to be a program name and an argument list handed to
//! `run_program` from the frontend. Two of the three were wrong in a way the
//! frontend could not fix:
//!
//!   - "open a terminal here" spelled its directory into a `cmd` command line
//!     (`cmd /c start cmd /d /k "cd /d <path>"`). `cmd` re-parses that string,
//!     so a folder named `Invoices&calc` ran `calc`, a path with spaces broke
//!     at the first one, and a UNC path could not be `cd`'d into at all. There
//!     is no quoting that makes a nested `cmd` command line safe, so there is
//!     no command line: the directory is the child's working directory, set by
//!     `CreateProcess`, which takes it as data.
//!   - "open with…" went through `rundll32 shell32.dll,OpenAs_RunDLL <path>`,
//!     whose one argument is likewise a string that `rundll32` splits. The
//!     shell's own `openas` verb takes the path as a field of a struct.
//!
//! The planning half of each verb is pure and the launching half is not, so
//! the argument shape can be asserted for the paths that used to break without
//! opening a window.

use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::Command;

use windows::core::PCWSTR;
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::Shell::{
    ILCreateFromPathW, ILFree, SHOpenFolderAndSelectItems, ShellExecuteExW, SEE_MASK_INVOKEIDLIST,
    SEE_MASK_NOASYNC, SHELLEXECUTEINFOW,
};
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

use crate::actions::ComGuard;

/// A terminal is the one verb here that wants a console of its own; every other
/// spawn in Flux hides one. `cmd.exe` with no console is a process the user
/// cannot see or type into.
const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// How a terminal is started: a program, its arguments, and the directory it
/// starts in.
///
/// The directory is never in `args`. That is the whole point of the type: the
/// only place a path is safe is a field the kernel copies verbatim, and a plan
/// whose `args` mention the directory would be the bug this replaced.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalPlan {
    pub program: String,
    pub args: Vec<String>,
    pub cwd: String,
}

/// A share rather than a drive: `\\server\share\…`. The extended-length form of
/// a local path, `\\?\C:\…`, starts the same way and is not one of these.
fn is_unc(dir: &str) -> bool {
    // `\\?\UNC\server\share` is the extended-length spelling of a share;
    // every other `\\?\` path is local.
    dir.starts_with(r"\\?\UNC\") || (dir.starts_with(r"\\") && !dir.starts_with(r"\\?\"))
}

/// Windows Terminal if it is installed; on a share, PowerShell; `cmd.exe`
/// otherwise.
///
/// `wt.exe` still takes `-d <dir>` as well as the working directory: it is a
/// launcher for its own tab, and the tab's directory is a setting rather than
/// something it inherits. `-d` and the path are two argv entries, so nothing
/// re-parses either.
///
/// `cmd.exe` is the wrong shell for a share. It cannot hold a UNC working
/// directory at all — it says so on start-up and puts the user in `C:\Windows`
/// instead — so "open a terminal here" would open a terminal somewhere else,
/// which is worse than refusing. PowerShell's provider holds one, so that is
/// the fallback where `wt.exe` is not installed.
pub fn terminal_launch_plan(dir: &str, windows_terminal: bool) -> TerminalPlan {
    let program = if windows_terminal {
        "wt.exe"
    } else if is_unc(dir) {
        "powershell.exe"
    } else {
        "cmd.exe"
    };
    TerminalPlan {
        program: program.into(),
        args: if windows_terminal {
            vec!["-d".into(), dir.into()]
        } else {
            Vec::new()
        },
        cwd: dir.into(),
    }
}

/// Whether `wt.exe` is installed, asked once.
///
/// The probe spawns `where`, and the answer cannot change while Flux is
/// running in any way that matters: a terminal installed mid-session is worth
/// one restart, and a process spawned on every `Shift+Enter` is not.
fn windows_terminal_installed() -> bool {
    static INSTALLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *INSTALLED.get_or_init(|| on_path("wt.exe"))
}

fn on_path(program: &str) -> bool {
    Command::new("where")
        .arg(program)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map(|out| out.status.success())
        .unwrap_or(false)
}

/// The directory a terminal may be opened in, or why it may not.
///
/// A path that is not a directory is refused here rather than handed to
/// `CreateProcess`, whose failure for a missing working directory is a bare
/// numeric error with nothing in it to show a user.
pub fn terminal_dir(dir: &str) -> Result<&str, String> {
    let trimmed = dir.trim();
    if trimmed.is_empty() {
        return Err("no folder to open a terminal in".into());
    }
    if !Path::new(trimmed).is_dir() {
        return Err(format!("{trimmed} is not a folder"));
    }
    Ok(trimmed)
}

#[tauri::command(async)]
pub fn open_terminal_at(dir: String) -> Result<(), String> {
    let dir = terminal_dir(&dir)?;
    let plan = terminal_launch_plan(dir, windows_terminal_installed());
    tracing::debug!(program = %plan.program, cwd = %plan.cwd, "opening a terminal");
    Command::new(&plan.program)
        .args(&plan.args)
        .current_dir(&plan.cwd)
        .creation_flags(CREATE_NEW_CONSOLE)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("could not open a terminal in {}: {e}", plan.cwd))
}

/// What `ShellExecuteEx` is asked for, as the two strings it is asked with.
///
/// `file` is the path exactly as it arrived: the shell takes it as a field, not
/// as a command line, so quoting it would make the quotes part of the name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerbPlan {
    pub verb: &'static str,
    pub file: String,
}

/// The "Open with…" chooser, which is the shell's `openas` verb.
pub fn open_with_plan(path: &str) -> Result<VerbPlan, String> {
    Ok(VerbPlan {
        verb: "openas",
        file: existing(path)?.to_string(),
    })
}

/// A path that is on disk, or why it is not.
///
/// Both live verbs below reach the shell, which answers a missing path with a
/// modal error box over the desktop. Refusing here keeps the failure in the
/// overlay's own notification strip, where the user is looking.
fn existing(path: &str) -> Result<&str, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("no path".into());
    }
    if !Path::new(trimmed).exists() {
        return Err(format!("{trimmed} is no longer there"));
    }
    Ok(trimmed)
}

/// A null-terminated UTF-16 string, which is the only shape the two calls below
/// accept. Separate from the callers so the encoding has a test of its own.
pub fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

/// The calling window is handed to the chooser as its owner, so the dialog is
/// modal to Flux rather than parented to the desktop — where it can fall behind
/// the window that opened it and leave that window clickable underneath. This
/// is `savedialog.rs`'s arrangement, for the same reason.
#[tauri::command(async)]
pub fn open_with_dialog(window: tauri::WebviewWindow, path: String) -> Result<(), String> {
    let owner = match window.hwnd() {
        Ok(h) => Some(h.0 as isize),
        Err(e) => {
            tracing::warn!("flux: no window handle for the Open with chooser: {e}");
            None
        }
    };
    open_with_owned(owner, path)
}

/// The chooser, with the owner already resolved: a `WebviewWindow` cannot be
/// built in a test, and the live verb below is run by hand.
fn open_with_owned(owner: Option<isize>, path: String) -> Result<(), String> {
    let plan = open_with_plan(&path)?;
    // The chooser is a shell dialog, so this thread needs an apartment for as
    // long as the call takes — `SEE_MASK_NOASYNC` keeps it here rather than
    // handing the work to a thread that is about to lose its COM state.
    let _com = ComGuard::new();
    let verb = wide(plan.verb);
    let file = wide(&plan.file);
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_INVOKEIDLIST | SEE_MASK_NOASYNC,
        hwnd: HWND(owner.unwrap_or(0) as *mut core::ffi::c_void),
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(file.as_ptr()),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    unsafe { ShellExecuteExW(&mut info) }
        .map_err(|e| format!("could not open the chooser for {}: {e}", plan.file))
}

#[tauri::command(async)]
pub fn reveal_in_explorer(path: String) -> Result<(), String> {
    let path = existing(&path)?.to_string();
    let _com = ComGuard::new();
    let wide = wide(&path);
    // The fully qualified item, handed in as the *folder* with no children
    // named: that is the documented way to say "open the parent and select
    // this", and it is why this is not `explorer /select,` — a switch whose
    // argument is a command-line fragment with a comma in it.
    let item = unsafe { ILCreateFromPathW(PCWSTR(wide.as_ptr())) };
    if item.is_null() {
        return Err(format!("could not resolve {path}"));
    }
    let shown = unsafe { SHOpenFolderAndSelectItems(item, None, 0) };
    unsafe { ILFree(Some(item)) };
    shown.map_err(|e| format!("could not show {path} in Explorer: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The three shapes the old command line broke on: a space, a `cmd`
    /// metacharacter, and a UNC root that `cd` cannot enter.
    const SHAPES: [&str; 3] = [r"C:\Program Files\a b", r"C:\dir&name", r"\\server\share\f"];

    #[test]
    fn a_terminal_carries_its_directory_out_of_band() {
        for dir in SHAPES {
            for wt in [false, true] {
                let plan = terminal_launch_plan(dir, wt);
                assert_eq!(plan.cwd, dir, "{dir} lost its working directory");
                // The directory may appear as an argv entry — argv is a list,
                // and `wt` needs it there — but never inside a string that
                // another program will split again.
                assert!(
                    plan.args.iter().all(|arg| arg == "-d" || arg == dir),
                    "{dir} was folded into a command line: {:?}",
                    plan.args
                );
                assert!(!plan.program.contains(dir));
                // Which shell, per row: `cmd.exe` cannot hold a UNC working
                // directory, so the share gets PowerShell when Windows
                // Terminal is not there to take it.
                let want = if wt {
                    "wt.exe"
                } else if dir.starts_with(r"\\") {
                    "powershell.exe"
                } else {
                    "cmd.exe"
                };
                assert_eq!(plan.program, want, "{dir} was opened with the wrong shell");
            }
        }
    }

    #[test]
    fn a_share_gets_a_shell_that_can_stand_in_it() {
        let plan = terminal_launch_plan(r"\\server\share\f", false);
        assert_eq!(plan.program, "powershell.exe");
        assert!(plan.args.is_empty());
        assert_eq!(plan.cwd, r"\\server\share\f");
        // The extended-length form of a local path starts `\\` too, and `cmd`
        // is perfectly able to sit in one.
        assert_eq!(
            terminal_launch_plan(r"\\?\C:\dir", false).program,
            "cmd.exe"
        );
        // ...but the extended-length spelling of a share is still a share.
        assert_eq!(
            terminal_launch_plan(r"\\?\UNC\server\share\f", false).program,
            "powershell.exe"
        );
    }

    #[test]
    fn cmd_is_handed_no_arguments_at_all() {
        let plan = terminal_launch_plan(r"C:\dir&name", false);
        assert_eq!(plan.program, "cmd.exe");
        assert!(plan.args.is_empty());
    }

    #[test]
    fn windows_terminal_is_preferred_when_it_is_installed() {
        let plan = terminal_launch_plan(r"C:\Program Files\a b", true);
        assert_eq!(plan.program, "wt.exe");
        assert_eq!(
            plan.args,
            vec!["-d".to_string(), r"C:\Program Files\a b".to_string()]
        );
    }

    #[test]
    fn a_missing_folder_is_refused_before_anything_is_spawned() {
        assert!(terminal_dir(r"C:\flux-no-such-folder-9182").is_err());
        assert!(terminal_dir("  ").is_err());
        assert!(terminal_dir(&std::env::temp_dir().to_string_lossy()).is_ok());
    }

    #[test]
    fn the_shell_verbs_take_the_path_unquoted() {
        for shape in SHAPES {
            // The planning half refuses what is not on disk, so the shapes are
            // asserted through the one path that exists: what matters is that
            // nothing is added to the string.
            assert!(open_with_plan(shape).is_err(), "{shape} was accepted blind");
        }
        // A file, not the temp directory: "Open with…" is a verb on a file, and
        // a directory would pass this while proving nothing about the one shape
        // the verb is ever used on.
        let file = std::env::temp_dir().join(format!("flux-openas-{}.txt", std::process::id()));
        std::fs::write(&file, b"").unwrap();
        let plan = open_with_plan(&file.to_string_lossy()).unwrap();
        std::fs::remove_file(&file).unwrap();
        assert_eq!(plan.verb, "openas");
        assert_eq!(plan.file, file.to_string_lossy().trim());
        assert!(!plan.file.contains('"'));
    }

    #[test]
    fn wide_strings_are_null_terminated_and_lossless() {
        for shape in SHAPES {
            let encoded = wide(shape);
            assert_eq!(encoded.last(), Some(&0));
            assert_eq!(
                String::from_utf16_lossy(&encoded[..encoded.len() - 1]),
                shape
            );
        }
    }

    /// Only ever run by hand: each of these puts a window on the screen.
    ///
    /// The file the third verb opens has to **exist**. `open_with_owned`
    /// checks before it asks the shell, so pointing it at a path nothing had
    /// created failed with "is no longer there" every time, and the row was
    /// reporting its own missing fixture rather than anything about the verb
    /// (found 2026-09-05). It is created here and removed again afterwards.
    ///
    /// The terminal, the Explorer window and the "Open with" dialog are closed
    /// on the way out for the same reason: a row that leaves three windows on
    /// the desktop has changed the machine it ran on. They are up for a second
    /// first, which is long enough to watch them appear.
    #[test]
    #[ignore]
    fn live_verbs_open_something() {
        let before = crate::window_store::tests::live_windows::visible();
        let dir = std::env::temp_dir();
        open_terminal_at(dir.to_string_lossy().into_owned()).unwrap();
        reveal_in_explorer(dir.to_string_lossy().into_owned()).unwrap();

        let file = dir.join("flux-live.txt");
        std::fs::write(&file, "flux live verb test").expect("the temp file is writable");
        // No owner: a `WebviewWindow` is a running app, and this is not one.
        let opened = open_with_owned(None, file.to_string_lossy().into_owned());

        // The shell opens these asynchronously, so the sweep has to wait for
        // them before it can close them.
        std::thread::sleep(std::time::Duration::from_millis(1500));
        crate::window_store::tests::live_windows::close_new(&before);
        // Removed whichever way the verb went, so a failing run leaves no
        // fixture behind for the next one to find.
        let _ = std::fs::remove_file(&file);
        opened.unwrap();
    }
}
