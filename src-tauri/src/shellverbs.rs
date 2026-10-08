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

use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Foundation::{ERROR_CANCELLED, ERROR_SUCCESS, HWND};
use windows::Win32::System::Registry::{
    RegGetValueW, HKEY_CLASSES_ROOT, HKEY_CURRENT_USER, RRF_RT_REG_SZ,
};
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
            // `.` rather than the path: wt splits its own argv on `;`, even
            // inside one quoted argument, so a folder named `a; nt calc` would
            // start a second command. The working directory is already `dir`.
            vec!["-d".into(), ".".into()]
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

// -- KB-8: an app row that is not running, run as administrator ------------

/// What `ShellExecuteEx` is asked for when the verb is `runas`.
///
/// `params` is the one string on this struct that Windows re-parses: the shell
/// hands `lpParameters` to the child, and `CommandLineToArgvW` splits it again
/// at the other end. So it is built by `quote_arg` rather than by `join(" ")`,
/// and `file` is still the untouched path — the same rule `VerbPlan` follows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ElevatedPlan {
    pub verb: &'static str,
    pub file: String,
    pub params: Option<String>,
}

/// One argument, quoted the way `CommandLineToArgvW` un-quotes it.
///
/// The rule is not "wrap it in quotes": a backslash run *before* a quote is
/// itself escaped, so a path ending in a separator, naively quoted, ends with a
/// backslash that escapes the closing quote and swallows the next argument.
/// Doubling the run that touches a quote is the documented fix.
pub fn quote_arg(arg: &str) -> String {
    if !arg.is_empty() && !arg.contains([' ', '\t', '"']) {
        return arg.to_string();
    }
    let mut out = String::with_capacity(arg.len() + 2);
    out.push('"');
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        match ch {
            '\\' => {
                backslashes += 1;
                out.push('\\');
            }
            '"' => {
                // The run before a literal quote is escaped, then the quote is.
                out.push_str(&"\\".repeat(backslashes));
                backslashes = 0;
                out.push_str("\\\"");
            }
            _ => {
                backslashes = 0;
                out.push(ch);
            }
        }
    }
    // The run that touches the closing quote is escaped too.
    out.push_str(&"\\".repeat(backslashes));
    out.push('"');
    out
}

/// KB-8's `app`, not running, `Shift+Enter`: the same program, with the shell's
/// `runas` verb, which is what raises the UAC prompt.
///
/// Elevation is asked for on the *target*, never on the `.lnk` that points at
/// it: `runas` on a shortcut is resolved by the shell into an ordinary launch
/// often enough that the user would press the key and get a plain window, and a
/// security verb that quietly does the unprivileged thing is worse than one
/// that refuses.
pub fn elevated_plan(path: &str, args: &[String]) -> Result<ElevatedPlan, String> {
    let file = existing(path)?.to_string();
    let params = if args.is_empty() {
        None
    } else {
        Some(
            args.iter()
                .map(|arg| quote_arg(arg))
                .collect::<Vec<_>>()
                .join(" "),
        )
    };
    Ok(ElevatedPlan {
        verb: "runas",
        file,
        params,
    })
}

/// `ERROR_CANCELLED`, as the shell reports it: the user read the UAC prompt and
/// said no.
///
/// That is an answer, not a failure. It comes back here as a plain `Ok`, so the
/// overlay shows no error strip for a decision the user made on purpose — which
/// is the whole of "announce nothing on cancel".
fn is_cancelled(code: windows::core::HRESULT) -> bool {
    code == windows::core::HRESULT::from_win32(ERROR_CANCELLED.0)
}

#[tauri::command(async)]
pub fn launch_elevated(path: String, args: Vec<String>) -> Result<(), String> {
    let plan = elevated_plan(&path, &args)?;
    launch_elevated_plan(&plan)
}

/// The live half, split off so `launch_elevated`'s planning has a test that
/// puts no consent prompt on the screen.
fn launch_elevated_plan(plan: &ElevatedPlan) -> Result<(), String> {
    let _com = ComGuard::new();
    let verb = wide(plan.verb);
    let file = wide(&plan.file);
    let params = plan.params.as_deref().map(wide);
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        // No `SEE_MASK_NOCLOSEPROCESS`: nothing here waits on the child. The
        // call returns as soon as the shell has taken the request, and the
        // consent prompt is the user's business from then on.
        fMask: SEE_MASK_NOASYNC,
        hwnd: HWND(std::ptr::null_mut()),
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(file.as_ptr()),
        lpParameters: params
            .as_ref()
            .map(|p| PCWSTR(p.as_ptr()))
            .unwrap_or_else(PCWSTR::null),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    match unsafe { ShellExecuteExW(&mut info) } {
        Ok(()) => Ok(()),
        Err(e) if is_cancelled(e.code()) => {
            tracing::debug!(file = %plan.file, "the elevation prompt was declined");
            Ok(())
        }
        Err(e) => Err(format!("could not run {} as administrator: {e}", plan.file)),
    }
}

// -- KB-8: the web row, searched in a private window -----------------------

/// The default browser for `https`, and the switch that opens it private.
///
/// `flag` is `None` for a browser this build does not know, and that is a
/// reported answer rather than an error: the caller opens an ordinary window
/// and says which it got, which is honest where a guessed switch would either
/// be ignored or be read as a file name.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct BrowserChoice {
    /// The `UserChoice` ProgId, e.g. `ChromeHTML`. Reported so a browser this
    /// map does not know can be named rather than guessed at.
    pub progid: String,
    /// The executable, taken out of the registered open command.
    pub program: String,
    pub flag: Option<String>,
}

/// The private-window switch per browser family.
///
/// Matched on the ProgId's prefix rather than on the whole string, because
/// several of these carry a per-install suffix: Firefox registers
/// `FirefoxURL-308046B0AF4A39CB`, Brave `BraveHTML` and `BraveSSHTM`. The
/// prefix is the family and the suffix is the installation, and it is the
/// family that decides the switch.
pub fn private_flag(progid: &str) -> Option<&'static str> {
    let id = progid.trim().to_ascii_lowercase();
    // Edge first: its ProgId does not begin with "chrome" but it is Chromium,
    // and it is the one Chromium browser whose switch is `--inprivate`.
    if id.starts_with("msedge") {
        Some("--inprivate")
    } else if id.starts_with("chrome")
        || id.starts_with("chromium")
        || id.starts_with("brave")
        || id.starts_with("vivaldi")
    {
        Some("--incognito")
    } else if id.starts_with("firefox") {
        Some("-private-window")
    } else if id.starts_with("opera") {
        Some("--private")
    } else {
        None
    }
}

/// The executable out of a registered `shell\open\command`.
///
/// The value is a command line — a quoted program, then switches, then `"%1"` —
/// so the program is either the first quoted run or everything up to the first
/// space. It is pulled out rather than run as-is because the private switch has
/// to go in as argv, and a command line with `%1` in it cannot take one.
pub fn exe_from_command(command: &str) -> Option<String> {
    let command = command.trim();
    let exe = if let Some(rest) = command.strip_prefix('"') {
        rest.split('"').next()?
    } else {
        command.split(' ').next()?
    };
    let exe = exe.trim();
    (!exe.is_empty()).then(|| exe.to_string())
}

/// `HKCU\...\UrlAssociations\https\UserChoice` — the ProgId Windows actually
/// honours, which is not the same thing as `HKCR\https\shell\open\command`.
const HTTPS_USER_CHOICE: &str =
    r"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice";

/// A `REG_SZ` value, or `None` when it is not there.
fn reg_string(
    root: windows::Win32::System::Registry::HKEY,
    key: &str,
    value: &str,
) -> Option<String> {
    // SAFETY: the documented size-then-fill pattern. The first call learns the
    // byte length with a null buffer; the second is given a buffer of exactly
    // that many bytes with `size` still saying so, so it cannot overrun.
    unsafe {
        let key = HSTRING::from(key);
        let value = HSTRING::from(value);
        let mut size = 0u32;
        if RegGetValueW(
            root,
            &key,
            &value,
            RRF_RT_REG_SZ,
            None,
            None,
            Some(&mut size),
        ) != ERROR_SUCCESS
        {
            return None;
        }
        let mut buffer = vec![0u16; (size as usize).div_ceil(2)];
        if RegGetValueW(
            root,
            &key,
            &value,
            RRF_RT_REG_SZ,
            None,
            Some(buffer.as_mut_ptr() as *mut _),
            Some(&mut size),
        ) != ERROR_SUCCESS
        {
            return None;
        }
        let text = String::from_utf16_lossy(&buffer);
        Some(text.trim_end_matches('\0').to_string())
    }
}

#[tauri::command(async)]
pub fn default_browser() -> Result<BrowserChoice, String> {
    let progid = reg_string(HKEY_CURRENT_USER, HTTPS_USER_CHOICE, "ProgId")
        .ok_or_else(|| "Windows has no default browser recorded for https".to_string())?;
    let command = reg_string(
        HKEY_CLASSES_ROOT,
        &format!(r"{progid}\shell\open\command"),
        "",
    )
    .ok_or_else(|| format!("{progid} registers no open command"))?;
    let program =
        exe_from_command(&command).ok_or_else(|| format!("{progid}'s open command is empty"))?;
    let flag = private_flag(&progid).map(str::to_string);
    Ok(BrowserChoice {
        progid,
        program,
        flag,
    })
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
                    plan.args.iter().all(|arg| arg == "-d" || arg == "."),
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
        assert_eq!(plan.args, vec!["-d".to_string(), ".".to_string()]);
        assert_eq!(plan.cwd, r"C:\Program Files\a b");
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

    // -- KB-8: "run as administrator" ------------------------------------

    #[test]
    fn an_elevated_launch_asks_for_the_runas_verb() {
        let exe = std::env::temp_dir().join(format!("flux-runas-{}.exe", std::process::id()));
        std::fs::write(&exe, b"").unwrap();
        let plan = elevated_plan(&exe.to_string_lossy(), &[]).unwrap();
        std::fs::remove_file(&exe).unwrap();
        assert_eq!(plan.verb, "runas");
        assert_eq!(plan.file, exe.to_string_lossy().trim());
        // No arguments means no parameter string at all, rather than an empty
        // one — an empty `lpParameters` is still a command line the child has
        // to parse.
        assert_eq!(plan.params, None);
        assert!(!plan.file.contains('"'));
    }

    #[test]
    fn a_missing_program_is_refused_before_any_consent_prompt() {
        assert!(elevated_plan(r"C:\flux-no-such-program-9182.exe", &[]).is_err());
        assert!(elevated_plan("   ", &[]).is_err());
    }

    #[test]
    fn arguments_survive_the_command_line_the_child_re_parses() {
        // Plain words are passed as they are; anything the splitter would break
        // on is quoted, and a backslash run touching a quote is doubled so the
        // quote is not escaped away.
        assert_eq!(quote_arg("--flag"), "--flag");
        assert_eq!(quote_arg(r"C:\dir\file"), r"C:\dir\file");
        assert_eq!(
            quote_arg(r"C:\Program Files\a b"),
            "\"C:\\Program Files\\a b\""
        );
        // A trailing separator inside quotes is the case naive quoting gets
        // wrong: `"C:\dir\"` would escape its own closing quote and swallow
        // whatever came next, so the run is doubled.
        assert_eq!(
            quote_arg(r"C:\Program Files\dir\"),
            "\"C:\\Program Files\\dir\\\\\""
        );
        // Nothing the splitter breaks on, so nothing is added — a trailing
        // separator is only dangerous next to a quote.
        assert_eq!(quote_arg(r"C:\dir\"), r"C:\dir\");
        assert_eq!(quote_arg(r#"say "hi""#), "\"say \\\"hi\\\"\"");
        // An empty argument still has to reach the child as one argument.
        assert_eq!(quote_arg(""), "\"\"");
    }

    #[test]
    fn several_arguments_become_one_space_separated_command_line() {
        let exe = std::env::temp_dir().join(format!("flux-runas-args-{}.exe", std::process::id()));
        std::fs::write(&exe, b"").unwrap();
        let plan = elevated_plan(
            &exe.to_string_lossy(),
            &["/quiet".to_string(), r"C:\Program Files\a b".to_string()],
        )
        .unwrap();
        std::fs::remove_file(&exe).unwrap();
        assert_eq!(
            plan.params.as_deref(),
            Some("/quiet \"C:\\Program Files\\a b\"")
        );
    }

    #[test]
    fn a_declined_consent_prompt_is_not_an_error() {
        use windows::core::HRESULT;
        use windows::Win32::Foundation::{
            ERROR_ACCESS_DENIED, ERROR_CANCELLED, ERROR_FILE_NOT_FOUND,
        };
        assert!(is_cancelled(HRESULT::from_win32(ERROR_CANCELLED.0)));
        // Everything else is still a failure worth a strip.
        assert!(!is_cancelled(HRESULT::from_win32(ERROR_FILE_NOT_FOUND.0)));
        assert!(!is_cancelled(HRESULT::from_win32(ERROR_ACCESS_DENIED.0)));
    }

    // -- KB-8: the web row's private window ------------------------------

    #[test]
    fn each_browser_family_gets_its_own_private_switch() {
        for (progid, want) in [
            ("ChromeHTML", Some("--incognito")),
            ("ChromiumHTM", Some("--incognito")),
            ("BraveHTML", Some("--incognito")),
            ("BraveSSHTM", Some("--incognito")),
            ("VivaldiHTM", Some("--incognito")),
            ("MSEdgeHTM", Some("--inprivate")),
            ("FirefoxURL-308046B0AF4A39CB", Some("-private-window")),
            ("OperaStable", Some("--private")),
            // A browser this build has never heard of. `None` is the answer,
            // and the caller opens an ordinary window and says so — a guessed
            // switch would either be ignored or be taken as a file name.
            ("SeaMonkeyURL", None),
            ("", None),
        ] {
            assert_eq!(private_flag(progid), want, "{progid} got the wrong switch");
        }
    }

    #[test]
    fn the_progid_is_matched_whatever_case_windows_wrote_it_in() {
        assert_eq!(private_flag("chromehtml"), Some("--incognito"));
        assert_eq!(private_flag("  MSEdgeHTM  "), Some("--inprivate"));
    }

    #[test]
    fn the_program_comes_out_of_the_registered_command_line() {
        assert_eq!(
            exe_from_command(
                "\"C:\\Program Files\\Mozilla Firefox\\firefox.exe\" -osint -url \"%1\""
            ),
            Some(r"C:\Program Files\Mozilla Firefox\firefox.exe".to_string())
        );
        // Unquoted commands exist in the wild too.
        assert_eq!(
            exe_from_command(r"C:\Windows\iexplore.exe %1"),
            Some(r"C:\Windows\iexplore.exe".to_string())
        );
        assert_eq!(exe_from_command("   "), None);
        assert_eq!(exe_from_command("\"\" %1"), None);
    }

    /// Only ever run by hand: this one raises a consent prompt.
    #[test]
    #[ignore]
    fn live_elevation_and_browser_lookup() {
        // A program every Windows install has, elevated. Cancelling the prompt
        // must still come back `Ok`.
        launch_elevated(
            r"C:\Windows\System32\cmd.exe".into(),
            vec!["/c".into(), "exit".into()],
        )
        .unwrap();
        let browser = default_browser().unwrap();
        assert!(!browser.program.is_empty());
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
