mod actions;
mod apps;
mod audio_devices;
mod clipboard;
mod clipboard_store;
mod config;
mod expand;
mod inject;
mod keyhook;
mod packaged;
mod preview;
mod recent;
mod settings_index;
mod snippets;
mod gpu;
mod media;
mod notes;
mod stats;
mod thumbs;
mod toggles;
mod usage;
mod widgets;
mod window_focus;
mod window_store;
mod windows_list;
// Section 01's platform work, appended rather than filed alphabetically: the
// list above is being edited by several people at once, and a line added at the
// end is a line nobody has to merge.
mod diag;
mod diagnostics;
mod netpolicy;
mod perf;
// The clipboard's caller of `inject`'s shared mechanism (CL-18), and the
// post-hide failure channel every caller of it reports through (FR-4).
mod notices;
mod paste;
mod search_gen;

use std::collections::HashMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, State,
};
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

/// The tray icon's id.
///
/// Named rather than left to the generated default so that code outside `setup`
/// can reach the icon: `audio_devices` puts the new output device in its
/// tooltip after a cycle (AU-5), and `tray_by_id` is the only way there.
pub const TRAY_ID: &str = "flux";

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
pub(crate) struct HotkeyState(Mutex<HashMap<HotkeySlot, Shortcut>>);

/// The global shortcuts Flux registers — KB-1's table, one variant per row that
/// has one.
///
/// A slot rather than a command per shortcut because KB-1 says every one of
/// them is rebindable through the one pipeline, and a second copy of
/// `set_hotkey`'s parse-release-register-or-put-back dance is exactly the thing
/// that ends up subtly different from the first. This is not the orphaned slot
/// enum Mission Control left behind: both of these are live, and adding T11's
/// `AudioCycle` is one variant here plus one arm in the handler.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub(crate) enum HotkeySlot {
    /// Show/hide the overlay. `Ctrl+Space`.
    Launcher,
    /// Straight into clipboard mode. `Ctrl+Alt+V` (CL-15, KB-1).
    Clipboard,
}

impl HotkeySlot {
    /// The view a press asks for.
    fn view(self) -> &'static str {
        match self {
            HotkeySlot::Launcher => VIEW_OVERLAY,
            HotkeySlot::Clipboard => VIEW_CLIPBOARD,
        }
    }

    /// The config field this slot's combo is saved in.
    fn configured(self, cfg: &config::FluxConfig) -> String {
        match self {
            HotkeySlot::Launcher => cfg.hotkey.clone(),
            HotkeySlot::Clipboard => cfg.clipboard_hotkey.clone(),
        }
    }
}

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
fn lock_hotkeys(
    state: &Mutex<HashMap<HotkeySlot, Shortcut>>,
) -> std::sync::MutexGuard<'_, HashMap<HotkeySlot, Shortcut>> {
    state.lock().unwrap_or_else(|e| e.into_inner())
}

/// Which slot, if any, holds this chord.
///
/// A reverse lookup over two entries, so a linear scan is the whole
/// implementation and a second map kept in step with the first would be two
/// things to get wrong.
fn slot_for(held: &HashMap<HotkeySlot, Shortcut>, shortcut: &Shortcut) -> Option<HotkeySlot> {
    held.iter()
        .find(|(_, combo)| *combo == shortcut)
        .map(|(slot, _)| *slot)
}

/// Register a slot's combo, replacing whatever it held (KB-1).
///
/// The one registration path, shared by startup and by `set_hotkey`, so T11's
/// `audio_cycle_hotkey` is a variant rather than a third copy of this dance:
///
/// - The new combo is parsed before the old one is released, so a malformed
///   string costs nothing.
/// - Re-registering the combo already in force is a no-op rather than an
///   unregister/register round trip, which would hand it to whatever else wants
///   it for the width of that gap. "In force" is checked against the plugin as
///   well as this state: after a failed registration at startup the two
///   disagree, and picking the same combo again should be a retry.
/// - A failed registration puts the previous one back, because losing the race
///   for a new combo must not also cost the user the old one.
///
/// Holding nothing for a slot means there is no registration to release and
/// nothing to put back — the combo was lost to another app, so a rebind is a
/// first registration rather than a swap.
///
/// Deliberately not `async`: `RegisterHotKey` binds the combo to the calling
/// thread's message queue, so it has to run on the message-pumping main thread.
fn bind_hotkey<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    held: &mut HashMap<HotkeySlot, Shortcut>,
    slot: HotkeySlot,
    hotkey: &str,
) -> Result<(), String> {
    let shortcut: Shortcut = hotkey
        .parse()
        .map_err(|e| format!("{hotkey} is not a valid shortcut: {e}"))?;

    let shortcuts = app.global_shortcut();
    if held.get(&slot) == Some(&shortcut) && shortcuts.is_registered(shortcut) {
        return Ok(());
    }

    let previous = held.get(&slot).copied();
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
            held.insert(slot, shortcut);
            Ok(())
        }
        Err(e) => {
            held.remove(&slot);
            if let Some(previous) = previous {
                match shortcuts.register(previous) {
                    Ok(()) => {
                        held.insert(slot, previous);
                    }
                    Err(back) => tracing::warn!(
                        "flux: failed to restore {previous} after a failed rebind; the shortcut is dead until it is rebound: {back}"
                    ),
                }
            }
            Err(format!("could not register {hotkey}: {e}"))
        }
    }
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

fn show_overlay<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    // FR-1's record is `request_view`'s, taken before this runs: by the time
    // the window is shown the foreground is Flux, so reading it here would
    // record the overlay and every paste would land in it.
    move_to_cursor_monitor(window);
    if window.show().is_err() {
        return;
    }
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

/// The foreground window right now, as a raw HWND — FR-1's one fact.
///
/// Zero when there is none or when this is not Windows, which
/// `inject::record_prior` treats as "nothing recorded".
#[cfg(windows)]
fn prior_foreground_hwnd() -> isize {
    // SAFETY: no arguments, and a null return is handled as "no window".
    unsafe { windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow().0 as isize }
}

#[cfg(not(windows))]
fn prior_foreground_hwnd() -> isize {
    0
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

/// `request_view`, with SN-10 step 2's "and it is about this snippet".
pub(crate) fn request_view_staged<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    view: &str,
    stage: Option<Stage>,
) {
    // PA-49: every request Rust makes is what a rebuilt window is restored to.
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
        // FR-1: the foreground window is recorded *before* the overlay takes
        // it, because after `show_overlay` the answer is Flux.
        //
        // Section 03's window store keeps a per-hwnd MRU ledger (WS-2), which
        // answers "which window was recently in front" and not FR-1's "which
        // window was in front when *this* showing began" — so this record is
        // its own, and it is one word rather than a second store.
        inject::record_prior(prior_foreground_hwnd());
        show_overlay(&window);
    }
}

/// Rebinds one of KB-1's global shortcuts, live.
///
/// `slot` defaults to the launcher, so the pre-clipboard callers that pass only
/// a combo keep working. The mechanics are `bind_hotkey`'s; what is left here is
/// the lock and the command shape. A failure is reported and the caller reverts
/// the config it was about to write, because a config that names a combo Flux
/// does not hold is a Settings page that lies.
#[tauri::command]
fn set_hotkey(
    app: AppHandle,
    current: State<'_, HotkeyState>,
    hotkey: String,
    slot: Option<HotkeySlot>,
) -> Result<(), String> {
    let mut held = lock_hotkeys(&current.0);
    bind_hotkey(
        &app,
        &mut held,
        slot.unwrap_or(HotkeySlot::Launcher),
        &hotkey,
    )
}

/// Reports whether a slot's shortcut is live, for the note Settings shows
/// beside one that owns nothing.
///
/// Reads the tracked state rather than asking the plugin, because the state is
/// what the handler routes on: a chord the plugin considers registered but this
/// state does not hold is one Flux would ignore anyway.
#[tauri::command]
fn get_hotkey_status(current: State<'_, HotkeyState>, slot: Option<HotkeySlot>) -> bool {
    lock_hotkeys(&current.0).contains_key(&slot.unwrap_or(HotkeySlot::Launcher))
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

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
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
                    let slot = slot_for(&lock_hotkeys(&state.0), shortcut);
                    // A chord Flux does not hold is ignored rather than assumed
                    // to be the launcher's.
                    let Some(slot) = slot else {
                        return;
                    };
                    request_view(app, slot.view());
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            config::get_config,
            config::set_config,
            apps::index_apps,
            apps::launch_app,
            apps::run_program,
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
            packaged::get_app_logo,
            widgets::set_widget_theme,
            widgets::sync_widgets,
            widgets::open_widget_settings,
            clipboard::clipboard_list,
            clipboard::clipboard_get,
            clipboard::clipboard_pin,
            clipboard::clipboard_delete,
            clipboard::clipboard_clear,
            clipboard::clipboard_write,
            clipboard::clipboard_set_capture,
            clipboard::clipboard_set_exclusions,
            clipboard::clipboard_set_retention,
            clipboard::clipboard_status,
            paste::paste_into_prior,
            paste::prior_window,
            preview::preview_file,
            snippets::snippets_list,
            snippets::snippets_get,
            snippets::snippets_upsert,
            snippets::snippets_delete,
            snippets::snippets_import,
            snippets::snippets_export,
            expand::snippets_expand,
            expand::snippets_needs_fill,
            expand::snippets_copy,
            expand::snippets_terminal_preset,
            expand::snippets_take_notice,
            inject::clear_prior_window,
            #[cfg(debug_assertions)]
            inject::debug_prior_window,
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
            search_gen::set_search_generation,
            search_gen::search_in_flight,
            set_current_view,
            set_hotkey,
            get_hotkey_status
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

            // Managed empty before anything is registered, so a keypress landing
            // in the gap finds the state rather than nothing: the plugin handler
            // gives up when `try_state` comes back None, and the OS can deliver
            // the combo the moment it is registered.
            app.manage(HotkeyState(Mutex::new(HashMap::new())));

            // KB-1's table. The registration itself is PA-32's worker below;
            // all that happens here is reading each slot's combo out of the
            // config, which does not outlive `setup`.
            let combos: Vec<(HotkeySlot, String)> = [HotkeySlot::Launcher, HotkeySlot::Clipboard]
                .into_iter()
                .map(|slot| (slot, slot.configured(&cfg)))
                .collect();

            // PA-32: the shortcuts are registered **after** the app index is in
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
            register_when_warm(app.handle().clone(), combos);

            // The desktop layer comes up with the app when it is switched on, and
            // a failure is logged rather than fatal: a widget that will not open
            // must not cost the user their launcher.
            if cfg.widgets {
                if let Err(e) = widgets::sync(app.handle()) {
                    tracing::warn!("flux: could not open the desktop widgets: {e}");
                }
            }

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
            let menu = Menu::with_items(app, &[&open, &settings, &quit])?;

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
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running flux")
        // One handler, three jobs: PA-49's webview-crash recovery, the
        // shutdown flag that keeps it from firing during a quit, and the
        // clipboard's shutdown flush.
        .run(|app, event| match event {
            // Quitting destroys every window, and a destroyed window is how
            // PA-49 recognises a crash — so without this the tray's Quit item
            // would race the recovery, rebuilding the overlay Flux is in the
            // middle of closing. `ExitRequested` fires before any window goes.
            tauri::RunEvent::ExitRequested { .. } => {
                SHUTTING_DOWN.store(true, std::sync::atomic::Ordering::SeqCst);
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
            } => recreate_window(app, label),

            // The clipboard index is written on a debounce (PA-43), so quitting
            // inside that window used to lose it — including a delete or a pin
            // the user had just made, which came back on the next start. `Exit`
            // is after the last window has gone and before the process ends,
            // which is the one place that write is guaranteed to happen.
            tauri::RunEvent::Exit => clipboard::shutdown(),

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

/// Waits for the warm index, then registers KB-1's shortcuts on the main
/// thread (PA-32).
fn register_when_warm(app: AppHandle, combos: Vec<(HotkeySlot, String)>) {
    // Cloned before the worker takes it, so the spawn-failure branch below
    // still has a handle to register with.
    let inline = app.clone();
    let spare = combos.clone();
    let spawned = std::thread::Builder::new()
        .name("flux-hotkey-arm".into())
        .spawn(move || {
            wait_then_arm(app, combos);
        })
        .is_ok();

    if !spawned {
        // No worker means nothing would ever register the combos, which would
        // leave the tray as the only way in. Take the blocking path instead:
        // a slower start beats a launcher with no hotkey.
        tracing::warn!("flux: could not start the hotkey worker; registering inline");
        wait_then_arm(inline, spare);
    }
}

/// The body of the hotkey worker, also run inline when no worker could start.
///
/// Every combo in KB-1's table is contended by something — `Ctrl+Space` by IMEs
/// and other launchers, `Ctrl+Alt+V` rarely but not never — so a slot that
/// loses its race must not stop the others registering, and must not take the
/// app down.
fn wait_then_arm(app: AppHandle, combos: Vec<(HotkeySlot, String)>) {
    let warm = apps::wait_for_warm(INDEX_WARM_DEADLINE);
    if !warm {
        tracing::warn!(
            "flux: the app index is still building after {} ms; registering the shortcuts anyway",
            INDEX_WARM_DEADLINE.as_millis()
        );
    }
    // `RegisterHotKey` binds to the calling thread's message queue, so it has
    // to happen on the thread that pumps messages.
    let _ = app.clone().run_on_main_thread(move || {
        if let Some(state) = app.try_state::<HotkeyState>() {
            let mut held = lock_hotkeys(&state.0);
            for (slot, combo) in &combos {
                if let Err(e) = bind_hotkey(&app, &mut held, *slot, combo) {
                    tracing::warn!("flux: {e}");
                    // Only the launcher takes its fallback unasked: it is the
                    // way into the app, and a Flux with no way in is not a
                    // Flux. A clipboard shortcut that could not be registered
                    // stays dead — `//` still reaches the mode, and Settings
                    // says the combo is not live.
                    if *slot == HotkeySlot::Launcher {
                        let spare = fallback();
                        if let Err(e) = bind_hotkey(&app, &mut held, *slot, &spare.to_string()) {
                            tracing::warn!("flux: {e}");
                        }
                    }
                }
            }
            tracing::info!(live = held.len(), "flux: the shortcuts are live");
        }
        // Either way the starting state is over: a hotkey Flux could not take
        // is a thing Settings fixes, not a thing to keep waiting on.
        if let Some(tray) = app.tray_by_id(TRAY_ID) {
            let _ = tray.set_tooltip(Some("Flux"));
        }
    });
}

/// True from `ExitRequested` onwards, so PA-49's recovery does not fight a quit.
static SHUTTING_DOWN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Rebuilds a window after a webview crash, or gives up (PA-49).
///
/// Giving up on the overlay keeps the hotkey registered on purpose: the next
/// attempt is one keypress away, and a tray-only Flux that still answers
/// Ctrl+Space is a far better failure than one that has quietly stopped
/// existing.
fn recreate_window(app: &AppHandle, label: &str) {
    if SHUTTING_DOWN.load(std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    // Widget labels are `widget-<card>` (see `widgets::LABEL_PREFIX`). Anything
    // that is neither the overlay nor a widget is not ours to rebuild.
    let is_widget = label.starts_with(widgets::LABEL_PREFIX);
    if label != "main" && !is_widget {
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
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(MESSAGE));
    }
    let _ = app.emit("flux://notice", MESSAGE);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chord(s: &str) -> Shortcut {
        s.parse().expect("test chord should parse")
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

    /// KB-1: `Ctrl+Alt+V` for clipboard history, and it is 05's table that owns
    /// the number — 04's CL-15 follows it. Nothing but this holds the default
    /// in step with the row.
    #[test]
    fn the_clipboard_default_is_kb_ones_row() {
        assert_eq!(
            chord(&config::FluxConfig::default().clipboard_hotkey),
            chord("Ctrl+Alt+V")
        );
    }

    /// Each slot asks for its own view; a press of one must never open the
    /// other's, which is the whole reason the handler routes on the slot rather
    /// than assuming every chord it holds is the launcher's.
    #[test]
    fn each_slot_asks_for_its_own_view() {
        assert_eq!(HotkeySlot::Launcher.view(), VIEW_OVERLAY);
        assert_eq!(HotkeySlot::Clipboard.view(), VIEW_CLIPBOARD);
    }

    #[test]
    fn a_slot_reads_its_own_config_field() {
        let cfg = config::FluxConfig {
            hotkey: "Ctrl+Space".into(),
            clipboard_hotkey: "Ctrl+Shift+V".into(),
            ..config::FluxConfig::default()
        };
        assert_eq!(HotkeySlot::Launcher.configured(&cfg), "Ctrl+Space");
        assert_eq!(HotkeySlot::Clipboard.configured(&cfg), "Ctrl+Shift+V");
    }

    /// The reverse lookup the plugin handler routes on. A chord Flux holds for
    /// no slot is ignored rather than assumed to be the launcher's, which is
    /// what stops another app's registration opening the overlay.
    #[test]
    fn a_chord_is_matched_to_the_slot_that_holds_it() {
        let mut held = HashMap::new();
        held.insert(HotkeySlot::Launcher, chord("Ctrl+Space"));
        held.insert(HotkeySlot::Clipboard, chord("Ctrl+Alt+V"));

        assert_eq!(
            slot_for(&held, &chord("Ctrl+Alt+V")),
            Some(HotkeySlot::Clipboard)
        );
        assert_eq!(
            slot_for(&held, &chord("Ctrl+Space")),
            Some(HotkeySlot::Launcher)
        );
        assert_eq!(slot_for(&held, &chord("Ctrl+Alt+O")), None);
        assert_eq!(slot_for(&HashMap::new(), &chord("Ctrl+Space")), None);
    }

    /// The slot names cross the bridge as `HotkeySlot` in
    /// `src/lib/commands.ts`; a rename on one side alone turns every rebind
    /// into a deserialisation failure.
    #[test]
    fn slot_names_match_the_frontend_union() {
        assert_eq!(
            serde_json::to_string(&HotkeySlot::Launcher).unwrap(),
            "\"launcher\""
        );
        assert_eq!(
            serde_json::to_string(&HotkeySlot::Clipboard).unwrap(),
            "\"clipboard\""
        );
    }
}
