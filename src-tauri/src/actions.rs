use serde::Serialize;
use std::os::windows::process::CommandExt;
use std::process::Command;
use windows::core::Result as WinResult;
use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
use windows::Win32::Media::Audio::{
    eCapture, eConsole, eRender, EDataFlow, IMMDeviceEnumerator, MMDeviceEnumerator,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED,
};
use windows::Win32::System::Shutdown::LockWorkStation;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_D,
    VK_LWIN, VK_OEM_PERIOD, VK_P, VK_TAB, VK_V,
};

/// Without this the `cmd`/`rundll32` host flashes a console window over the
/// overlay for the fraction of a second it lives.
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// What a quick-action id actually does. Resolving an id to one of these is
/// pure, so the whole dispatch table is testable without running anything.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Action {
    Lock,
    Sleep,
    /// `shutdown.exe` with the given switch — `/s` to power off, `/r` to reboot.
    Shutdown(&'static str),
    /// Handed to `apps::start`, which opens it the way Explorer would.
    Uri(&'static str),
    /// Windows plus one key, held and released in order.
    ///
    /// This started as a single `ClipboardHistory` variant for Win+V. It is
    /// general now because the rest of the family — the emoji panel, task view,
    /// show desktop, the projection flyout — is exactly the same gesture with a
    /// different second key, and they are the best entries this card has: a
    /// shortcut nobody remembers is precisely what a button is for.
    WinChord(VIRTUAL_KEY),
    /// Spawned by name, for the handful that are plain executables on PATH.
    Run(&'static str),
    Terminal,
}

/// The id → behaviour table. Kept apart from `execute` so a test can assert the
/// mapping (and the unknown-id error) without locking the workstation.
pub fn resolve(id: &str) -> Result<Action, String> {
    Ok(match id {
        "lock" => Action::Lock,
        "sleep" => Action::Sleep,
        "shutdown" => Action::Shutdown("/s"),
        "restart" => Action::Shutdown("/r"),
        // ponytail: screenshot, screen_record and snipping are the same URI —
        // the Snipping Tool hosts recording too, so it opens on its last mode
        // rather than jumping straight to video. Ceiling: no way to force the
        // record tab. Upgrade path: none public; would need UI automation.
        "screenshot" | "screen_record" | "snipping" => Action::Uri("ms-screenclip:"),
        // CL-21: the id is `windows_clipboard`, because Flux's own clipboard
        // view is what "clipboard" now means everywhere else in the product.
        // The old id stays as an alias so existing configs and `widget_tools`
        // entries keep working.
        "windows_clipboard" | "clipboard" => Action::WinChord(VK_V),
        // The four the card exists for: every one of these is a keystroke a
        // person knows exists and cannot recall.
        "emoji" => Action::WinChord(VK_OEM_PERIOD),
        "task_view" => Action::WinChord(VK_TAB),
        "show_desktop" => Action::WinChord(VK_D),
        "project" => Action::WinChord(VK_P),
        "terminal" => Action::Terminal,
        // Shell folders, which are three clicks away otherwise.
        "explorer" => Action::Uri("shell:MyComputerFolder"),
        "downloads" => Action::Uri("shell:Downloads"),
        "recycle_bin" => Action::Uri("shell:RecycleBinFolder"),
        // Settings pages people go looking for by name.
        "sound_settings" => Action::Uri("ms-settings:sound"),
        "bluetooth" => Action::Uri("ms-settings:bluetooth"),
        "task_manager" => Action::Run("taskmgr"),
        // `calc:` is not a registered scheme on Windows 11 — `cmd /C start`
        // fails silently in a process we no longer watch, so nothing opens and
        // nothing reports it. The Calculator app registers `calculator:`.
        "calculator" => Action::Uri("calculator:"),
        "settings_app" => Action::Uri("ms-settings:"),
        other => return Err(format!("unknown action: {other}")),
    })
}

fn spawn(program: &str, args: &[&str]) -> Result<(), String> {
    Command::new(program)
        .args(args)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("failed to run {program}: {e}"))
}

/// True when `program` is on PATH. Used to prefer Windows Terminal without
/// blindly launching a name that may not resolve — `cmd /C start` would fail
/// silently in a process we no longer watch.
fn on_path(program: &str) -> bool {
    Command::new("where")
        .arg(program)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map(|out| out.status.success())
        .unwrap_or(false)
}

fn execute(action: Action) -> Result<(), String> {
    match action {
        Action::Lock => unsafe { LockWorkStation() }.map_err(|e| format!("lock failed: {e}")),
        // ponytail: rundll32 is the lazy route and it hibernates instead of
        // sleeping when hibernation is enabled (the documented quirk of this
        // entry point). Upgrade path: link powrprof's SetSuspendState directly
        // if that bites.
        Action::Sleep => spawn("rundll32", &["powrprof.dll,SetSuspendState", "0,1,0"]),
        // The frontend confirms before invoking; the backend just does it.
        Action::Shutdown(flag) => spawn("shutdown", &[flag, "/t", "0"]),
        Action::Uri(uri) => crate::apps::start(uri),
        Action::WinChord(key) => win_chord(key),
        Action::Run(program) => spawn(program, &[]),
        Action::Terminal => {
            if on_path("wt.exe") {
                crate::apps::start("wt.exe")
            } else {
                crate::apps::start("cmd.exe")
            }
        }
    }
}

/// Sends Windows plus one key.
///
/// Every flyout this raises attaches to whatever window has focus, so a caller
/// that is itself focused must stand aside *first* — the overlay hides before
/// invoking these. The desktop widgets never take focus, so a press there needs
/// no such dance.
fn win_chord(vk: VIRTUAL_KEY) -> Result<(), String> {
    fn key(vk: VIRTUAL_KEY, up: bool) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: vk,
                    dwFlags: if up {
                        KEYEVENTF_KEYUP
                    } else {
                        Default::default()
                    },
                    ..Default::default()
                },
            },
        }
    }

    let inputs = [
        key(VK_LWIN, false),
        key(vk, false),
        key(vk, true),
        key(VK_LWIN, true),
    ];
    let size = std::mem::size_of::<INPUT>() as i32;
    let sent = unsafe { SendInput(&inputs, size) };
    if sent as usize == inputs.len() {
        return Ok(());
    }

    // A partial send is the dangerous case: the down events landed but the ups
    // did not, so Windows thinks the user is still holding Win — every
    // subsequent keystroke becomes a shortcut. Best-effort release both keys.
    // Nothing useful is left to do if this send is blocked too.
    if sent > 0 {
        let release = [key(vk, true), key(VK_LWIN, true)];
        unsafe { SendInput(&release, size) };
    }

    Err("SendInput was blocked (UIPI or another app is holding input)".into())
}

#[tauri::command(async)]
pub fn run_action(id: String) -> Result<(), String> {
    execute(resolve(&id)?)
}

// ---------------------------------------------------------------------------
// Audio
// ---------------------------------------------------------------------------

#[derive(Serialize, Debug, Clone)]
pub struct AudioState {
    /// Master render volume, 0.0..=1.0 (the scalar the volume slider shows).
    pub volume: f32,
    pub muted: bool,
    pub mic_muted: bool,
}

/// Initialises COM for the duration of one command. Tauri's async commands run
/// on pool threads that may never have been initialised, and the pool may hand
/// the same thread to code with different expectations, so each call sets up and
/// tears down its own apartment.
pub(crate) struct ComGuard(bool);

impl ComGuard {
    pub(crate) fn new() -> Self {
        // S_FALSE means this thread was already initialised the same way — still
        // a successful init that we must balance. RPC_E_CHANGED_MODE means some
        // other apartment already owns the thread; the calls below still work,
        // but the uninit is not ours to make.
        let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        ComGuard(hr.is_ok())
    }

    /// Whether this thread ended up in the multithreaded apartment.
    ///
    /// The same bit as the one above, because the two questions have the same
    /// answer: every outcome that leaves the thread in the MTA — `S_OK` for a
    /// fresh init, `S_FALSE` for a nested one — is also an outcome we have to
    /// balance, and the one that does not, `RPC_E_CHANGED_MODE`, means the
    /// thread was already an STA and stays one.
    ///
    /// Named separately because the callers want different things from it. The
    /// synchronous COM below is happy either way and only asks so it knows
    /// whether to uninitialise. `media.rs` is not: it drives WinRT operations
    /// to completion by parking the thread, and an STA delivers its completions
    /// through a message pump that a parked thread is not running — so it would
    /// wait for a wake that never comes, with no timeout, on a pooled thread it
    /// would never give back. It asks so it can refuse.
    pub(crate) fn multithreaded(&self) -> bool {
        self.0
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.0 {
            unsafe { CoUninitialize() };
        }
    }
}

fn endpoint_volume(dataflow: EDataFlow) -> WinResult<IAudioEndpointVolume> {
    unsafe {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let device = enumerator.GetDefaultAudioEndpoint(dataflow, eConsole)?;
        device.Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None)
    }
}

#[tauri::command(async)]
pub fn get_audio_state() -> Result<AudioState, String> {
    let _com = ComGuard::new();
    unsafe {
        let render = endpoint_volume(eRender).map_err(|e| format!("no output device: {e}"))?;
        let volume = render
            .GetMasterVolumeLevelScalar()
            .map_err(|e| format!("read volume: {e}"))?;
        let muted = render
            .GetMute()
            .map_err(|e| format!("read mute: {e}"))?
            .as_bool();

        // A machine with no microphone is normal and must not fail the whole
        // read; the mic control simply reports unmuted.
        let mic_muted = endpoint_volume(eCapture)
            .and_then(|c| c.GetMute())
            .map(|m| m.as_bool())
            .unwrap_or(false);

        Ok(AudioState {
            volume,
            muted,
            mic_muted,
        })
    }
}

/// The API rejects anything outside 0..=1 with a bare E_INVALIDARG, so a slider
/// that overshoots by a rounding error is clamped rather than refused. NaN is a
/// different animal: `clamp` passes it straight through (it panics on a NaN
/// bound but not a NaN input), and the endpoint would then accept it and leave
/// the volume in an undefined state. That one is refused.
fn sanitize_level(level: f32) -> Result<f32, String> {
    if !level.is_finite() {
        return Err(format!("volume must be a finite number, got {level}"));
    }
    Ok(level.clamp(0.0, 1.0))
}

#[tauri::command(async)]
pub fn set_volume(level: f32) -> Result<(), String> {
    let level = sanitize_level(level)?;
    let _com = ComGuard::new();
    unsafe {
        endpoint_volume(eRender)
            .map_err(|e| format!("no output device: {e}"))?
            .SetMasterVolumeLevelScalar(level, std::ptr::null())
            .map_err(|e| format!("set volume: {e}"))
    }
}

#[tauri::command(async)]
pub fn toggle_mic_mute() -> Result<bool, String> {
    let _com = ComGuard::new();
    unsafe {
        let mic = endpoint_volume(eCapture).map_err(|e| format!("no input device: {e}"))?;
        let next = !mic
            .GetMute()
            .map_err(|e| format!("read mic mute: {e}"))?
            .as_bool();
        mic.SetMute(next, std::ptr::null())
            .map_err(|e| format!("set mic mute: {e}"))?;
        Ok(next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_documented_id_resolves() {
        let expected = [
            ("lock", Action::Lock),
            ("sleep", Action::Sleep),
            ("shutdown", Action::Shutdown("/s")),
            ("restart", Action::Shutdown("/r")),
            ("screenshot", Action::Uri("ms-screenclip:")),
            ("screen_record", Action::Uri("ms-screenclip:")),
            ("snipping", Action::Uri("ms-screenclip:")),
            // CL-21: both the new id and the alias it kept.
            ("windows_clipboard", Action::WinChord(VK_V)),
            ("clipboard", Action::WinChord(VK_V)),
            ("terminal", Action::Terminal),
            ("calculator", Action::Uri("calculator:")),
            ("settings_app", Action::Uri("ms-settings:")),
            // The keystrokes the widget card offers. Every one of these is a
            // shortcut people know exists and cannot recall, which is the whole
            // argument for putting it on a button.
            ("emoji", Action::WinChord(VK_OEM_PERIOD)),
            ("task_view", Action::WinChord(VK_TAB)),
            ("show_desktop", Action::WinChord(VK_D)),
            ("project", Action::WinChord(VK_P)),
            ("explorer", Action::Uri("shell:MyComputerFolder")),
            ("downloads", Action::Uri("shell:Downloads")),
            ("recycle_bin", Action::Uri("shell:RecycleBinFolder")),
            ("sound_settings", Action::Uri("ms-settings:sound")),
            ("bluetooth", Action::Uri("ms-settings:bluetooth")),
            ("task_manager", Action::Run("taskmgr")),
        ];
        for (id, action) in expected {
            assert_eq!(resolve(id).unwrap(), action, "id {id}");
        }
    }

    #[test]
    fn unknown_id_is_an_error() {
        let err = resolve("format_c_drive").unwrap_err();
        assert!(err.contains("format_c_drive"), "{err}");
    }

    #[test]
    fn ids_are_case_sensitive_and_untrimmed() {
        // The frontend sends fixed literals; anything else is a bug worth
        // surfacing rather than guessing at.
        assert!(resolve("Lock").is_err());
        assert!(resolve(" lock").is_err());
    }

    #[test]
    fn sanitize_level_clamps_the_finite_and_refuses_the_rest() {
        assert_eq!(sanitize_level(0.42).unwrap(), 0.42);
        assert_eq!(sanitize_level(-0.5).unwrap(), 0.0);
        assert_eq!(sanitize_level(1.5).unwrap(), 1.0);
        assert_eq!(sanitize_level(0.0).unwrap(), 0.0);
        assert_eq!(sanitize_level(1.0).unwrap(), 1.0);

        for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            assert!(sanitize_level(bad).is_err(), "{bad} should be refused");
        }
    }

    #[test]
    fn on_path_finds_cmd_and_not_a_made_up_name() {
        assert!(on_path("cmd.exe"));
        assert!(!on_path("flux-no-such-program.exe"));
    }

    /// Only ever run by hand: `cargo test -- --ignored live_audio_roundtrip`.
    /// Restores whatever it found so the machine is left as it was.
    #[test]
    #[ignore]
    fn live_audio_roundtrip() {
        let before = get_audio_state().unwrap();
        assert!((0.0..=1.0).contains(&before.volume));

        set_volume(0.42).unwrap();
        let mid = get_audio_state().unwrap();
        assert!((mid.volume - 0.42).abs() < 0.02, "got {}", mid.volume);
        set_volume(before.volume).unwrap();

        // A machine with no microphone still exercises everything above; the
        // mic half simply has nothing to toggle.
        match toggle_mic_mute() {
            Ok(flipped) => {
                assert_eq!(flipped, !before.mic_muted);
                assert_eq!(toggle_mic_mute().unwrap(), before.mic_muted);
            }
            Err(e) => assert!(e.starts_with("no input device"), "{e}"),
        }
    }
}
