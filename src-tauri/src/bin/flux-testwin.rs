//! `flux-testwin` — the synthetic window harness (WS-57).
//!
//! A test binary that creates real top-level windows to order, so the window
//! store (WS-21–WS-23), the focus chain (WS-4–WS-13) and WS-13's re-resolution
//! can be driven against real HWNDs rather than against a scripted `read`
//! closure. It is not shipped: it is a `[[bin]]` beside the crate, built by
//! `cargo build --bin flux-testwin` and started by the integration tests.
//!
//! # Protocol
//!
//! One window may be described on the command line, in the shape WS-57 names:
//!
//! ```text
//! flux-testwin --class <name> --title <text> --size WxH --at X,Y
//!              [--tool] [--owned-by <hwnd>] [--min-size WxH] [--hang-after <ms>]
//!              [--minimized] [--maximized] [--no-taskbar] [--elevated-fake]
//! ```
//!
//! Thereafter it reads **one command per line** from stdin and answers one line
//! on stdout. Titles are the handle a caller names a window by and are single
//! whitespace-free tokens for that reason; everything else is a flag.
//!
//! ```text
//! create <title> [the flags above]   -> hwnd <decimal isize>
//! close <title>                      -> closed <hwnd>
//! retitle <title> <new-title>        -> ok <hwnd>
//! move <title> X,Y [WxH]             -> ok <hwnd>
//! list                               -> hwnds <hwnd> <hwnd> ...
//! exit                               -> (process ends; so does EOF on stdin)
//! ```
//!
//! Anything that fails answers `error <what>`, and the caller is expected to
//! fail its test rather than continue against a desktop it does not know.
//!
//! `--elevated-fake` cannot make a window elevated: `restricted` comes from
//! `OpenProcess` being refused, and an unelevated harness cannot be refused by
//! itself. It marks the window (its title gains no suffix; a line is printed on
//! creation saying so) purely so a test can record the gap rather than pretend
//! to have covered it — the real case is WS-60's manual matrix.
//!
//! `println!` rather than `tracing` here, and PA-46's guard test excludes
//! `src/bin/` for it: stdout is this binary's protocol, not a diagnostic.

use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use windows::core::PCWSTR;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetWindowLongPtrW,
    PeekMessageW, RegisterClassW, SetWindowLongPtrW, SetWindowPos, SetWindowTextW,
    TranslateMessage, CW_USEDEFAULT, GWLP_USERDATA, HMENU, MINMAXINFO, MSG, PM_REMOVE,
    SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER, SW_SHOWMAXIMIZED, SW_SHOWMINIMIZED, SW_SHOWNORMAL,
    WM_GETMINMAXINFO, WNDCLASSW, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW, WS_OVERLAPPEDWINDOW,
};
use windows::Win32::UI::WindowsAndMessaging::{ShowWindow, SHOW_WINDOW_CMD, WINDOW_EX_STYLE};

/// How long the pump sleeps when it has nothing to do. Short enough that a
/// `create` answers inside a test's patience, long enough that the harness is
/// not a busy loop competing with the process under test for a core.
const IDLE_MS: u64 = 5;

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// The minimum size WS-58's "min-size window" row needs, packed into the
/// window's own user data so the procedure below needs no globals: width in the
/// low 32 bits, height in the high ones. Zero means "no minimum".
fn pack_min(w: i32, h: i32) -> isize {
    ((h as isize) << 32) | (w as isize & 0xffff_ffff)
}

unsafe extern "system" fn wndproc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if msg == WM_GETMINMAXINFO {
        // SAFETY: for WM_GETMINMAXINFO, lparam is a MINMAXINFO the caller owns
        // for the duration of the message, which is the only time this reads it.
        let packed = unsafe { GetWindowLongPtrW(hwnd, GWLP_USERDATA) };
        if packed != 0 {
            let info = lparam.0 as *mut MINMAXINFO;
            if !info.is_null() {
                unsafe {
                    (*info).ptMinTrackSize.x = (packed & 0xffff_ffff) as i32;
                    (*info).ptMinTrackSize.y = (packed >> 32) as i32;
                }
            }
        }
        return LRESULT(0);
    }
    // SAFETY: the default handler, with the arguments it was given.
    unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
}

/// One window's description, as parsed from a command line or a `create` line.
struct Spec {
    title: String,
    class_name: String,
    size: (i32, i32),
    at: Option<(i32, i32)>,
    tool: bool,
    no_taskbar: bool,
    owned_by: Option<isize>,
    min_size: Option<(i32, i32)>,
    hang_after: Option<u64>,
    minimized: bool,
    maximized: bool,
    elevated_fake: bool,
}

impl Spec {
    fn new(title: String) -> Self {
        Self {
            title,
            class_name: "FluxTestWin".into(),
            size: (640, 480),
            at: None,
            tool: false,
            no_taskbar: false,
            owned_by: None,
            min_size: None,
            hang_after: None,
            minimized: false,
            maximized: false,
            elevated_fake: false,
        }
    }
}

fn pair(text: &str, sep: char) -> Option<(i32, i32)> {
    let (a, b) = text.split_once(sep)?;
    Some((a.trim().parse().ok()?, b.trim().parse().ok()?))
}

/// Parses the flags WS-57 lists. Returns the spec, or the flag that was wrong —
/// a harness that silently ignores a typo'd flag makes a test pass for the
/// wrong reason.
fn parse(args: &[String]) -> Result<Option<Spec>, String> {
    let mut title = None;
    let mut rest: Vec<(&str, Option<&String>)> = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let arg = args[i].as_str();
        let takes_value = matches!(
            arg,
            "--class"
                | "--title"
                | "--size"
                | "--at"
                | "--owned-by"
                | "--min-size"
                | "--hang-after"
        );
        let value = if takes_value {
            i += 1;
            Some(args.get(i).ok_or_else(|| format!("{arg} wants a value"))?)
        } else {
            None
        };
        if arg == "--title" {
            title = value.cloned();
        } else {
            rest.push((arg, value));
        }
        i += 1;
    }
    let Some(title) = title else {
        if rest.is_empty() {
            return Ok(None);
        }
        return Err("a window needs --title".into());
    };
    let mut built = Spec::new(title);
    for (flag, value) in rest {
        let bad = |what: &str| format!("{flag} wants {what}");
        match flag {
            "--class" => built.class_name = value.expect("parsed with a value").clone(),
            "--size" => {
                built.size = pair(value.expect("parsed with a value"), 'x').ok_or(bad("WxH"))?
            }
            "--at" => {
                built.at = Some(pair(value.expect("parsed with a value"), ',').ok_or(bad("X,Y"))?)
            }
            "--min-size" => {
                built.min_size =
                    Some(pair(value.expect("parsed with a value"), 'x').ok_or(bad("WxH"))?)
            }
            "--owned-by" => {
                built.owned_by = Some(
                    value
                        .expect("parsed with a value")
                        .parse()
                        .map_err(|_| bad("an hwnd"))?,
                )
            }
            "--hang-after" => {
                built.hang_after = Some(
                    value
                        .expect("parsed with a value")
                        .parse()
                        .map_err(|_| bad("milliseconds"))?,
                )
            }
            "--tool" => built.tool = true,
            "--no-taskbar" => built.no_taskbar = true,
            "--minimized" => built.minimized = true,
            "--maximized" => built.maximized = true,
            "--elevated-fake" => built.elevated_fake = true,
            other => return Err(format!("unknown flag {other}")),
        }
    }
    Ok(Some(built))
}

/// Registers the class if it is new. `RegisterClassW` fails on a duplicate,
/// which is the ordinary case here — several windows share one class name on
/// purpose, because WS-13's re-resolution matches on it.
fn ensure_class(registered: &mut Vec<String>, class_name: &str) {
    if registered.iter().any(|c| c == class_name) {
        return;
    }
    let name = wide(class_name);
    // SAFETY: the module handle of this process, which always exists.
    let instance = unsafe { GetModuleHandleW(None) }.expect("a module handle");
    let class = WNDCLASSW {
        lpfnWndProc: Some(wndproc),
        hInstance: instance.into(),
        lpszClassName: PCWSTR(name.as_ptr()),
        ..Default::default()
    };
    // SAFETY: `class` and the string it points at outlive the call, which is
    // all `RegisterClassW` requires. A zero return is a duplicate name, which
    // the check above already makes unlikely and which is not fatal either way.
    unsafe { RegisterClassW(&class) };
    registered.push(class_name.to_string());
}

fn create(spec: &Spec, registered: &mut Vec<String>) -> Result<isize, String> {
    ensure_class(registered, &spec.class_name);
    let class = wide(&spec.class_name);
    let title = wide(&spec.title);
    let mut ex = WINDOW_EX_STYLE(0);
    if spec.tool || spec.no_taskbar {
        ex |= WS_EX_TOOLWINDOW;
    } else if spec.owned_by.is_some() {
        // WS-14: an owned window is dropped unless it asked for Alt-Tab, and a
        // test that wants the kept half of that rule needs to be able to ask.
        ex |= WS_EX_APPWINDOW;
    }
    let (x, y) = spec.at.unwrap_or((CW_USEDEFAULT, CW_USEDEFAULT));
    let owner = spec.owned_by.map(|h| HWND(h as *mut std::ffi::c_void));
    // SAFETY: a registered class, a NUL-terminated title, and an owner that is
    // either `None` or a handle the caller printed from a previous `create`.
    let hwnd = unsafe {
        CreateWindowExW(
            ex,
            PCWSTR(class.as_ptr()),
            PCWSTR(title.as_ptr()),
            WS_OVERLAPPEDWINDOW,
            x,
            y,
            spec.size.0,
            spec.size.1,
            owner,
            None::<HMENU>,
            None,
            None,
        )
    }
    .map_err(|e| format!("CreateWindowExW: {e}"))?;
    if let Some((w, h)) = spec.min_size {
        // SAFETY: a window this thread owns; the value is read back only by the
        // procedure above.
        unsafe { SetWindowLongPtrW(hwnd, GWLP_USERDATA, pack_min(w, h)) };
    }
    let how: SHOW_WINDOW_CMD = if spec.minimized {
        SW_SHOWMINIMIZED
    } else if spec.maximized {
        SW_SHOWMAXIMIZED
    } else {
        SW_SHOWNORMAL
    };
    // SAFETY: a live window this thread created.
    let _ = unsafe { ShowWindow(hwnd, how) };
    if spec.elevated_fake {
        println!(
            "note --elevated-fake cannot make a window elevated; \
             WS-60's manual matrix owns that case"
        );
    }
    Ok(hwnd.0 as isize)
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut registered: Vec<String> = Vec::new();
    let mut windows: HashMap<String, isize> = HashMap::new();
    let mut hang_at: Option<Instant> = None;

    match parse(&args) {
        Err(e) => {
            println!("error {e}");
            std::process::exit(2);
        }
        Ok(Some(spec)) => match create(&spec, &mut registered) {
            Ok(hwnd) => {
                windows.insert(spec.title.clone(), hwnd);
                if let Some(ms) = spec.hang_after {
                    hang_at = Some(Instant::now() + Duration::from_millis(ms));
                }
                println!("hwnd {hwnd}");
            }
            Err(e) => {
                println!("error {e}");
                std::process::exit(2);
            }
        },
        Ok(None) => {}
    }
    let _ = std::io::stdout().flush();

    // stdin is read on its own thread because the windows above must be pumped
    // by the thread that created them: a blocking `read_line` on this thread
    // would be a window that stops responding for as long as the test is
    // thinking, which is exactly the state `--hang-after` exists to produce
    // deliberately.
    let (tx, rx) = mpsc::channel::<String>();
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            if tx.send(line).is_err() {
                break;
            }
        }
        // EOF on stdin ends the harness, which is WS-57's teardown: a test that
        // drops the child's stdin gets its windows destroyed with the process.
        let _ = tx.send("exit".into());
    });

    let mut msg = MSG::default();
    loop {
        let hung = hang_at.is_some_and(|at| Instant::now() >= at);
        if !hung {
            // SAFETY: a `MSG` this thread owns; `PM_REMOVE` takes what is
            // waiting and returns false when nothing is.
            while unsafe { PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE) }.as_bool() {
                unsafe {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            }
        }
        match rx.recv_timeout(Duration::from_millis(IDLE_MS)) {
            Ok(line) => {
                if !handle(&line, &mut registered, &mut windows, &mut hang_at) {
                    return;
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
        }
    }
}

/// One command. Returns whether the harness should keep running.
fn handle(
    line: &str,
    registered: &mut Vec<String>,
    windows: &mut HashMap<String, isize>,
    hang_at: &mut Option<Instant>,
) -> bool {
    let mut parts = line.split_whitespace();
    let answer = match parts.next() {
        None => return true,
        Some("exit") => return false,
        Some("list") => {
            let mut line = String::from("hwnds");
            for hwnd in windows.values() {
                line.push_str(&format!(" {hwnd}"));
            }
            line
        }
        Some("create") => {
            let rest: Vec<String> = parts.map(str::to_string).collect();
            let Some(title) = rest.first().cloned() else {
                return say("error create wants a title");
            };
            let mut argv = vec!["--title".to_string(), title.clone()];
            argv.extend(rest.into_iter().skip(1));
            match parse(&argv) {
                Err(e) => format!("error {e}"),
                Ok(None) => "error create wants a title".into(),
                Ok(Some(spec)) => match create(&spec, registered) {
                    Err(e) => format!("error {e}"),
                    Ok(hwnd) => {
                        windows.insert(title, hwnd);
                        if let Some(ms) = spec.hang_after {
                            *hang_at = Some(Instant::now() + Duration::from_millis(ms));
                        }
                        format!("hwnd {hwnd}")
                    }
                },
            }
        }
        Some("close") => match parts.next().and_then(|t| windows.remove(t)) {
            None => "error no such window".into(),
            Some(hwnd) => {
                // SAFETY: a window this thread created and has not yet
                // destroyed — `remove` above is what makes that "not yet".
                let ok = unsafe { DestroyWindow(HWND(hwnd as *mut std::ffi::c_void)) };
                match ok {
                    Ok(()) => format!("closed {hwnd}"),
                    Err(e) => format!("error DestroyWindow: {e}"),
                }
            }
        },
        Some("retitle") => {
            let (Some(old), Some(new)) = (parts.next(), parts.next()) else {
                return say("error retitle wants <title> <new-title>");
            };
            match windows.remove(old) {
                None => "error no such window".into(),
                Some(hwnd) => {
                    let text = wide(new);
                    // SAFETY: a live window and a NUL-terminated string.
                    let ok = unsafe {
                        SetWindowTextW(HWND(hwnd as *mut std::ffi::c_void), PCWSTR(text.as_ptr()))
                    };
                    windows.insert(new.to_string(), hwnd);
                    match ok {
                        Ok(()) => format!("ok {hwnd}"),
                        Err(e) => format!("error SetWindowTextW: {e}"),
                    }
                }
            }
        }
        Some("move") => {
            let Some(hwnd) = parts.next().and_then(|t| windows.get(t).copied()) else {
                return say("error no such window");
            };
            let Some(at) = parts.next().and_then(|t| pair(t, ',')) else {
                return say("error move wants X,Y");
            };
            let size = parts.next().and_then(|t| pair(t, 'x'));
            let (w, h) = size.unwrap_or((0, 0));
            let mut flags = SWP_NOZORDER | SWP_NOACTIVATE;
            if size.is_none() {
                flags |= SWP_NOSIZE;
            }
            // SAFETY: a live window this thread created.
            let ok = unsafe {
                SetWindowPos(
                    HWND(hwnd as *mut std::ffi::c_void),
                    None,
                    at.0,
                    at.1,
                    w,
                    h,
                    flags,
                )
            };
            match ok {
                Ok(()) => format!("ok {hwnd}"),
                Err(e) => format!("error SetWindowPos: {e}"),
            }
        }
        Some(other) => format!("error unknown command {other}"),
    };
    say(&answer)
}

fn say(line: &str) -> bool {
    println!("{line}");
    let _ = std::io::stdout().flush();
    true
}
