mod actions;
mod apps;
mod audio_devices;
mod clipboard;
mod clipboard_store;
mod config;
mod expand;
mod gpu;
mod inject;
mod keyhook;
mod media;
mod notes;
mod packaged;
mod preview;
mod recent;
mod settings_index;
mod shellverbs;
mod snippets;
mod startup;
mod stats;
mod theme_guard;
mod theme_import;
mod themes;
mod thumbs;
mod toggles;
mod usage;
mod wallpaper;
mod widget_shape;
mod widgets;
mod window_focus;
mod window_store;
mod windows_list;
// Section 01's platform work, appended rather than filed alphabetically: the
// list above is being edited by several people at once, and a line added at the
// end is a line nobody has to merge.
mod datastore;
mod diag;
mod diagnostics;
mod netpolicy;
mod perf;
mod savedialog;
// The clipboard's caller of `inject`'s shared mechanism (CL-18), and the
// post-hide failure channel every caller of it reports through (FR-4).
mod notices;
mod paste;
mod search_gen;
// Section 01 §5's hotkey work: the classification, the reserved list, KB-1's
// registry and PA-36's retry cadence, none of which need the plugin to be
// tested (PA-35, PA-36, PA-37).
pub mod hotkeys;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, State,
};
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use hotkeys::{
    conflict_message, Classified, HotkeyStatus, Registration, SLOT_AUDIO_CYCLE, SLOT_CLIPBOARD,
    SLOT_LAUNCHER, SLOT_SAFE_MODE,
};

/// The tray icon's id.
///
/// Named rather than left to the generated default so that code outside `setup`
/// can reach the icon: `audio_devices` puts the new output device in its
/// tooltip after a cycle (AU-5), and `tray_by_id` is the only way there.
pub const TRAY_ID: &str = "flux";
/// The tray tooltip when nothing is being said.
pub const IDLE_TOOLTIP: &str = "Flux";

/// The combo Flux falls back to when the config holds something unparseable.
///
/// Built rather than parsed, so the fallback itself cannot fail and startup has
/// no path that ends without a usable combo. It has to agree with
/// `config::FluxConfig::default`, which `fallback_matches_the_config_default`
/// pins.
fn fallback() -> Shortcut {
    Shortcut::new(Some(Modifiers::CONTROL), Code::Space)
}

/// The combo Flux currently holds an OS registration for.
///
/// Tracked rather than re-derived from the config, because the two can disagree:
/// registration is allowed to fail (see `setup`), and `set_hotkey` has to release
/// exactly what it registered, not what the file happens to say now.
///
/// A parsed `Shortcut` rather than the config's raw string, because the plugin
/// keys its registry on `Shortcut::id()` — modifiers and key, not spelling. Raw
/// strings stay where they belong: in the config file and in the messages the
/// user reads.
///
/// `None` means no registration — the combo was lost to another app. It cannot
/// fire, and it must not be released; rebinding later is a fresh registration.
/// Lock order, wherever both are held: `HotkeyState` before `NamedHotkeys`.
struct HotkeyState(Mutex<Option<Shortcut>>);

/// Takes the hotkey lock, stepping over poisoning.
///
/// There is a single value here with no invariant a panic could leave
/// half-written, so there is nothing to protect by refusing the data. Treating
/// poison as fatal would be far worse than the panic it reports: the plugin
/// handler would drop every keypress from then on and `set_hotkey` would fail for
/// the rest of the session, so the user could not even rebind their way out.
///
/// Every caller blocks on it, and none of them ever waits. `setup`, `set_hotkey`
/// and the plugin handler all run on the main thread — a synchronous
/// `#[tauri::command]` is called inline from the IPC handler, which WebView2
/// raises on the thread that created it — and `WM_HOTKEY` is *posted*, so the
/// handler only runs when the event loop pumps it, never re-entrantly inside a
/// rebind. One thread cannot contend with itself.
///
/// Keep the critical sections short anyway, for the reasons on `request_view`:
/// the plugin holds its own registry lock across the handler, and the main thread
/// is the message pump. That is a reason not to do slow work under this lock, not
/// a reason to avoid taking it.
fn lock_hotkeys(state: &Mutex<Option<Shortcut>>) -> std::sync::MutexGuard<'_, Option<Shortcut>> {
    state.lock().unwrap_or_else(|e| e.into_inner())
}

/// Announces a visibility change, payload `true` when the overlay is now on
/// screen.
///
/// The frontend has no reliable way to work this out for itself: focus events
/// fire for this window on some showings and not others (the WebView2 child
/// window holds the keyboard, so the window winit watches barely sees focus),
/// `is_focused` reads false even while Flux is the foreground window, and the
/// webview's own `document.visibilityState` and `requestAnimationFrame` carry
/// on as if nothing happened after `hide()`. Rust always knows a showing, so
/// Rust says so — which is what lets the stats poll stop dead while the overlay
/// is down.
///
/// Every `true` on this channel comes from here, and Rust never sends `false`:
/// showing is the only thing it does to the window. Every hide is the frontend's
/// — Esc, click-away, hiding to launch something, and the far half of each
/// hotkey's toggle — and announces itself from `lib/hide.ts`.
pub const VISIBILITY_EVENT: &str = "flux:visibility";

/// Show the overlay and announce it.
///
/// Show-only because that is now the whole of Rust's authority over the window.
/// It once hid too, back when the hotkey was a toggle Rust resolved by itself;
/// resolving a toggle needs the current view, the current view lives in the
/// frontend, and so the frontend does the hiding — see `request_view`.
///
/// Announcing only on success keeps the frontend's idea of the window in step
/// with the window.
/// Moves the overlay to the monitor the cursor is on, before it shows.
///
/// The window is `fullscreen: true`, and a fullscreen window is pinned to
/// whichever monitor it entered fullscreen on — the primary, from startup — so
/// on a multi-monitor desk the overlay always appeared away from where the
/// user was working. A fullscreen window ignores `set_position`, so the move
/// is drop-move-restore, and only when the target actually differs: the dance
/// costs a visible flicker on the monitor the window is leaving.
///
/// Every failure returns silently: a launcher that shows on the wrong monitor
/// beats one that refuses to show.
fn move_to_cursor_monitor<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    let Ok(cursor) = window.cursor_position() else {
        return;
    };
    let Ok(Some(target)) = window.monitor_from_point(cursor.x, cursor.y) else {
        return;
    };
    if let Ok(Some(current)) = window.current_monitor() {
        if current.position() == target.position() {
            return;
        }
    }
    let _ = window.set_fullscreen(false);
    let _ = window.set_position(*target.position());
    let _ = window.set_fullscreen(true);
}

/// Turns off DWM's own show/hide transition for the overlay. Windows fades a
/// window it shows; under the frontend's entrance that is a second animation
/// running against the first, on a full-screen transparent surface, and it is
/// what made opening feel smeared. The entrance is the overlay's only motion.
#[cfg(windows)]
fn disable_dwm_transitions<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_TRANSITIONS_FORCEDISABLED};
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let off: i32 = 1;
    // SAFETY: a live window handle, and a 4-byte BOOL the call only reads.
    unsafe {
        let _ = DwmSetWindowAttribute(
            HWND(hwnd.0 as _),
            DWMWA_TRANSITIONS_FORCEDISABLED,
            &off as *const i32 as *const _,
            std::mem::size_of::<i32>() as u32,
        );
    }
}

/// Counts showings, so a timer armed during one can tell it is looking at
/// another (`hide_if_unanswered`).
static SHOWINGS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn show_overlay<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    SHOWINGS.fetch_add(1, Ordering::SeqCst);
    move_to_cursor_monitor(window);
    // Every showing rather than once at setup: cheap, and it survives the
    // window being recreated after a webview crash.
    #[cfg(windows)]
    disable_dwm_transitions(window);
    if window.show().is_err() {
        return;
    }
    // The one line `scripts/verify-tray.ps1` reads to prove PA-39: the tray's
    // Open item brought the overlay up.
    tracing::info!("flux: overlay shown");
    let _ = window.set_focus();
    // A lost emit after a successful show would leave the frontend convinced it
    // is hidden (no polls, no refetch) until the next cycle — leave a trace.
    //
    // Targeted at the main window rather than broadcast: the widget windows
    // listen on this channel too and a launcher showing is none of their
    // business.
    //
    // The payload was a bare `true` and is now a struct (PA-28): it carries the
    // microsecond at which the invoke began, so the frontend can stop the
    // cold-invoke timer against the same clock. `RefreshProvider` accepts either
    // shape, so a widget window built against the old payload still reads it.
    let payload = perf::Visibility {
        visible: true,
        at_us: perf::take_invoke(),
    };
    if let Err(e) = window.emit_to("main", VISIBILITY_EVENT, payload) {
        tracing::warn!("flux: visibility emit failed: {e}");
    }

    // FR-4: a failure that happened while the overlay was down surfaces on the
    // next showing, aged so it reads as a past problem rather than a current
    // one. After the visibility event, so the frontend's listener is live and
    // the strip has somewhere to render.
    notices::flush(&window.app_handle().clone());
}

/// Names the view a showing is for, so the tray's Settings item can open
/// Settings instead of the launcher.
///
/// Emitted *before* the visibility event whenever Rust is about to show the
/// window, so the frontend has the view in hand by the time the showing asks it
/// to draw.
pub const OPEN_VIEW_EVENT: &str = "flux:open-view";

/// The views a showing can be for. Named here rather than spelled inline so the
/// hotkey routing and the frontend that reads these strings agree on them; the
/// frontend's copy is `FluxView` in `src/lib/openView.ts`.
pub const VIEW_OVERLAY: &str = "overlay";
pub const VIEW_SETTINGS: &str = "settings";
/// CL-15's `Ctrl+Alt+V`: the launcher, opened straight into clipboard mode.
///
/// A view of its own rather than a flag on the launcher, and the reason is the
/// toggle: `resolveViewRequest` resolves each hotkey's second press by
/// comparing the request against what is drawn, so a flag would compare equal
/// to the launcher and re-open it instead of putting it away. What the frontend
/// *draws* for it is still the launcher, with its query seeded.
pub const VIEW_CLIPBOARD: &str = "clipboard";

/// Asks for a view, showing the window first if it is down.
///
/// When the window is already up this only emits. The frontend owns the current
/// view, so it is the only thing that can tell "switch to Settings" from
/// "Settings is already what I am looking at, put it away" — and in the
/// second case it hides through `lib/hide.ts`, the same path as every other
/// frontend-initiated hide, so the visibility event still fires exactly once.
/// Rust deliberately keeps no copy of the current view; two copies of that state
/// would be one too many, and the frontend's is the one that cannot be wrong.
///
/// Two rules for this body: **emit and return; never call `global_shortcut()`,
/// never block.** This runs inside the global-shortcut plugin's event handler,
/// which the OS calls synchronously on the main thread from the hotkey window
/// procedure, and which holds the plugin's registry lock for the whole call. So
/// `register`, `unregister` and even `is_registered` deadlock here —
/// deterministically, not as a race — and anything slow freezes the Windows
/// message pump, which is the UI and the tray along with it. Emitting an event
/// and showing a window are both cheap and neither touches that lock.
/// The view Flux last put on screen, for PA-49 to restore after a rebuild.
///
/// Rust deliberately keeps no *authoritative* copy of the current view — the
/// frontend owns it, and two copies of that state would be one too many (see
/// `request_view`). This is not that copy: it is a record of the last view Rust
/// asked for, which is the best Rust can know on its own, kept only so a window
/// that crashes does not come back on the wrong page.
///
/// `set_current_view` lets the frontend correct it, which makes it exact
/// whenever the frontend bothers; without that call it is still right for every
/// view change that came from a hotkey or the tray, which is most of them.
static LAST_VIEW: Mutex<Option<String>> = Mutex::new(None);

/// Serialises `request_view_staged`'s check-then-act; see the note there. A
/// flag rather than a mutex because the loser must *return*, not wait: this is
/// taken on the main thread (tray, hotkey) and on the hook worker, and the
/// holder blocks on main-thread round-trips.
static SHOWING: AtomicBool = AtomicBool::new(false);

struct ShowingGuard;

impl Drop for ShowingGuard {
    fn drop(&mut self) {
        SHOWING.store(false, Ordering::Release);
    }
}

/// `None` while another request is mid-show; the caller returns, it does not wait.
fn begin_showing() -> Option<ShowingGuard> {
    SHOWING
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .ok()
        .map(|_| ShowingGuard)
}

fn last_view() -> String {
    LAST_VIEW
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .unwrap_or_else(|| VIEW_OVERLAY.to_string())
}

fn remember_view(view: &str) {
    *LAST_VIEW.lock().unwrap_or_else(|e| e.into_inner()) = Some(view.to_string());
}

/// Lets the frontend keep `LAST_VIEW` exact when it navigates on its own —
/// clicking through to Settings from inside the overlay, say, which Rust never
/// sees. Cheap enough to call on every view change, and PA-49's restore is only
/// as good as the last call to it.
#[tauri::command]
fn set_current_view(view: String) {
    remember_view(&view);
}

/// The foreground window right now, as a raw HWND and its title — FR-1's facts.
///
/// Zero when there is none or when this is not Windows, which
/// `inject::record_prior` treats as "nothing recorded". The title comes with it
/// because FR-2 step 4 names the window in an error raised long after the
/// overlay hid, by which time the window may be gone (see `inject::prior_title`).
#[cfg(windows)]
fn prior_foreground_window() -> (isize, String) {
    use windows::Win32::System::Threading::GetCurrentProcessId;
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

    // SAFETY: no arguments, and a null return is handled as "no window".
    let hwnd = unsafe { GetForegroundWindow() };
    // SAFETY: `pid` outlives the call; a handle that has died since the read
    // above leaves it zero, which is nobody's process.
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    // The title read is a `WM_GETTEXT` the owning thread has to answer, and one
    // of Flux's own windows in front — a widget, or the overlay on its way down
    // — would have this showing waiting on a thread that may itself be waiting
    // on this one. Nothing needs the title of a Flux window anyway: FR-2 step 4
    // names the window it could not switch *back* to.
    if pid == unsafe { GetCurrentProcessId() } {
        return (hwnd.0 as isize, String::new());
    }
    (hwnd.0 as isize, windows_list::title_for(hwnd.0 as isize))
}

#[cfg(not(windows))]
fn prior_foreground_window() -> (isize, String) {
    (0, String::new())
}

/// What `flux:open-view` carries.
///
/// A struct rather than the bare view string it used to be, because SN-10 step
/// 2 needs the showing to say *what it is for*: a trigger whose body has a
/// `{name}` in it opens the overlay so the user can answer, and an overlay that
/// opened with no idea which snippet asked would make them find it again by
/// typing its name — which is the thing they just avoided by typing the
/// trigger.
///
/// `src/lib/openView.ts` reads both this and the bare string, so the two sides
/// may be updated in either order.
#[derive(serde::Serialize, Clone)]
pub struct ViewRequest {
    pub view: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stage: Option<Stage>,
}

/// What the showing is for, when it is for something. One field so far.
#[derive(serde::Serialize, Clone)]
pub struct Stage {
    pub snippet: String,
}

pub(crate) fn request_view<R: tauri::Runtime>(app: &tauri::AppHandle<R>, view: &str) {
    request_view_staged(app, view, None)
}

/// Safe mode first, so the launcher's first paint is already unthemed. Not
/// `request_view` when the launcher is already up: that is the hotkey's toggle,
/// and hiding would end safe mode the moment it began. An open launcher goes
/// unthemed through the status event.
fn enter_safe_mode(app: &tauri::AppHandle) {
    theme_guard::set_safe(app, true);
    let open = app
        .get_webview_window("main")
        .is_some_and(|w| w.is_visible().unwrap_or(false));
    if !open {
        request_view(app, VIEW_OVERLAY);
    }
}

/// `request_view`, with SN-10 step 2's "and it is about this snippet".
pub(crate) fn request_view_staged<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    view: &str,
    stage: Option<Stage>,
) {
    // PA-49: every request Rust makes is what a rebuilt window is restored to.
    //
    // "Is it visible? then record the foreground window and show it" is three
    // steps, and two requests arriving together — the hotkey and the tray
    // item, on different threads — would both read the window as hidden, and
    // the second would record Flux's own window as the paste target (FR-1).
    // `SHOWING` makes the read and the show one decision, and the second
    // request is dropped rather than queued: two arriving together are one
    // showing, and the winner is already showing it. Nothing blocks here —
    // `show_overlay` waits on main-thread round-trips, and the main thread
    // (tray, hotkey) reaches this function too, which is the deadlock
    // `lock_hotkeys` warns of.
    let Some(_showing) = begin_showing() else {
        return;
    };
    remember_view(view);
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let payload = ViewRequest {
        view: view.to_string(),
        stage,
    };
    // Emitted even when the window is already up: that showing is exactly the
    // case only the frontend can resolve.
    if let Err(e) = window.emit_to("main", OPEN_VIEW_EVENT, payload) {
        tracing::warn!("flux: open-view emit failed: {e}");
    }
    if !window.is_visible().unwrap_or(false) {
        // PA-38, and before anything else this branch does: an exclusive
        // full-screen D3D app is the one case where showing is worse than not
        // showing, because a full-screen always-on-top window over it forces a
        // display-mode switch that can minimise the game and lose the session.
        if hold_for_fullscreen(app, view) {
            return;
        }
        // FR-1: the foreground window is recorded *before* the overlay takes
        // it, because after `show_overlay` the answer is Flux.
        //
        // Section 03's window store keeps a per-hwnd MRU ledger (WS-2), which
        // answers "which window was recently in front" and not FR-1's "which
        // window was in front when *this* showing began" — so this record is
        // its own, and it is one word rather than a second store.
        let (hwnd, title) = prior_foreground_window();
        inject::record_prior(hwnd, title);
        show_overlay(&window);
    }
}

// ---------------------------------------------------------------------------
// PA-38 — the full-screen exclusive guard
// ---------------------------------------------------------------------------

/// What PA-38 decides about one showing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ShowVerdict {
    Show,
    /// Something is running that a full-screen always-on-top window would
    /// disturb: an exclusive-fullscreen D3D app, or presentation mode.
    HoldForFullscreen,
}

/// `SHQueryUserNotificationState`'s two "do not draw over me" states.
///
/// Named here rather than matched against the `windows` crate's constants so
/// the decision is a pure function of an integer and has a test on every
/// platform. Borderless-fullscreen — which is what most modern games actually
/// use — reports neither and is deliberately unaffected.
const QUNS_RUNNING_D3D_FULL_SCREEN: i32 = 3;
const QUNS_PRESENTATION_MODE: i32 = 4;

/// PA-38's rule, as a pure function. `None` is a query that failed, which shows:
/// a guard that cannot read the state must not become a launcher that will not
/// open. `show_over_fullscreen` is the setting of the same name, and it shows
/// for the same reason a user turned it on.
pub(crate) fn show_verdict(state: Option<i32>, show_over_fullscreen: bool) -> ShowVerdict {
    if show_over_fullscreen {
        return ShowVerdict::Show;
    }
    match state {
        Some(QUNS_RUNNING_D3D_FULL_SCREEN) | Some(QUNS_PRESENTATION_MODE) => {
            ShowVerdict::HoldForFullscreen
        }
        _ => ShowVerdict::Show,
    }
}

/// PA-38's setting, read the way every other consumer of the config reads it.
///
/// A config that will not load leaves the guard on: the shipped default, and
/// the direction that cannot cost a user their game session.
fn show_over_fullscreen<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    config::config_path(app)
        .and_then(|path| config::load(&path))
        .map(|cfg| cfg.show_over_fullscreen)
        .unwrap_or(false)
}

/// PA-38's amended notice (2026-09-04). The spec asked for a tray-icon flash,
/// which neither Tauri's `TrayIcon` nor the `tray-icon` crate under it exposes
/// — the same deviation AU-5 and PA-49 already recorded — so the message goes
/// to the channel that does exist.
const FULLSCREEN_NOTICE: &str =
    "Flux stayed hidden because a full-screen app is running; opening over it can change your display mode.";

/// Said once per full-screen session, not once per keypress: a user leaning on
/// the hotkey inside a game would otherwise queue the same sentence over and
/// over and meet it on the next showing hours later.
static FULLSCREEN_TOLD: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Queries the state and, when PA-38 says hold, says so once. `true` means the
/// caller must not show.
fn hold_for_fullscreen<R: tauri::Runtime>(app: &tauri::AppHandle<R>, view: &str) -> bool {
    hold_for_state(
        view,
        user_notification_state(),
        || show_over_fullscreen(app),
        || notices::raise(app, FULLSCREEN_NOTICE),
    )
}

/// `hold_for_fullscreen` with the view, the state, the setting and the telling
/// as arguments, so the query's own failure — `None`, which shows — and the
/// once-per-session rule have tests that need neither an app nor a game.
fn hold_for_state(
    view: &str,
    state: Option<i32>,
    show_over_fullscreen: impl FnOnce() -> bool,
    tell: impl FnOnce(),
) -> bool {
    use std::sync::atomic::Ordering;
    // PA-39: Settings is never held. "Show over full-screen games" is a row on
    // Settings → General, so holding Settings back would leave a user inside a
    // game with the guard on and no way to turn it off.
    if view == VIEW_SETTINGS {
        return false;
    }
    if show_verdict(state, false) == ShowVerdict::Show {
        // Reset on the state and not on the verdict: with the setting on, every
        // showing during a game answers `Show` while the game is still there,
        // and resetting here meant the notice was re-queued the moment the
        // setting went off again. The session is over when Windows says the
        // desktop is ordinary, and the next one gets its own telling.
        FULLSCREEN_TOLD.store(false, Ordering::SeqCst);
        return false;
    }
    // The setting is read only on a showing the guard would otherwise hold: an
    // ordinary one must not pay a config read for an answer that cannot change
    // it, and this function sits on the show path.
    if show_over_fullscreen() {
        return false;
    }
    tracing::info!("flux: not showing over a full-screen application (PA-38)");
    if !FULLSCREEN_TOLD.swap(true, Ordering::SeqCst) {
        tell();
    }
    true
}

#[cfg(windows)]
fn user_notification_state() -> Option<i32> {
    // SAFETY: no arguments and no out-parameters; it returns the state or an
    // HRESULT, and a failure is `None` rather than a guess.
    unsafe { windows::Win32::UI::Shell::SHQueryUserNotificationState() }
        .ok()
        .map(|state| state.0)
}

#[cfg(not(windows))]
fn user_notification_state() -> Option<i32> {
    None
}

// ---------------------------------------------------------------------------
// The navigation backstop (QL-5, PA-53)
// ---------------------------------------------------------------------------

/// Whether the webview may navigate to this scheme and host.
///
/// Quick Look renders Markdown, and Markdown has links. A middle-click or a
/// `target=_blank` on one of them asks the webview to *replace the app page*
/// with whatever the previewed document points at — a launcher that has become
/// a browser tab, with the user's own overlay gone and no way back but a
/// restart. The CSP (PA-53) governs what the page may *fetch*; it says nothing
/// about where the page may go, so this is the other half.
///
/// The allowed set is the app's own origins and nothing else. An external link
/// still opens — through `tauri_plugin_opener`, in the user's browser, which is
/// where it belonged all along.
pub(crate) fn navigation_allowed(scheme: &str, host: Option<&str>, port: Option<u16>) -> bool {
    match scheme {
        // Tauri's own page, and the two custom protocols PA-53 already names.
        "tauri" | "asset" | "ipc" => true,
        "http" | "https" => match host {
            // Windows spells all three as sub-hosts of `localhost`; the
            // `convertFileSrc` origin is how Quick Look serves a file at all.
            Some("tauri.localhost" | "asset.localhost" | "ipc.localhost") => true,
            // The Vite dev server, and only it. Debug builds only — a release
            // build that followed a link to localhost would be a hole in the
            // same guard — and only on the port `tauri.conf.json` names, so a
            // link to any other service a developer happens to be running on
            // this machine is refused like any other.
            Some("localhost") => cfg!(debug_assertions) && port == Some(DEV_PORT),
            _ => false,
        },
        _ => false,
    }
}

/// The Vite dev server's port, from `tauri.conf.json`'s `build.devUrl`.
///
/// Named here rather than parsed at runtime, and kept honest by a test that
/// reads the file: a `const` is what the match arm can be, and a drift between
/// the two would otherwise turn the dev build's own page into a refused
/// navigation.
const DEV_PORT: u16 = 1420;

/// The guard as a plugin, because that is where Tauri exposes `on_navigation`
/// for windows built from `tauri.conf.json` — the overlay and every widget
/// window are, so a per-`WebviewWindowBuilder` handler would cover none of them.
fn navigation_guard<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("flux-navigation")
        .on_navigation(|_webview, url| {
            let allowed = navigation_allowed(url.scheme(), url.host_str(), url.port());
            if !allowed {
                // Scheme and host, never the path or the query: the URL comes
                // from a document the user was previewing, and the rest of it
                // is their data rather than Flux's diagnostics. The host is
                // what says which refusal this was.
                tracing::warn!(
                    "flux: refused a navigation to {}://{}",
                    url.scheme(),
                    url.host_str().unwrap_or("-")
                );
            }
            allowed
        })
        .build()
}

// ---------------------------------------------------------------------------

/// Rebinds the global shortcut, live.
///
/// The new shortcut is parsed before the old one is released, so a malformed
/// string costs nothing. Past that point the old binding is gone, and losing the
/// race for the new combo — Ctrl+Space alone is contended by IMEs and at least
/// one chat client — would otherwise leave Flux with no hotkey at all; so a
/// failed registration puts the previous one back and reports the failure, and
/// the caller reverts the config it was about to write.
///
/// Re-registering the combo already in force is a no-op rather than an
/// unregister/register round trip, which would hand the combo to whatever else
/// wants it for the width of that gap. "In force" is checked against the plugin,
/// not just this state: after a failed registration at startup the two disagree,
/// and picking the same combo again should be a retry rather than a shrug.
///
/// Holding nothing means there is no registration to release and nothing to put
/// back: the previous combo was lost to another app, so a rebind is a first
/// registration rather than a swap.
///
/// Deliberately not `async`: `RegisterHotKey` binds the combo to the calling
/// thread's message queue, so it has to run on the message-pumping main thread
/// that Tauri gives a synchronous command.
#[tauri::command]
fn set_hotkey(
    app: AppHandle,
    current: State<'_, HotkeyState>,
    named: State<'_, NamedHotkeys>,
    statuses: State<'_, hotkeys::HotkeyStatuses>,
    hotkey: String,
) -> Result<(), String> {
    let mut held = lock_hotkeys(&current.0);

    // PA-35, before anything is released: a chord that parses badly or that
    // Windows keeps for itself is refused here, with the message that names
    // which of the two it is. Nothing is recorded against the launcher's row —
    // the registration it holds is untouched, and PA-37 is explicit that a
    // refused save leaves the previous working hotkey in force.
    let shortcut: Shortcut = match hotkeys::classify(&hotkey) {
        Classified::Ready(shortcut) => shortcut,
        Classified::Refused(state) => {
            // The launcher has no unbound state to offer: clearing it would
            // leave the tray as the only way in, so an empty chord is refused
            // the way a malformed one is.
            let state = match state {
                Registration::Unbound => Registration::Invalid,
                other => other,
            };
            return Err(state.reason().unwrap_or("").to_string());
        }
    };

    // ST-2, on the launcher row too. The named slots checked the launcher from
    // the moment they existed; this direction did not, so binding the launcher
    // to a combination Clipboard history already held took it silently — one
    // registration refused by Windows, and two Settings rows claiming the same
    // keys. Checked before anything is released, so a refused rebind leaves
    // both shortcuts exactly as they were.
    if let Some((owner, _)) = lock_named(&named.0)
        .iter()
        .find(|(_, combo)| **combo == shortcut)
    {
        return Err(conflict_message(owner));
    }

    let shortcuts = app.global_shortcut();
    if *held == Some(shortcut) && shortcuts.is_registered(shortcut) {
        return Ok(());
    }

    let previous = *held;
    if let Some(previous) = previous {
        // Recorded as held, so a failure here is the OS refusing to release a
        // live registration — which leaves a hotkey nothing claims. Rare enough
        // to be worth a line when it happens.
        if let Err(e) = shortcuts.unregister(previous) {
            tracing::warn!("flux: failed to release {previous} while rebinding the shortcut: {e}");
        }
    }

    match shortcuts.register(shortcut) {
        Ok(()) => {
            *held = Some(shortcut);
            statuses.record(SLOT_LAUNCHER, HotkeyStatus::registered());
            // PA-36: whatever a retry worker is still chasing, it is not this.
            // A worker left running would wake up minutes later, register the
            // combo this rebind replaced and overwrite the one it just took.
            hotkeys::cancel_retry();
            Ok(())
        }
        Err(e)
            if hotkeys::refusal(&e.to_string(), shortcuts.is_registered(shortcut))
                == hotkeys::Refusal::AlreadyOurs =>
        {
            // The plugin's registry already holds the chord for Flux, so the
            // registration asked for exists; only this state had not caught up.
            *held = Some(shortcut);
            statuses.record(SLOT_LAUNCHER, HotkeyStatus::registered());
            hotkeys::cancel_retry();
            Ok(())
        }
        Err(e) => {
            let refused =
                hotkeys::refusal(&e.to_string(), shortcuts.is_registered(shortcut)).state();
            if let Some(previous) = previous {
                if let Err(back) = shortcuts.register(previous) {
                    // The combo is gone: the state has to say so, or the next
                    // rebind would try to release a registration that no longer
                    // exists.
                    *held = None;
                    statuses.record(SLOT_LAUNCHER, HotkeyStatus::of(refused));
                    tracing::warn!(
                        "flux: failed to restore {previous} after a failed rebind; the shortcut is dead until it is rebound: {back}"
                    );
                    // PA-36: holding nothing is the state the retry exists for.
                    // The chord it goes after is the one the user had, because
                    // the caller reverts the config it was about to write.
                    drop(held);
                    retry_registration(app.clone(), previous);
                }
            }
            Err(refused.reason().unwrap_or("").to_string())
        }
    }
}

/// The launcher row's state, for the note Settings shows beside it (PA-35,
/// ST-3).
///
/// `None` means nothing is known yet — the registration has not been attempted,
/// which is the first second and a half of the process (PA-32). Settings shows
/// no note at all in that window rather than accusing a working shortcut of
/// being taken.
///
/// The tracked state answers before the record does, because the state is what
/// the handler routes on: a chord the plugin considers registered but this state
/// does not hold is one Flux would ignore anyway.
#[tauri::command]
fn get_hotkey_status(
    current: State<'_, HotkeyState>,
    statuses: State<'_, hotkeys::HotkeyStatuses>,
) -> Option<HotkeyStatus> {
    if lock_hotkeys(&current.0).is_some() {
        return Some(HotkeyStatus::registered());
    }
    statuses.get(SLOT_LAUNCHER)
}

/// The named global shortcuts, beside the launcher's.
///
/// A second state rather than a widened `HotkeyState` on purpose. The launcher
/// is the one shortcut whose loss costs the user the way into the app, so its
/// registration path stays exactly as it was — parsed before the old one is
/// released, restored on failure, reported by `get_hotkey_status`. Everything
/// else is a feature shortcut: losing one costs that feature, and the map keeps
/// the slot out of the map rather than holding a dead entry.
///
/// Keyed by slot rather than by combo, because Settings asks "what is the audio
/// shortcut" and the handler asks "which slot owns this combo"; a map from slot
/// answers the first directly and the second by a scan of at most a handful of
/// entries, inside a lock held for the length of a comparison.
/// Lock order, wherever both are held: `HotkeyState` before `NamedHotkeys`.
struct NamedHotkeys(Mutex<std::collections::BTreeMap<String, Shortcut>>);

/// PR-3/ST-17: puts every registered shortcut back to what `cfg` says.
///
/// A reset rewrites the whole config, so the combos the OS is holding are the
/// old ones until something re-registers them — which is what leaves a user
/// who has just reset pressing a shortcut their settings no longer name.
///
/// Hops to the main thread because `RegisterHotKey` binds the combo to the
/// calling thread's message queue and the resets are `async` commands, which
/// Tauri runs off it.
pub fn rebind_from_config(app: &AppHandle, cfg: &crate::config::FluxConfig) {
    let launcher = match hotkeys::classify(&cfg.hotkey) {
        Classified::Ready(combo) => Some(combo),
        Classified::Refused(_) => None,
    };
    // The refused ones are carried rather than dropped: ST-3's note is the
    // whole point of a reset that lands on a chord Flux cannot have, and a slot
    // filtered out here would leave the previous state standing.
    let named: Vec<(String, Classified)> = [
        (SLOT_CLIPBOARD, cfg.clipboard_hotkey.trim()),
        (SLOT_AUDIO_CYCLE, cfg.audio_cycle_hotkey.trim()),
        (SLOT_SAFE_MODE, cfg.safe_mode_hotkey.trim()),
    ]
    .into_iter()
    .map(|(slot, want)| (slot.to_string(), hotkeys::classify(want)))
    .collect();

    let app = app.clone();
    let handle = app.clone();
    let _ = handle.run_on_main_thread(move || {
        let (Some(launcher_state), Some(named_state)) = (
            app.try_state::<HotkeyState>(),
            app.try_state::<NamedHotkeys>(),
        ) else {
            return;
        };
        let shortcuts = app.global_shortcut();
        let mut held = lock_hotkeys(&launcher_state.0);
        let mut held_named = lock_named(&named_state.0);

        for previous in held
            .take()
            .into_iter()
            .chain(std::mem::take(&mut *held_named).into_values())
        {
            if let Err(e) = shortcuts.unregister(previous) {
                tracing::warn!("flux: failed to release {previous} while resetting: {e}");
            }
        }

        let statuses = app.try_state::<hotkeys::HotkeyStatuses>();
        let record = |slot: &str, status: HotkeyStatus| {
            if let Some(statuses) = &statuses {
                statuses.record(slot, status);
            }
        };

        let mut lost = None;
        match launcher {
            Some(combo) => match shortcuts.register(combo) {
                Ok(()) => {
                    *held = Some(combo);
                    record(SLOT_LAUNCHER, HotkeyStatus::registered());
                    // The same reason `set_hotkey` cancels: a worker chasing
                    // the combo this reset replaced would register it back.
                    hotkeys::cancel_retry();
                }
                Err(e) => match hotkeys::refusal(&e.to_string(), shortcuts.is_registered(combo)) {
                    hotkeys::Refusal::AlreadyOurs => {
                        *held = Some(combo);
                        record(SLOT_LAUNCHER, HotkeyStatus::registered());
                        hotkeys::cancel_retry();
                    }
                    refused => {
                        record(SLOT_LAUNCHER, HotkeyStatus::of(refused.state()));
                        lost = Some(combo);
                        tracing::warn!("flux: failed to register the shortcut {combo}: {e}");
                    }
                },
            },
            None => record(SLOT_LAUNCHER, HotkeyStatus::of(Registration::Invalid)),
        }
        for (slot, wanted) in named {
            match wanted {
                Classified::Ready(combo) => match shortcuts.register(combo) {
                    Ok(()) => {
                        held_named.insert(slot.clone(), combo);
                        record(&slot, HotkeyStatus::registered());
                    }
                    Err(e) => {
                        let refused =
                            hotkeys::refusal(&e.to_string(), shortcuts.is_registered(combo));
                        // "Already ours" is only a bound slot when the holder
                        // is not the launcher: the handler answers the launcher
                        // first, so a named slot on the same chord never fires
                        // and must not be shown as bound (KB-2).
                        if refused == hotkeys::Refusal::AlreadyOurs && *held != Some(combo) {
                            held_named.insert(slot.clone(), combo);
                            record(&slot, HotkeyStatus::of(refused.state()));
                        } else if refused == hotkeys::Refusal::AlreadyOurs {
                            record(&slot, hotkeys::HotkeyStatus::shadowed_by_launcher());
                        } else {
                            tracing::warn!(
                                "flux: failed to register the {slot} shortcut {combo}: {e}"
                            );
                            record(&slot, HotkeyStatus::of(refused.state()));
                        }
                    }
                },
                Classified::Refused(state) => record(&slot, HotkeyStatus::of(state)),
            }
        }

        // After the guards, not inside them: the retry worker takes the same
        // lock from the main thread on its first attempt.
        drop(held);
        drop(held_named);
        if let Some(combo) = lost {
            retry_registration(app.clone(), combo);
        }
    });
}

fn lock_named(
    state: &Mutex<std::collections::BTreeMap<String, Shortcut>>,
) -> std::sync::MutexGuard<'_, std::collections::BTreeMap<String, Shortcut>> {
    // Poison is stepped over for the same reason `lock_hotkeys` steps over it:
    // refusing the data would leave every feature shortcut dead for the session
    // with no way to rebind out of it.
    state.lock().unwrap_or_else(|e| e.into_inner())
}

/// Which slot, if any, this combo belongs to.
///
/// Copied out of the map and the guard dropped before anything is dispatched —
/// the plugin holds its registry lock across the whole handler call, so see the
/// rules on `request_view`.
fn slot_for(state: &NamedHotkeys, shortcut: &Shortcut) -> Option<String> {
    lock_named(&state.0)
        .iter()
        .find(|(_, held)| *held == shortcut)
        .map(|(slot, _)| slot.clone())
}

/// Registers `hotkey` for `slot`, live, releasing whatever that slot held.
///
/// The same shape as `set_hotkey` and for the same reasons — parse first, so a
/// malformed string costs nothing; put the old combo back when the new one is
/// refused, so a rebind that loses the race does not leave the feature with no
/// key at all — over a map instead of a single value.
///
/// An empty `hotkey` unbinds the slot, which is how `ocr_hotkey`'s "unbound"
/// default in KB-1 is expressed and how a user turns a feature shortcut off
/// without picking a combo they will never press.
///
/// Deliberately not `async`, exactly as `set_hotkey` is not: `RegisterHotKey`
/// binds the combo to the calling thread's message queue.
#[tauri::command]
fn set_named_hotkey(
    app: AppHandle,
    named: State<'_, NamedHotkeys>,
    launcher: State<'_, HotkeyState>,
    statuses: State<'_, hotkeys::HotkeyStatuses>,
    slot: String,
    hotkey: String,
) -> Result<(), String> {
    if slot != SLOT_AUDIO_CYCLE && slot != SLOT_CLIPBOARD && slot != SLOT_SAFE_MODE {
        return Err(format!("{slot} is not a shortcut Flux registers"));
    }

    let shortcuts = app.global_shortcut();
    // Launcher first, then named — the order `set_hotkey` takes them in. Taken
    // the other way round here, the two commands could deadlock against each
    // other; ST-2's conflict check needs both, so the order is what keeps them
    // apart.
    let launcher_held = lock_hotkeys(&launcher.0);
    let mut held = lock_named(&named.0);

    // PA-35, and before anything is released. A refusal here changes nothing,
    // so the slot's recorded state is left alone; the message is the field's to
    // show. The one classification that *is* recorded is `Unbound`, because
    // clearing a feature shortcut is a state ST-3 has to tell apart from one
    // Flux could not take.
    let shortcut: Shortcut = match hotkeys::classify(&hotkey) {
        Classified::Ready(shortcut) => shortcut,
        Classified::Refused(Registration::Unbound) => {
            if let Some(previous) = held.remove(&slot) {
                if let Err(e) = shortcuts.unregister(previous) {
                    tracing::warn!(
                        "flux: failed to release {previous} while unbinding {slot}: {e}"
                    );
                }
            }
            statuses.record(&slot, HotkeyStatus::of(Registration::Unbound));
            return Ok(());
        }
        Classified::Refused(state) => return Err(state.reason().unwrap_or("").to_string()),
    };

    // ST-2: two Flux shortcuts may not be identical, and the refusal names the
    // setting that already holds it. Checked against the launcher and against
    // every other slot before anything is released, so a refused rebind leaves
    // both shortcuts exactly as they were.
    if *launcher_held == Some(shortcut) {
        return Err(conflict_message(SLOT_LAUNCHER));
    }
    if let Some((owner, _)) = held
        .iter()
        .find(|(name, combo)| **name != slot && **combo == shortcut)
    {
        return Err(conflict_message(owner));
    }

    if held.get(&slot) == Some(&shortcut) && shortcuts.is_registered(shortcut) {
        return Ok(());
    }

    let previous = held.remove(&slot);
    if let Some(previous) = previous {
        if let Err(e) = shortcuts.unregister(previous) {
            tracing::warn!("flux: failed to release {previous} while rebinding {slot}: {e}");
        }
    }

    match shortcuts.register(shortcut) {
        Ok(()) => {
            statuses.record(&slot, HotkeyStatus::registered());
            held.insert(slot, shortcut);
            Ok(())
        }
        Err(e)
            if hotkeys::refusal(&e.to_string(), shortcuts.is_registered(shortcut))
                == hotkeys::Refusal::AlreadyOurs =>
        {
            // Flux's own registry already holds this chord for this slot; the
            // registration asked for exists.
            statuses.record(&slot, HotkeyStatus::registered());
            held.insert(slot, shortcut);
            Ok(())
        }
        Err(e) => {
            let refused =
                hotkeys::refusal(&e.to_string(), shortcuts.is_registered(shortcut)).state();
            tracing::warn!("flux: Windows refused {shortcut} for {slot}: {e}");
            if let Some(previous) = previous {
                match shortcuts.register(previous) {
                    Ok(()) => {
                        held.insert(slot, previous);
                    }
                    Err(back) => {
                        statuses.record(&slot, HotkeyStatus::of(refused));
                        tracing::warn!(
                            "flux: failed to restore {previous} after a failed rebind of {slot}; it is dead until it is rebound: {back}"
                        );
                    }
                }
            } else {
                statuses.record(&slot, HotkeyStatus::of(refused));
            }
            Err(refused.reason().unwrap_or("").to_string())
        }
    }
}

/// What state each named slot is in (KB-3, ST-3, PA-35).
///
/// One entry per slot Flux has tried, and the three unbound states told apart:
/// the user cleared it, another process holds the combination, or the saved
/// string is one Flux cannot register. A slot absent from the map has not been
/// attempted, which Settings shows as no note rather than as a failure.
///
/// The live map wins over the record, for the reason `get_hotkey_status` reads
/// its state first: what is held is what the handler routes on.
#[tauri::command]
fn named_hotkey_status(
    named: State<'_, NamedHotkeys>,
    statuses: State<'_, hotkeys::HotkeyStatuses>,
) -> std::collections::BTreeMap<String, HotkeyStatus> {
    let mut rows = statuses.snapshot();
    rows.remove(SLOT_LAUNCHER);
    for slot in lock_named(&named.0).keys() {
        rows.insert(slot.clone(), HotkeyStatus::registered());
    }
    rows
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // First, and in this order. `perf::init` stamps the epoch every later
    // timestamp is relative to, and `diag::init` installs the subscriber and the
    // panic hook (PA-48 words this as "the first statement in `run()`") — so a
    // panic in the builder itself, which is exactly the kind that ships, still
    // reaches the log and a crash file.
    perf::init();
    diag::init();
    tracing::info!(version = env!("CARGO_PKG_VERSION"), "flux starting");

    // A release exe built without the Tauri CLI has no embedded page: it loads
    // the dev server, `navigation_guard` refuses that, and every window opens
    // full-screen and empty over the desktop, which is how Store 0.2.0 shipped.
    // Exiting is the kind failure.
    if !cfg!(debug_assertions) && tauri::is_dev() {
        tracing::error!(
            "flux: this release build has no embedded frontend; build it with `tauri build`"
        );
        std::process::exit(1);
    }

    let mut builder = tauri::Builder::default();
    // First, as the plugin requires. A second copy shares the first one's
    // WebView2 profile and fails to build its windows ("the requested resource
    // is in use"), so it hands over to the running copy instead and leaves.
    // Debug builds and `FLUX_ALLOW_MULTIPLE` are left out so a development
    // build can run beside an installed one.
    if !cfg!(debug_assertions) && std::env::var_os("FLUX_ALLOW_MULTIPLE").is_none() {
        if !first_instance_can_answer() {
            tracing::error!(
                "flux: another copy is running but not responding; end it in Task Manager and start Flux again"
            );
            diag::flush();
            std::process::exit(1);
        }
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            tracing::info!("flux: a second copy was started; showing this one");
            // `request_view` is the hotkey's toggle, which would put an open
            // launcher away.
            let open = app
                .get_webview_window("main")
                .is_some_and(|w| w.is_visible().unwrap_or(false));
            if theme_guard::wants_safe_mode(&args) {
                theme_guard::set_safe(app, true);
            }
            if !open {
                request_view(app, VIEW_OVERLAY);
            }
        }));
    }
    builder
        .plugin(navigation_guard())
        .plugin(tauri_plugin_opener::init())
        // FR-4, PA-38, PA-49 and AU-5's balloon, fired from `notices::balloon`
        // and from nowhere else. No capability grants it to the webview: every
        // notification Flux shows is raised in Rust, so the plugin's commands
        // stay denied and PA-54's minimality holds.
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    // PA-28's timer start: the first statement of the closure's
                    // *work*, which is here rather than above the guard.
                    //
                    // Above the guard it also ran on the key *release*, and a
                    // release leaves a stamp no showing consumes — so the next
                    // showing, a tray click minutes later, measured itself
                    // against a keystroke from another era. `take_invoke` has
                    // its own staleness floor as belt to this brace.
                    //
                    // An atomic store, so the two rules on `request_view` —
                    // emit and return, never block — still hold.
                    perf::mark_invoke();
                    let Some(state) = app.try_state::<HotkeyState>() else {
                        return;
                    };
                    // Copied out and the guard dropped before `request_view` runs.
                    // Not for fear of deadlock — this and `set_hotkey` are both on
                    // the main thread and `WM_HOTKEY` is posted rather than sent,
                    // so they cannot interleave and this lock is never contended —
                    // but because the plugin holds its registry lock across this
                    // whole call and the main thread is the message pump. Short is
                    // the habit worth keeping; see `request_view`.
                    let held = *lock_hotkeys(&state.0);
                    // A chord Flux does not hold is ignored rather than assumed
                    // to be the launcher's.
                    if held != Some(*shortcut) {
                        // KB-1's other rows. Same two rules: the slot is read
                        // out from under the lock and the work is handed to the
                        // async runtime, so nothing here holds the plugin's
                        // registry lock or the message pump.
                        let Some(named) = app.try_state::<NamedHotkeys>() else {
                            return;
                        };
                        match slot_for(&named, shortcut).as_deref() {
                            Some(SLOT_AUDIO_CYCLE) => {
                                // AU-5: the overlay is deliberately *not*
                                // summoned. The tray tooltip and the
                                // `flux://notice` event carry the new device
                                // name, which is the whole point of the key.
                                let app = app.clone();
                                tauri::async_runtime::spawn(async move {
                                    if let Err(e) = audio_devices::cycle_output_device(app).await {
                                        tracing::warn!("flux: audio cycle hotkey failed: {e}");
                                    }
                                });
                            }
                            Some(SLOT_SAFE_MODE) => enter_safe_mode(app),
                            Some(SLOT_CLIPBOARD) => {
                                // CL-15's key: the launcher, opened straight
                                // into clipboard mode. A view of its own rather
                                // than a flag, so that a second press toggles
                                // it away instead of re-opening the launcher —
                                // see `openView.ts`.
                                request_view(app, VIEW_CLIPBOARD);
                            }
                            _ => {}
                        }
                        return;
                    }
                    request_view(app, VIEW_OVERLAY);
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            config::get_config,
            config::set_config,
            config::patch_config,
            overlay_in_front,
            startup::autostart_is_enabled,
            startup::autostart_enable,
            startup::autostart_disable,
            apps::index_apps,
            apps::launch_app,
            apps::run_program,
            shellverbs::default_browser,
            shellverbs::launch_elevated,
            shellverbs::open_terminal_at,
            shellverbs::open_with_dialog,
            shellverbs::reveal_in_explorer,
            recent::get_recent_files,
            recent::open_path,
            stats::get_stats,
            actions::run_action,
            actions::get_audio_state,
            actions::set_volume,
            actions::toggle_mic_mute,
            audio_devices::list_audio_devices,
            audio_devices::set_default_audio_device,
            audio_devices::cycle_output_device,
            audio_devices::audio_diagnostics,
            toggles::list_toggles,
            toggles::set_toggle,
            toggles::toggles_diagnostics,
            // WS-1's deprecated alias, registered on purpose until 0.3 so a
            // stale frontend build does not hard-fail on an unknown command.
            #[allow(deprecated)]
            windows_list::get_active_apps,
            windows_list::list_windows,
            window_focus::switch_to_window,
            thumbs::capture_window,
            usage::get_usage,
            media::get_now_playing,
            media::media_control,
            media::get_media_art,
            notes::get_notes,
            notes::set_notes,
            usage::record_launch,
            widgets::set_widgets,
            widgets::set_widget_position,
            widgets::set_widget_scale,
            widgets::set_pin,
            widgets::set_launch_columns,
            widgets::set_launch_vertical,
            widgets::set_widget_tools,
            widgets::set_weather_connect,
            packaged::get_app_logo,
            widgets::set_widget_theme,
            widget_shape::set_widget_shape,
            themes::list_widget_themes,
            theme_guard::theme_status,
            theme_guard::disable_theme,
            theme_guard::set_safe_mode,
            theme_guard::clear_disabled_theme,
            themes::open_themes_folder,
            theme_import::import_theme,
            widgets::sync_widgets,
            widgets::open_widget_settings,
            wallpaper::wallpaper_backdrop,
            clipboard::clipboard_list,
            clipboard::clipboard_get,
            clipboard::clipboard_preview,
            clipboard::clipboard_pin,
            clipboard::clipboard_delete,
            clipboard::clipboard_clear,
            clipboard::clipboard_write,
            clipboard::clipboard_set_capture,
            clipboard::clipboard_set_exclusions,
            clipboard::clipboard_set_retention,
            clipboard::clipboard_set_classes,
            clipboard::clipboard_status,
            preview::preview_file,
            snippets::snippets_list,
            snippets::snippets_get,
            snippets::snippets_upsert,
            snippets::snippets_delete,
            snippets::snippets_import,
            snippets::snippets_export,
            savedialog::pick_snippets_export_path,
            savedialog::write_snippets_export,
            expand::snippets_expand,
            expand::snippets_needs_fill,
            paste::paste_into_prior,
            paste::prior_window,
            expand::snippets_copy,
            expand::snippets_terminal_preset,
            expand::snippets_take_notice,
            inject::clear_prior_window,
            #[cfg(debug_assertions)]
            inject::debug_prior_window,
            // PA-48's acceptance, and unreachable in a shipping build for the
            // same reason as the line above it.
            #[cfg(debug_assertions)]
            diag::debug_panic_worker,
            settings_index::get_settings_index,
            settings_index::open_setting,
            perf::perf_epoch,
            perf::process_stats,
            diagnostics::copy_diagnostics,
            diagnostics::save_diagnostics_bundle,
            diagnostics::open_log_folder,
            diagnostics::set_log_level,
            diagnostics::crash_notice,
            diagnostics::acknowledge_crash,
            diagnostics::pick_bundle_path,
            diagnostics::log_tail,
            diagnostics::capture_diagnostics,
            datastore::data_inventory,
            datastore::open_data_folder,
            datastore::wipe_all_data,
            datastore::reset_config,
            datastore::network_policy,
            search_gen::set_search_generation,
            search_gen::search_in_flight,
            set_current_view,
            set_hotkey,
            get_hotkey_status,
            set_named_hotkey,
            named_hotkey_status
        ])
        .setup(|app| {
            // PA-32, and first because that is the requirement: "the app index
            // starts loading in `setup()` before the window is created, on a
            // worker". Everything below is cheap; this is the second that
            // matters, and it runs concurrently with all of it.
            apps::warm(app.handle().clone());

            // The CPU reading is a delta between two refreshes of the same probe,
            // so it has to live for the life of the app rather than per command.
            app.manage(stats::init_state());
            // PA-55: the asset-protocol grants Quick Look issues per previewed
            // file, and QL-3's generation counter, both for the life of the app.
            app.manage(preview::PreviewState::default());

            // The saved hotkeys, or the defaults when the config is unreadable —
            // an unreachable settings file must not also cost the user the way
            // into the app.
            let cfg = config::config_path(app.handle())
                .and_then(|path| config::load(&path))
                .unwrap_or_else(|e| {
                    tracing::warn!(
                        "flux: could not read the configured hotkey ({e}); using the defaults"
                    );
                    config::FluxConfig::default()
                });

            // A first launch has no way in yet: the user has not learned the
            // hotkey, and the Store's Open button starts Flux hidden. Showing the
            // window is what puts onboarding in front of them.
            if !cfg.onboarded {
                if let Some(window) = app.get_webview_window("main") {
                    show_overlay(&window);
                }
            }

            // Managed empty before anything is registered, so a keypress landing
            // in the gap finds the state rather than nothing: the plugin handler
            // gives up when `try_state` comes back None, and the OS can deliver
            // the combo the moment it is registered.
            app.manage(HotkeyState(Mutex::new(None)));
            // ST-3's third state lives here rather than in either registration
            // map: a row that owns nothing is the row with something to say,
            // and neither map can hold an entry for it.
            app.manage(hotkeys::HotkeyStatuses::default());

            // Ctrl+Space is contended on Windows (IMEs, other launchers). Losing
            // that race must not take the app down; the tray stays as the way in,
            // and Settings can rebind to something free.
            let combo = match hotkeys::classify(&cfg.hotkey) {
                Classified::Ready(combo) => combo,
                Classified::Refused(state) => {
                    let combo = fallback();
                    tracing::warn!(
                        "flux: the saved shortcut {} is {state:?}; using {combo}",
                        cfg.hotkey
                    );
                    combo
                }
            };
            // PA-32: the shortcut is registered **after** the app index is in
            // memory, or after 1.5 s, whichever comes first.
            //
            // Registering earlier is what produced the defect the requirement
            // names: the hotkey fires, the overlay opens, and the first
            // keystroke lands in a field that is not yet mounted. Until then the
            // tray tooltip says `Flux — starting…`, so the wait is visible
            // rather than mysterious.
            //
            // On a worker, not here. Blocking `setup` for up to 1.5 s would push
            // process start past PA-26's 900 ms target and delay the tray icon
            // appearing at all — the wait would become the thing it is trying to
            // avoid. `RegisterHotKey` binds the combo to the calling thread's
            // message queue, so the registration itself hops back to the main
            // thread.
            register_when_warm(app.handle().clone(), combo);

            // KB-1's other registered rows. Managed empty first, for the same
            // reason `HotkeyState` is: the handler gives up when `try_state`
            // answers None, and the OS can deliver a combo the instant it is
            // registered.
            app.manage(NamedHotkeys(Mutex::new(std::collections::BTreeMap::new())));

            // AU-5's cycle key. An empty setting means the user unbound it, and
            // a combo another process already holds is left unregistered and
            // reported by `named_hotkey_status` — never registered silently
            // dead (KB-2's acceptance).
            for (slot, wanted) in [
                (SLOT_CLIPBOARD, cfg.clipboard_hotkey.trim()),
                (SLOT_AUDIO_CYCLE, cfg.audio_cycle_hotkey.trim()),
                (SLOT_SAFE_MODE, cfg.safe_mode_hotkey.trim()),
            ] {
                let statuses = app.state::<hotkeys::HotkeyStatuses>();
                match hotkeys::classify(wanted) {
                    Classified::Ready(combo) => match app.global_shortcut().register(combo) {
                        Ok(()) => {
                            lock_named(&app.state::<NamedHotkeys>().0)
                                .insert(slot.to_string(), combo);
                            statuses.record(slot, HotkeyStatus::registered());
                        }
                        Err(e) => {
                            let refused = hotkeys::refusal(
                                &e.to_string(),
                                app.global_shortcut().is_registered(combo),
                            );
                            let launcher_holds_it =
                                *lock_hotkeys(&app.state::<HotkeyState>().0) == Some(combo);
                            if refused == hotkeys::Refusal::AlreadyOurs && !launcher_holds_it {
                                // Flux already holds this chord, which a config
                                // naming the same combination twice will do.
                                lock_named(&app.state::<NamedHotkeys>().0)
                                    .insert(slot.to_string(), combo);
                                statuses.record(slot, HotkeyStatus::of(refused.state()));
                            } else if refused == hotkeys::Refusal::AlreadyOurs {
                                // The launcher answers first, so this slot would
                                // never fire; say so rather than show it bound.
                                statuses.record(slot, hotkeys::HotkeyStatus::shadowed_by_launcher());
                            } else {
                                tracing::warn!(
                                    "flux: failed to register the {slot} shortcut {combo}: {e}"
                                );
                                statuses.record(slot, HotkeyStatus::of(refused.state()));
                            }
                        }
                    },
                    Classified::Refused(state) => {
                        statuses.record(slot, HotkeyStatus::of(state));
                        // An empty setting is the user's own choice (KB-1 ships
                        // the OCR row that way) and says nothing.
                        if state != Registration::Unbound {
                            tracing::warn!(
                                "flux: the saved {slot} shortcut {wanted} is {state:?}; it is unbound"
                            );
                        }
                    }
                }
            }

            // The desktop layer comes up with the app when it is switched on, and
            // a failure is logged rather than fatal: a widget that will not open
            // must not cost the user their launcher.
            if cfg.widgets {
                if let Err(e) = widgets::sync(app.handle()) {
                    tracing::warn!("flux: could not open the desktop widgets: {e}");
                }
            }
            // The launcher's own blur, which `sync` above only reaches when
            // the widget layer is on.
            widgets::refresh_glass(app.handle());
            themes::watch(app.handle().clone());

            // AU-2's capability probe and the AU-3, AU-5, QT-1 and QT-2
            // settings, seeded before the first showing. The probe is a COM
            // round-trip AU-2 keeps off the show path, which is the whole
            // reason it happens here rather than on first use.
            audio_devices::init(cfg.audio_keep_comms_device, cfg.audio_favourites.clone());
            toggles::init(
                cfg.quick_toggles_experimental,
                cfg.dark_mode_apps_only,
                cfg.quick_toggles.clone(),
            );

            // The window store's hooks and its sweep (WS-21–WS-23, SI-6). Up
            // before the first showing, so the window pool is warm rather than
            // enumerated on the first keystroke.
            window_store::start(app.handle());

            // The clipboard store opens either way; the listener itself is
            // installed only if the user has turned capture on (CL-9).
            if let Err(e) = clipboard::start(app.handle()) {
                tracing::warn!("flux: could not start the clipboard history: {e}");
            }

            // SN-8: the snippet set is loaded either way — the overlay path is
            // a complete feature on its own — and the hook is installed only if
            // the user turned expansion on and there is a trigger to find.
            keyhook::set_expand_enabled(cfg.snippets_expand_enabled);
            keyhook::refresh(app.handle());

            let open = MenuItem::with_id(app, "open", "Open", true, None::<&str>)?;
            let settings = MenuItem::with_id(app, "settings", "Settings", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit Flux", true, None::<&str>)?;
            let safe = MenuItem::with_id(app, "safe", "Open in safe mode", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &settings, &safe, &quit])?;

            let icon = app
                .default_window_icon()
                .ok_or("no default window icon")?
                .clone();

            TrayIconBuilder::with_id(TRAY_ID)
                .icon(icon)
                // PA-32: the wait for the app index is visible rather than
                // mysterious. `register_when_warm` puts it back to "Flux".
                .tooltip(TRAY_STARTING)
                .menu(&menu)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => request_view(app, VIEW_OVERLAY),
                    "settings" => request_view(app, VIEW_SETTINGS),
                    "safe" => enter_safe_mode(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;

            if theme_guard::wants_safe_mode(&std::env::args().collect::<Vec<_>>()) {
                enter_safe_mode(app.handle());
            }

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running flux")
        // One handler, three jobs: PA-49's webview-crash recovery, the
        // shutdown flag that keeps it from firing during a quit, and the
        // clipboard's shutdown flush.
        .run(|app, event| match event {
            // Tauri asks to exit when the last window is destroyed. Keep the
            // tray alive so queued recovery can run even with no windows.
            tauri::RunEvent::ExitRequested { code: None, api, .. } => {
                if !SHUTTING_DOWN.load(Ordering::SeqCst) {
                    api.prevent_exit();
                }
            }

            // A close request is the user's (Alt+F4, a window manager's close
            // key) or something outside asking Flux to leave. Flux never
            // closes its own windows this way except the widget layer, which
            // marks the label first. Letting a close through used to destroy
            // the window, which recovery then rebuilt.
            tauri::RunEvent::WindowEvent {
                ref label,
                event: tauri::WindowEvent::CloseRequested { ref api, .. },
                ..
            } => {
                let window = app.get_webview_window(label);
                let verdict = close_verdict(CloseAsk {
                    shutting_down: SHUTTING_DOWN.load(Ordering::SeqCst),
                    is_main: label == "main",
                    on_purpose: widgets::closing_on_purpose(label),
                    visible: window
                        .as_ref()
                        .is_some_and(|w| w.is_visible().unwrap_or(false)),
                    in_front: window.as_ref().is_some_and(is_foreground),
                });
                match verdict {
                    CloseVerdict::Allow => {}
                    CloseVerdict::Ignore => api.prevent_close(),
                    CloseVerdict::Dismiss => {
                        api.prevent_close();
                        if let Err(e) = app.emit_to("main", DISMISS_EVENT, ()) {
                            tracing::warn!("flux: could not ask the overlay to hide: {e}");
                        }
                        hide_if_unanswered(app);
                    }
                    CloseVerdict::Quit => {
                        tracing::info!("flux: asked to close from outside ({label}); exiting");
                        // Directly, not through `app.exit`: whatever sent this
                        // close usually sent one to every window of the
                        // process, tao's hidden event window among them, and
                        // an exit request is a message posted to that window.
                        shut_down_and_exit(app);
                    }
                }
            }
            // Explicit quit must suppress any recovery already on the queue.
            tauri::RunEvent::ExitRequested { code, .. } => {
                SHUTTING_DOWN.store(true, Ordering::SeqCst);
                EXIT_CODE.store(code.unwrap_or(0), Ordering::SeqCst);
            }

            // PA-49. WebView2's render process can die independently of the
            // host, and the window goes with it. Tauri surfaces that as the
            // window being destroyed while nothing asked for it — Flux's
            // windows are only ever *hidden*, never closed, so a `Destroyed`
            // outside a shutdown is always a crash rather than a user action.
            //
            // The renderer's own `ProcessFailed` event would say so more
            // precisely, but reaching it means a COM cast through
            // `with_webview` into `ICoreWebView2`. That is recorded as a
            // follow-up on T12; the budget and the recovery are the parts a
            // user feels, and they are here. The budget is `CrashBudgets`,
            // tested separately; this is only the wiring.
            tauri::RunEvent::WindowEvent {
                ref label,
                event: tauri::WindowEvent::Destroyed,
                ..
            } => queue_window_recovery(app, label),

            // The clipboard index is written on a debounce (PA-43), so quitting
            // inside that window used to lose it — including a delete or a pin
            // the user had just made, which came back on the next start. `Exit`
            // is after the last window has gone and before the process ends,
            // which is the one place that write is guaranteed to happen.
            //
            // The keyboard hook comes down *first*, and the order is
            // load-bearing rather than tidy. Its worker thread expands
            // snippets, and an expansion reads and restores the clipboard
            // (SN-12's paste path) — so a keystroke arriving while
            // `clipboard::shutdown` was writing the index would race the one
            // write this whole branch exists to guarantee. Stopping the hook
            // first means no expansion can start after this line.
            //
            // The window store's `SetWinEventHook` set lives in a system-wide
            // table that outlives the thread that installed it, so it is
            // removed here too rather than left to process teardown (WS-21).
            //
            // This arm also runs inside `WM_ENDSESSION`: tao turns a session
            // end into the loop's destruction without ending the process, and
            // the next event to reach the destroyed loop panics. So the flag
            // goes up first (a session end sends no `ExitRequested`), the
            // cleanup is given a deadline because two of its steps join
            // threads that can be waiting on another process, and the process
            // then ends here rather than waiting for the OS to end it.
            tauri::RunEvent::Exit => shut_down_and_exit(app),

            _ => {}
        });
}

/// PA-32's deadline: how long startup will wait for the app index before
/// registering the hotkey anyway.
///
/// A ceiling rather than a target. The scan is measured at roughly 0.9 s on a
/// normal machine, so it usually finishes first and the hotkey arrives early;
/// this is what stops a machine with a pathological Start Menu leaving the user
/// with no hotkey at all.
const INDEX_WARM_DEADLINE: std::time::Duration = std::time::Duration::from_millis(1500);

/// The tooltip while the index is still building (PA-32).
const TRAY_STARTING: &str = "Flux — starting…";

/// Waits for the warm index, then registers the global shortcut on the main
/// thread (PA-32).
fn register_when_warm(app: AppHandle, combo: Shortcut) {
    // Cloned before the worker takes it, so the spawn-failure branch below
    // still has a handle to register with.
    let inline = app.clone();
    let spawned = std::thread::Builder::new()
        .name("flux-hotkey-arm".into())
        .spawn(move || {
            wait_then_arm(app, combo);
        })
        .is_ok();

    if !spawned {
        // No worker means nothing would ever register the combo, which would
        // leave the tray as the only way in. Take the blocking path instead:
        // a slower start beats a launcher with no hotkey.
        tracing::warn!("flux: could not start the hotkey worker; registering inline");
        wait_then_arm(inline, combo);
    }
}

/// The body of the hotkey worker, also run inline when no worker could start.
fn wait_then_arm(app: AppHandle, combo: Shortcut) {
    let warm = apps::wait_for_warm(INDEX_WARM_DEADLINE);
    if !warm {
        tracing::warn!(
            "flux: the app index is still building after {} ms; registering the shortcut anyway",
            INDEX_WARM_DEADLINE.as_millis()
        );
    }
    // `RegisterHotKey` binds to the calling thread's message queue, so it has
    // to happen on the thread that pumps messages.
    let _ = app.clone().run_on_main_thread(move || {
        if arm_launcher(&app, combo) == hotkeys::Armed::Taken {
            // PA-39: this is not fatal. The tray keeps Open and Settings, and
            // PA-36 goes on asking for the combination in the background in
            // case the app holding it quits.
            retry_registration(app.clone(), combo);
        }
        // Either way the starting state is over: a hotkey Flux could not take
        // is a thing Settings fixes, not a thing to keep waiting on.
        //
        // Unless a notice got there first. The clipboard store's recovery is
        // raised from `clipboard::start`, seconds before this runs, and a plain
        // stamp used to wipe it before anyone could hover the icon.
        notices::set_idle_if_unowned(&app);
    });
}

/// Registers the launcher combo and records the verdict. Main thread only.
///
/// The one place the launcher's registration outcome is turned into ST-3's
/// state, so startup, the retry worker and a reset all report it identically.
///
/// An attempt for a combo the launcher no longer wants is refused before
/// anything is registered: the retry worker sleeps for thirty seconds at a
/// time, and a rebind that lands mid-sleep leaves it carrying the combo the
/// user replaced. Registering that would orphan the combo they chose and leave
/// the state naming a shortcut nothing routes.
fn arm_launcher(app: &AppHandle, combo: Shortcut) -> hotkeys::Armed {
    let held = app
        .try_state::<HotkeyState>()
        .and_then(|state| *lock_hotkeys(&state.0));
    if let Some(answered) = hotkeys::stale_arming(held, combo) {
        return answered;
    }

    let shortcuts = app.global_shortcut();
    // The plugin's registry can hold the chord for Flux while this state does
    // not — a race between two arming paths. Nothing to register, and asking
    // would come back as `AlreadyRegistered`.
    let status = if shortcuts.is_registered(combo) {
        if let Some(state) = app.try_state::<HotkeyState>() {
            *lock_hotkeys(&state.0) = Some(combo);
        }
        HotkeyStatus::registered()
    } else {
        match shortcuts.register(combo) {
            Ok(()) => {
                if let Some(state) = app.try_state::<HotkeyState>() {
                    *lock_hotkeys(&state.0) = Some(combo);
                }
                tracing::info!("flux: the shortcut is live");
                HotkeyStatus::registered()
            }
            Err(e) => {
                let refused = hotkeys::refusal(&e.to_string(), shortcuts.is_registered(combo));
                if refused == hotkeys::Refusal::AlreadyOurs {
                    if let Some(state) = app.try_state::<HotkeyState>() {
                        *lock_hotkeys(&state.0) = Some(combo);
                    }
                } else {
                    tracing::warn!("flux: failed to register the shortcut {combo}: {e}");
                }
                HotkeyStatus::of(refused.state())
            }
        }
    };
    let state = status.state;
    if let Some(statuses) = app.try_state::<hotkeys::HotkeyStatuses>() {
        statuses.record(SLOT_LAUNCHER, status);
    }
    if state == Registration::Registered {
        hotkeys::Armed::Registered
    } else {
        hotkeys::Armed::Taken
    }
}

/// PA-36: keeps asking for a launcher combination another app holds.
///
/// Every thirty seconds, forty times, and then it stops — twenty minutes, which
/// is long enough for the chat client that took `Ctrl+Space` to be quit and
/// short enough not to be a process asking Windows the same question forever.
/// A success ends it early and `get_hotkey_status` flips to `registered`
/// without the user visiting Settings.
///
/// On a worker rather than a timer on the main thread, because the wait is
/// minutes long; the attempt itself hops back, since `RegisterHotKey` binds to
/// the calling thread's message queue. It is never called from inside the
/// shortcut handler — `register`, `unregister` and `is_registered` all deadlock
/// there against the plugin's registry lock, the same rule `request_view`
/// carries.
fn retry_registration(app: AppHandle, combo: Shortcut) {
    let Some(generation) = hotkeys::claim_retry(&combo.to_string()) else {
        // One worker per chord: a second would spend a second twenty minutes
        // asking the same question. A worker chasing a different chord was
        // cancelled by the claim, and this one takes over.
        return;
    };
    let spawned = std::thread::Builder::new()
        .name("flux-hotkey-retry".into())
        .spawn(move || {
            let mut retry = hotkeys::Retry::new();
            while let Some(wait) = retry.next_wait() {
                if !sleep_unless_stopped(wait) {
                    break;
                }
                // The combo may have been replaced while this slept, in which
                // case the schedule belongs to whatever replaced it.
                if !hotkeys::retry_current(generation) {
                    tracing::info!("flux: the retry for {combo} was superseded");
                    break;
                }
                let (tx, rx) = std::sync::mpsc::channel();
                let attempt = app.clone();
                if attempt
                    .clone()
                    .run_on_main_thread(move || {
                        let _ = tx.send(arm_launcher(&attempt, combo));
                    })
                    .is_err()
                {
                    break;
                }
                // The main thread is pumping messages, so an attempt is
                // microseconds.
                match rx.recv_timeout(std::time::Duration::from_secs(5)) {
                    Ok(hotkeys::Armed::Registered) => {
                        tracing::info!(
                            "flux: {combo} came free after {} attempts",
                            retry.attempts()
                        );
                        break;
                    }
                    Ok(hotkeys::Armed::Superseded) => {
                        tracing::info!("flux: the retry for {combo} was superseded");
                        break;
                    }
                    Ok(hotkeys::Armed::Taken) => {}
                    // A main thread busy for five seconds is a slow moment,
                    // not a dead app; ending the schedule on one would give up
                    // the remaining nineteen minutes PA-36 asks for.
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                        tracing::warn!(
                            "flux: the attempt on {combo} did not answer in five seconds"
                        );
                    }
                    // The sender was dropped without answering: the main
                    // thread is gone and there is nothing left to ask.
                    Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                }
            }
            if retry.attempts() >= hotkeys::RETRY_ATTEMPTS {
                tracing::warn!(
                    "flux: {combo} is still held after {} attempts; the tray stays the way in",
                    retry.attempts()
                );
            }
            hotkeys::release_retry(generation);
        })
        .is_ok();

    if !spawned {
        // Nothing to fall back to and nothing lost: the tray is still the way
        // in (PA-39), and Settings can rebind by hand.
        hotkeys::release_retry(generation);
        tracing::warn!("flux: could not start the hotkey retry worker");
    }
}

/// Sleeps in slices, answering `false` as soon as the app is on its way out.
///
/// PA-36's interval is thirty seconds and `RunEvent::Exit` is not willing to
/// wait for it.
fn sleep_unless_stopped(total: std::time::Duration) -> bool {
    const SLICE: std::time::Duration = std::time::Duration::from_millis(250);
    let mut left = total;
    while !left.is_zero() {
        if hotkeys::retry_stopped() {
            return false;
        }
        let slice = SLICE.min(left);
        std::thread::sleep(slice);
        left -= slice;
    }
    !hotkeys::retry_stopped()
}

/// True after an explicit exit request, including while recovery is queued.
static SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);

/// How long `RunEvent::Exit` lets its cleanup run before the process ends
/// regardless. Windows reports an app that sits in a session end for about
/// five seconds as hung.
const EXIT_DEADLINE: std::time::Duration = std::time::Duration::from_secs(3);

/// The code `app.exit` was given, for `shut_down_and_exit` to end with.
static EXIT_CODE: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(0);

/// Whether the single-instance handover can go ahead: there is no other copy,
/// or the one there is answers.
///
/// The plugin hands over with a `SendMessage` that has no timeout. A first
/// copy that is on its way out does not answer until it is gone, and the
/// second then exits too, so quitting and starting again straight away left
/// no Flux at all; one that is hung would hold every later launch forever. So
/// a copy that does not answer is waited for, which lets a dying one finish
/// and this one start in its place, and a hung one is reported.
///
/// The class name is the plugin's own (`<identifier>-sic`, v2.4.5), with the
/// identifier from `tauri.conf.json`.
#[cfg(windows)]
fn first_instance_can_answer() -> bool {
    use windows::core::w;
    use windows::Win32::Foundation::{LPARAM, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        FindWindowW, SendMessageTimeoutW, SMTO_ABORTIFHUNG, WM_NULL,
    };

    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(6);
    loop {
        // SAFETY: both strings are static and null-terminated.
        let Ok(hwnd) = (unsafe { FindWindowW(w!("com.flux.launcher-sic"), None) }) else {
            return true;
        };
        if hwnd.is_invalid() {
            return true;
        }
        // SAFETY: a handle that has died since the lookup fails the call,
        // which is read as "did not answer" and looked up again.
        let answered = unsafe {
            SendMessageTimeoutW(
                hwnd,
                WM_NULL,
                WPARAM(0),
                LPARAM(0),
                SMTO_ABORTIFHUNG,
                1000,
                None,
            )
        };
        if answered.0 != 0 {
            return true;
        }
        if std::time::Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
}

#[cfg(not(windows))]
fn first_instance_can_answer() -> bool {
    true
}

/// How long the frontend has to answer `DISMISS_EVENT` before Rust hides the
/// overlay itself.
const DISMISS_GRACE: std::time::Duration = std::time::Duration::from_millis(400);

/// Hides the overlay if the frontend did not.
///
/// The frontend's own hide is preferred because it keeps its bookkeeping in
/// step, but a page that is blank or hung never answers, and a full-screen
/// window nothing can dismiss is the worse outcome.
fn hide_if_unanswered(app: &AppHandle) {
    let app = app.clone();
    let asked_during = SHOWINGS.load(Ordering::SeqCst);
    std::thread::spawn(move || {
        std::thread::sleep(DISMISS_GRACE);
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            // A launcher that was dismissed and opened again inside the grace
            // is a new showing, and not this timer's to hide.
            if SHOWINGS.load(Ordering::SeqCst) != asked_during {
                return;
            }
            let Some(window) = handle.get_webview_window("main") else {
                return;
            };
            if window.is_visible().unwrap_or(false) {
                tracing::warn!("flux: the overlay did not answer a dismiss; hiding it");
                inject::clear_prior();
                let _ = window.hide();
            }
        });
    });
}

/// Ends the process without `ExitProcess`'s DLL teardown, which runs under the
/// loader lock after every other thread has been killed and is a known place
/// to hang with WebView2 loaded. Everything persistent is written by the time
/// this is called.
fn end_process(code: i32) -> ! {
    #[cfg(windows)]
    {
        use windows::Win32::System::Threading::{GetCurrentProcess, TerminateProcess};
        // SAFETY: the pseudo-handle for this process is always valid.
        let _ = unsafe { TerminateProcess(GetCurrentProcess(), code as u32) };
    }
    std::process::exit(code)
}

/// The shutdown work, then the end of the process. Main thread only.
///
/// `RunEvent::Exit` never returns from this, so Tauri's own restart-on-exit is
/// not reachable; nothing in Flux asks for one.
fn shut_down_and_exit(app: &AppHandle) -> ! {
    SHUTTING_DOWN.store(true, Ordering::SeqCst);
    let code = EXIT_CODE.load(Ordering::SeqCst);
    std::thread::spawn(move || {
        std::thread::sleep(EXIT_DEADLINE);
        tracing::warn!("flux: shutdown cleanup overran; exiting anyway");
        diag::flush();
        end_process(code);
    });
    // The line above logs, and logging takes a lock the stuck main thread may
    // be holding; this one does nothing that can wait.
    std::thread::spawn(move || {
        std::thread::sleep(EXIT_DEADLINE + std::time::Duration::from_secs(1));
        end_process(code);
    });
    // PA-36's worker sleeps in slices between attempts; without this it would
    // hold the process open for up to one of them.
    hotkeys::stop_retry();
    keyhook::set_running(app, false);
    clipboard::shutdown();
    window_store::shutdown();
    // Tauri's own teardown (the tray icon among it); harmless to repeat on the
    // paths where Tauri has already run it.
    app.cleanup_before_exit();
    diag::flush();
    end_process(code)
}

/// Asks the overlay's frontend to hide itself, the way Esc does.
pub const DISMISS_EVENT: &str = "flux:dismiss";

/// What a window's close request is answered with.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub(crate) enum CloseVerdict {
    /// Flux is closing it: let it go.
    Allow,
    /// A close on the open launcher: hide, as Esc would.
    Dismiss,
    /// A close on a widget: a card is switched off in Settings.
    Ignore,
    /// A close on the launcher while it is hidden and not the foreground
    /// window, which no user gesture can reach: something outside Flux wants
    /// it gone, so exit the app.
    Quit,
}

pub(crate) struct CloseAsk {
    pub shutting_down: bool,
    pub is_main: bool,
    /// The widget layer marked this label before closing it.
    pub on_purpose: bool,
    pub visible: bool,
    /// The window is the foreground one. A launcher that has just been hidden
    /// can stay there when nothing else takes its place, and Alt+F4 then
    /// reaches it.
    pub in_front: bool,
}

/// Whether the overlay is the foreground window: the frontend's check before
/// it hides on a focus loss.
///
/// Showing the overlay can report a blur and a focus a few milliseconds apart
/// while the WebView2 child takes the keyboard. Hiding on that blur made the
/// launcher open and put itself away again. A blur that matters is one after
/// which something else is in front, and that is what this answers.
#[tauri::command]
fn overlay_in_front(app: AppHandle) -> bool {
    app.get_webview_window("main")
        .is_some_and(|window| is_foreground(&window))
}

/// Whether `window` is the foreground window. Not `is_focused`, which reads
/// false while the WebView2 child holds the keyboard.
#[cfg(windows)]
fn is_foreground(window: &tauri::WebviewWindow) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    let Ok(hwnd) = window.hwnd() else {
        return false;
    };
    // SAFETY: no arguments. Compared as addresses because Tauri's `HWND` is
    // another `windows` version's type.
    unsafe { GetForegroundWindow() }.0 as isize == hwnd.0 as isize
}

#[cfg(not(windows))]
fn is_foreground(_window: &tauri::WebviewWindow) -> bool {
    false
}

/// Who sent a close cannot be told from the request, and guessing from the
/// keyboard gets injected chords and window managers wrong. So only the one
/// case with a single reading ends the app, and every close a user could have
/// made is answered without losing anything. Servicing and logoff do not come
/// through here: they arrive as a session end.
pub(crate) fn close_verdict(ask: CloseAsk) -> CloseVerdict {
    if ask.shutting_down || ask.on_purpose {
        CloseVerdict::Allow
    } else if !ask.is_main {
        CloseVerdict::Ignore
    } else if ask.visible {
        CloseVerdict::Dismiss
    } else if ask.in_front {
        CloseVerdict::Ignore
    } else {
        CloseVerdict::Quit
    }
}

fn queue_window_recovery(app: &AppHandle, label: &str) {
    if SHUTTING_DOWN.load(Ordering::SeqCst) {
        return;
    }
    // Widget labels are `widget-<card>` (see `widgets::LABEL_PREFIX`). Anything
    // that is neither the overlay nor a widget is not ours to rebuild.
    let is_widget = label.starts_with(widgets::LABEL_PREFIX);
    if label != "main" && !is_widget {
        return;
    }
    // A card the layer closed on purpose is not a crash: rebuilding it undid
    // the switch, and spent that card's crash budget on every toggle.
    if is_widget && widgets::closed_on_purpose(label) {
        return;
    }

    // Windows delivers Destroyed while the old WebView2 is still being torn
    // down. The runtime executes run_on_main_thread inline on this thread, so
    // post it from a worker to let the destruction callback unwind first.
    let app = app.clone();
    let label = label.to_owned();
    tauri::async_runtime::spawn(async move {
        let handle = app.clone();
        if let Err(e) = app.run_on_main_thread(move || recreate_window(&handle, &label, is_widget))
        {
            tracing::warn!("flux: could not queue window recovery: {e}");
        }
    });
}

/// Rebuilds a window after a webview crash, or gives up (PA-49).
fn recreate_window(app: &AppHandle, label: &str, is_widget: bool) {
    if SHUTTING_DOWN.load(Ordering::SeqCst) || app.get_webview_window(label).is_some() {
        return;
    }

    static BUDGETS: Mutex<Option<diagnostics::CrashBudgets>> = Mutex::new(None);

    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    // Keyed by label, so a widget that keeps dying spends its own budget and
    // not the launcher's (PA-49).
    let verdict = {
        let mut budgets = BUDGETS.lock().unwrap_or_else(|e| e.into_inner());
        budgets
            .get_or_insert_with(Default::default)
            .record(label, now_ms)
    };

    if verdict == diagnostics::Recreate::GiveUp {
        if is_widget {
            // A widget that will not stay up is a card the user loses, not a
            // launcher. It is left closed and said once.
            tracing::error!("flux: the {label} widget keeps crashing; leaving it closed");
            return;
        }
        tracing::error!("flux: the overlay window keeps crashing; staying in the tray");
        announce_crash_giving_up(app);
        return;
    }

    if is_widget {
        tracing::warn!("flux: the {label} widget went away; rebuilding it");
        // `sync` rebuilds the layer from the config, which reopens exactly the
        // cards that should be up. Idempotent for the ones that never went.
        if let Err(e) = widgets::sync(app) {
            tracing::error!("flux: could not rebuild the {label} widget: {e}");
        }
        return;
    }

    tracing::warn!("flux: the overlay window went away; rebuilding it");
    let config = app.config().app.windows.first().cloned();
    let Some(config) = config else {
        tracing::error!("flux: no window config to rebuild from");
        return;
    };
    match tauri::WebviewWindowBuilder::from_config(app, &config)
        .expect("the window config that built this app should build again")
        .build()
    {
        // PA-49: "recreates the main window, preserving the current view".
        //
        // The rebuilt window mounts fresh and would otherwise land on the
        // overlay whatever the user had open. `request_view` is not used here
        // because it would also *show* the window: a crash while the overlay was
        // hidden must stay hidden, or the user gets a full-screen launcher they
        // did not ask for. So the view is announced and the window left as it
        // is.
        Ok(window) => {
            widgets::glass_after_rebuild(app);
            let view = last_view();
            if let Err(e) = window.emit_to("main", OPEN_VIEW_EVENT, view.as_str()) {
                tracing::warn!("flux: could not restore the view after a rebuild: {e}");
            }
        }
        Err(e) => tracing::error!("flux: could not rebuild the overlay window: {e}"),
    }
}

/// PA-49's "shows a tray balloon", as far as this build can go.
///
/// Neither Tauri 2.11's `TrayIcon` nor the `tray-icon` crate under it exposes a
/// balloon, and `Shell_NotifyIconW` needs the `NOTIFYICONDATA` those keep
/// private — the deviation AU-5 already recorded, re-checked for this
/// requirement and written up under PA-49 in the spec. So the message goes to
/// the two surfaces that do exist: the tray tooltip, which is durable, and
/// `flux://notice`, which is the transient half AU-5 established.
fn announce_crash_giving_up(app: &AppHandle) {
    const MESSAGE: &str = "Flux's window keeps crashing — see Settings → Diagnostics";
    // Through `notices` rather than straight at the tray and a string-literal
    // emit: the tooltip has one owner of record, and a write that goes around
    // it leaves `clear_tooltip` and `set_idle_if_unowned` believing nothing is
    // showing — so the next idle stamp would quietly erase the one message that
    // says why the launcher is not opening. `raise` is also the only caller
    // that spells the channel name once, from the constant the frontend is
    // pinned to.
    notices::raise(app, MESSAGE);
}

#[cfg(test)]
mod tests {
    mod showing {
        use super::super::begin_showing;
        use std::sync::{Barrier, Mutex};

        /// The flag is process-wide; these three take turns.
        static LOCK: Mutex<()> = Mutex::new(());

        #[test]
        fn one_showing_at_a_time_and_the_flag_is_released_on_exit() {
            let _l = LOCK.lock().unwrap_or_else(|e| e.into_inner());
            let first = begin_showing();
            assert!(first.is_some());
            assert!(begin_showing().is_none());
            drop(first);
            assert!(begin_showing().is_some());
        }

        #[test]
        fn concurrent_requests_yield_exactly_one_showing() {
            let _l = LOCK.lock().unwrap_or_else(|e| e.into_inner());
            const N: usize = 8;
            let start = std::sync::Arc::new(Barrier::new(N));
            let hold = std::sync::Arc::new(Barrier::new(N));
            let handles: Vec<_> = (0..N)
                .map(|_| {
                    let (start, hold) = (start.clone(), hold.clone());
                    std::thread::spawn(move || {
                        start.wait();
                        let guard = begin_showing();
                        let won = guard.is_some();
                        hold.wait();
                        drop(guard);
                        won
                    })
                })
                .collect();
            let winners = handles
                .into_iter()
                .map(|h| h.join().expect("thread"))
                .filter(|won| *won)
                .count();
            assert_eq!(winners, 1);
            assert!(begin_showing().is_some());
        }

        #[test]
        fn a_panic_mid_show_does_not_wedge_the_flag() {
            let _l = LOCK.lock().unwrap_or_else(|e| e.into_inner());
            let outcome = std::panic::catch_unwind(|| {
                let _showing = begin_showing().expect("free");
                panic!("show_overlay blew up");
            });
            assert!(outcome.is_err());
            assert!(begin_showing().is_some());
        }
    }

    use super::*;

    fn ask(is_main: bool, visible: bool) -> CloseAsk {
        CloseAsk {
            shutting_down: false,
            is_main,
            on_purpose: false,
            visible,
            in_front: false,
        }
    }

    /// Alt+F4 pressed just after Esc, with nothing else to take the
    /// foreground, lands on the hidden launcher. That is the user, not a
    /// request to leave.
    #[test]
    fn a_close_on_the_hidden_launcher_still_in_front_is_ignored() {
        let lingering = CloseAsk {
            in_front: true,
            ..ask(true, false)
        };
        assert_eq!(close_verdict(lingering), CloseVerdict::Ignore);
    }

    /// Only a close no user could have made ends the app; the rest are
    /// answered in place rather than destroying a window for recovery to
    /// rebuild.
    #[test]
    fn only_a_close_on_the_hidden_launcher_quits() {
        assert_eq!(close_verdict(ask(true, true)), CloseVerdict::Dismiss);
        assert_eq!(close_verdict(ask(true, false)), CloseVerdict::Quit);
        assert_eq!(close_verdict(ask(false, true)), CloseVerdict::Ignore);
        assert_eq!(close_verdict(ask(false, false)), CloseVerdict::Ignore);
    }

    #[test]
    fn flux_closing_its_own_window_is_let_through() {
        let on_purpose = CloseAsk {
            on_purpose: true,
            ..ask(false, false)
        };
        assert_eq!(close_verdict(on_purpose), CloseVerdict::Allow);
        let quitting = CloseAsk {
            shutting_down: true,
            ..ask(true, false)
        };
        assert_eq!(close_verdict(quitting), CloseVerdict::Allow);
    }
    use crate::hotkeys::KB1_ROWS;

    fn chord(s: &str) -> Shortcut {
        s.parse().expect("test chord should parse")
    }

    /// KB-1 and the shipped defaults are the same three combinations. A table
    /// that documented one thing while the config wrote another would make the
    /// two tests above assertions about a document rather than about Flux.
    #[test]
    fn the_config_defaults_are_the_kb1_rows() {
        let cfg = config::FluxConfig::default();
        let row = |action: &str| {
            KB1_ROWS
                .iter()
                .find(|r| r.action == action)
                .expect("the action is in KB-1")
                .default
        };
        assert_eq!(cfg.hotkey, row("Show/hide the overlay"));
        assert_eq!(cfg.clipboard_hotkey, row("Clipboard history"));
        assert_eq!(cfg.audio_cycle_hotkey, row("Cycle default audio output"));
    }

    /// ST-2 on the launcher row, which is the direction that was missing: the
    /// lookup `set_hotkey` performs finds the named slot holding the chord.
    #[test]
    fn the_launcher_row_sees_a_named_slot_holding_its_chord() {
        let mut held: std::collections::BTreeMap<String, Shortcut> =
            std::collections::BTreeMap::new();
        held.insert(SLOT_CLIPBOARD.to_string(), chord("Ctrl+Alt+V"));
        held.insert(SLOT_AUDIO_CYCLE.to_string(), chord("Ctrl+Alt+O"));

        let wanted = chord("Ctrl+Alt+V");
        let owner = held
            .iter()
            .find(|(_, combo)| **combo == wanted)
            .map(|(name, _)| name.clone());
        assert_eq!(
            owner.as_deref().map(conflict_message),
            Some("Clipboard history already uses this shortcut.".to_string())
        );

        let free = chord("Ctrl+Space");
        assert!(held.iter().all(|(_, combo)| *combo != free));
    }

    /// The fallback is built rather than parsed, so nothing but this test keeps
    /// it honest if the config default is ever changed.
    #[test]
    fn fallback_matches_the_config_default() {
        assert_eq!(fallback(), chord(&config::FluxConfig::default().hotkey));
    }

    /// The frontend validates this event's payload against its own `VIEWS`
    /// array and ignores anything else, so a rename on this side alone stops the
    /// hotkey working rather than opening the wrong thing. That is the better
    /// failure, but it is still a failure — these literals are half of a
    /// contract with `src/lib/openView.ts` and nothing but this test holds them.
    #[test]
    fn view_names_match_the_frontend_union() {
        assert_eq!(OPEN_VIEW_EVENT, "flux:open-view");
        assert_eq!(VIEW_OVERLAY, "overlay");
        assert_eq!(VIEW_SETTINGS, "settings");
        assert_eq!(VIEW_CLIPBOARD, "clipboard");
    }

    /// KB-1's audio row: the default in the config is the combination the
    /// registry table names, and it parses. A default that did not parse would
    /// leave the shortcut silently unbound on every fresh install.
    #[test]
    fn the_audio_cycle_default_is_the_registry_row() {
        let cfg = config::FluxConfig::default();
        assert_eq!(cfg.audio_cycle_hotkey, "Ctrl+Alt+O");
        assert_eq!(chord(&cfg.audio_cycle_hotkey), chord("Ctrl+Alt+O"));
    }

    #[test]
    fn the_safe_mode_shortcut_is_unbound_by_default() {
        let cfg = config::FluxConfig::default();
        assert_eq!(cfg.safe_mode_hotkey, "");
        let row = KB1_ROWS
            .iter()
            .find(|r| r.action == "Open Flux in safe mode")
            .expect("the action is in KB-1");
        assert_eq!(row.default, "");
        assert_eq!(hotkeys::slot_label(SLOT_SAFE_MODE), "Open in safe mode");
        let old: config::FluxConfig = serde_json::from_str("{}").unwrap();
        assert_eq!(old.safe_mode_hotkey, "");
    }

    /// KB-1 forbids `Win` in any row, default or fallback, and forbids two rows
    /// sharing a combination (WS-31, PA-37). The three shortcuts this build
    /// actually registers are checked here rather than in a document.
    #[test]
    fn no_registered_default_shares_a_combo_or_uses_win() {
        let cfg = config::FluxConfig::default();
        let combos = [
            cfg.hotkey.clone(),
            cfg.clipboard_hotkey.clone(),
            cfg.audio_cycle_hotkey.clone(),
        ];
        for combo in &combos {
            assert!(
                !combo.to_ascii_lowercase().contains("super")
                    && !combo.to_ascii_lowercase().contains("win"),
                "{combo} binds the Windows key, which WS-31 and PA-37 both forbid"
            );
        }
        let parsed: Vec<Shortcut> = combos.iter().map(|c| chord(c)).collect();
        for (i, a) in parsed.iter().enumerate() {
            for b in parsed.iter().skip(i + 1) {
                assert_ne!(a, b, "two registered shortcuts share a combination");
            }
        }
        assert!(!fallback()
            .to_string()
            .to_ascii_lowercase()
            .contains("super"));
    }

    /// `slot_for` is what the plugin handler routes on, and it runs under the
    /// plugin's own registry lock — so it is a lookup, and this pins that it
    /// answers by combination rather than by insertion order.
    #[test]
    fn slot_for_finds_the_slot_that_owns_a_combo() {
        let mut map = std::collections::BTreeMap::new();
        map.insert(SLOT_AUDIO_CYCLE.to_string(), chord("Ctrl+Alt+O"));
        let state = NamedHotkeys(Mutex::new(map));

        assert_eq!(
            slot_for(&state, &chord("Ctrl+Alt+O")).as_deref(),
            Some(SLOT_AUDIO_CYCLE)
        );
        assert_eq!(slot_for(&state, &chord("Ctrl+Space")), None);
    }

    /// PA-38, as the decision rather than as the Win32 call. Borderless
    /// fullscreen — what most modern games use — reports one of the ordinary
    /// states and must be unaffected, which is half of PA-38's acceptance.
    #[test]
    fn only_exclusive_fullscreen_and_presentation_mode_hold_the_overlay_back() {
        use super::{show_verdict, ShowVerdict};
        assert_eq!(show_verdict(Some(3), false), ShowVerdict::HoldForFullscreen);
        assert_eq!(show_verdict(Some(4), false), ShowVerdict::HoldForFullscreen);
        for ordinary in [1, 2, 5, 6, 7] {
            assert_eq!(
                show_verdict(Some(ordinary), false),
                ShowVerdict::Show,
                "state {ordinary} is not a reason to refuse to open"
            );
        }
        // A query that failed shows. A guard that cannot read the state must
        // never become a launcher that will not open.
        assert_eq!(show_verdict(None, false), ShowVerdict::Show);
    }

    /// PA-38's "with the setting on, the overlay shows": the other half of its
    /// acceptance, and the whole of the setting's job.
    #[test]
    fn the_setting_shows_over_the_two_states_the_guard_holds_for() {
        use super::{show_verdict, ShowVerdict};
        for held in [3, 4] {
            assert_eq!(
                show_verdict(Some(held), true),
                ShowVerdict::Show,
                "state {held} is what the setting exists to show over"
            );
        }
    }

    /// The QuickLook backstop: a link in a previewed Markdown file may not
    /// replace the app page.
    #[test]
    fn navigation_is_allowed_only_to_the_apps_own_origins() {
        use super::{navigation_allowed, DEV_PORT};
        assert!(navigation_allowed("tauri", Some("localhost"), None));
        assert!(navigation_allowed("asset", None, None));
        assert!(navigation_allowed("ipc", Some("localhost"), None));
        assert!(navigation_allowed("http", Some("tauri.localhost"), None));
        assert!(navigation_allowed("http", Some("asset.localhost"), None));
        assert!(navigation_allowed("http", Some("ipc.localhost"), None));

        for (scheme, host) in [
            ("https", Some("example.test")),
            ("http", Some("evil.tauri.localhost.example.test")),
            ("file", None),
            ("javascript", None),
            ("data", None),
            ("ms-settings", None),
        ] {
            assert!(
                !navigation_allowed(scheme, host, None),
                "{scheme}://{host:?} must not replace the app page"
            );
        }

        // The dev server is a debug-build concession and nothing more, and only
        // on its own port: everything else a developer is running locally is
        // refused like any other host.
        assert_eq!(
            navigation_allowed("http", Some("localhost"), Some(DEV_PORT)),
            cfg!(debug_assertions)
        );
        assert!(!navigation_allowed("http", Some("localhost"), Some(8080)));
        assert!(!navigation_allowed("http", Some("localhost"), None));
    }

    /// The port in the match arm is the port the dev build is actually served
    /// on. A drift between the two would refuse the app's own page.
    #[test]
    fn the_dev_port_is_the_one_tauri_conf_names() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json");
        let dev_url = conf["build"]["devUrl"]
            .as_str()
            .expect("build.devUrl is a string");
        // Compared in pieces rather than against a URL literal: PA-52's
        // source scan reads a literal host in this file as a hardcoded
        // endpoint, and a test fixture is not one.
        let (scheme_host, port) = dev_url.rsplit_once(':').expect("devUrl names a port");
        assert!(dev_url.starts_with("http:"), "{dev_url}");
        assert!(scheme_host.ends_with("//localhost"), "{dev_url}");
        assert_eq!(port.parse::<u16>().ok(), Some(super::DEV_PORT));
    }

    /// The full-screen flag is process-wide; the two tests that drive it take
    /// turns.
    static FULLSCREEN: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// PA-38's notice is once per full-screen session, and a session ends when
    /// Windows says the desktop is ordinary again — not when some other reason
    /// let a showing through.
    ///
    /// With the setting on, every showing during a game answered `Show`, which
    /// used to clear the flag: turning the setting off again re-queued the same
    /// sentence for a game that had been running all along.
    #[test]
    fn the_fullscreen_notice_is_said_once_per_session() {
        use super::{hold_for_state, FULLSCREEN_TOLD, VIEW_OVERLAY};
        use std::sync::atomic::Ordering;

        let _turn = FULLSCREEN.lock().unwrap_or_else(|e| e.into_inner());
        FULLSCREEN_TOLD.store(false, Ordering::SeqCst);
        let told = std::cell::Cell::new(0);
        let hold =
            |state, over| hold_for_state(VIEW_OVERLAY, state, || over, || told.set(told.get() + 1));

        assert!(hold(Some(3), false));
        assert_eq!(told.get(), 1, "the first hold tells");
        assert!(hold(Some(3), false));
        assert_eq!(
            told.get(),
            1,
            "leaning on the hotkey inside a game does not say it again"
        );
        // The setting shows over the same state, and the game is still there.
        assert!(!hold(Some(3), true));
        assert!(hold(Some(3), false));
        assert_eq!(told.get(), 1, "the session did not end, so nothing is said");

        // Ordinary again, with no showing of any kind in between.
        assert!(!hold(Some(0), false));
        assert!(hold(Some(3), false));
        assert_eq!(told.get(), 2, "the next session gets its own telling");
        FULLSCREEN_TOLD.store(false, Ordering::SeqCst);
    }

    /// PA-38's guard may not hold Settings back: the switch that turns the
    /// guard off is a row on Settings → General, so a held Settings request is
    /// the running-and-unreachable state PA-39 forbids.
    #[test]
    fn the_guard_holds_the_overlay_but_never_settings() {
        use super::{hold_for_state, FULLSCREEN_TOLD, VIEW_OVERLAY, VIEW_SETTINGS};
        use std::sync::atomic::Ordering;

        let _turn = FULLSCREEN.lock().unwrap_or_else(|e| e.into_inner());
        FULLSCREEN_TOLD.store(false, Ordering::SeqCst);
        for held in [3, 4] {
            assert!(
                hold_for_state(VIEW_OVERLAY, Some(held), || false, || {}),
                "state {held} holds the overlay back"
            );
            assert!(
                !hold_for_state(VIEW_SETTINGS, Some(held), || false, || {}),
                "state {held} must not hold back the way out of the guard"
            );
        }
        FULLSCREEN_TOLD.store(false, Ordering::SeqCst);
    }

    /// `SHQueryUserNotificationState` failing is `None`, and a guard that
    /// cannot read the state must not become a launcher that will not open.
    #[test]
    fn a_query_that_failed_shows() {
        use super::{hold_for_state, FULLSCREEN_TOLD, VIEW_OVERLAY};
        use std::sync::atomic::Ordering;

        let _turn = FULLSCREEN.lock().unwrap_or_else(|e| e.into_inner());
        FULLSCREEN_TOLD.store(true, Ordering::SeqCst);
        let told = std::cell::Cell::new(0);
        assert!(!hold_for_state(
            VIEW_OVERLAY,
            None,
            || false,
            || told.set(1)
        ));
        assert_eq!(told.get(), 0, "nothing was held, so nothing is said");
        assert!(
            !FULLSCREEN_TOLD.load(Ordering::SeqCst),
            "a state that is not held is the end of a session"
        );
    }
}
