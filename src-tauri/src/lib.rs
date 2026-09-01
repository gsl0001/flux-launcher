mod actions;
mod apps;
mod config;
mod packaged;
mod recent;
mod gpu;
mod media;
mod notes;
mod stats;
mod thumbs;
mod usage;
mod widgets;
mod windows_list;

use std::sync::Mutex;

use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

/// Which of Flux's two shortcuts a rebind — or a keypress — is talking about.
#[derive(serde::Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Slot {
    Launcher,
    Mission,
}

impl Slot {
    /// What this slot is called in a log line the user might read.
    fn label(self) -> &'static str {
        match self {
            Slot::Launcher => "launcher",
            Slot::Mission => "mission",
        }
    }

    fn other(self) -> Slot {
        match self {
            Slot::Launcher => Slot::Mission,
            Slot::Mission => Slot::Launcher,
        }
    }
}

/// The combo Flux falls back to when the config holds something unparseable.
///
/// Built rather than parsed, so the fallback itself cannot fail and startup has
/// no path that ends without a usable pair. It has to agree with
/// `config::FluxConfig::default`, which `fallbacks_match_the_config_defaults`
/// pins.
fn fallback(slot: Slot) -> Shortcut {
    match slot {
        Slot::Launcher => Shortcut::new(Some(Modifiers::CONTROL), Code::Space),
        Slot::Mission => Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::Space),
    }
}

/// The combos Flux currently holds an OS registration for, one per slot.
///
/// Tracked rather than re-derived from the config, because the two can disagree:
/// registration is allowed to fail (see `setup`), and `set_hotkey` has to release
/// exactly what it registered, not what the file happens to say now.
///
/// Parsed `Shortcut`s rather than the config's raw strings, because the plugin
/// keys its registry on `Shortcut::id()` — modifiers and key, not spelling. So
/// "Ctrl+Space" and "Control+Space" are one registration, and a slot comparing
/// strings would think it owned a second one and release the other slot's key on
/// the next rebind. Raw strings stay where they belong: in the config file and in
/// the messages the user reads.
///
/// `None` is a slot with no registration — the combo was lost to another app, or
/// it was the same chord as the other slot. It cannot fire, and it must not be
/// released; rebinding that slot later is a fresh registration.
#[derive(Clone, Copy, PartialEq, Debug)]
struct Hotkeys {
    launcher: Option<Shortcut>,
    mission: Option<Shortcut>,
}

impl Hotkeys {
    /// Nothing registered yet — what `setup` manages before it asks the OS for
    /// anything.
    const EMPTY: Hotkeys = Hotkeys {
        launcher: None,
        mission: None,
    };

    fn get(&self, slot: Slot) -> Option<Shortcut> {
        match slot {
            Slot::Launcher => self.launcher,
            Slot::Mission => self.mission,
        }
    }

    fn set(&mut self, slot: Slot, value: Option<Shortcut>) {
        match slot {
            Slot::Launcher => self.launcher = value,
            Slot::Mission => self.mission = value,
        }
    }

    fn status(&self) -> HotkeyStatus {
        HotkeyStatus {
            launcher: self.launcher.is_some(),
            mission: self.mission.is_some(),
        }
    }
}

/// Whether each slot currently holds a registration.
///
/// The answer `get_config` cannot give: the config records which combo the user
/// asked for, and a slot can hold that intent while holding no key — another app
/// won the race at startup, or the two slots aliased and Mission Control went
/// without. Settings needs the difference to avoid drawing a dead shortcut as a
/// healthy one.
#[derive(serde::Serialize, Clone, Copy, PartialEq, Debug)]
struct HotkeyStatus {
    launcher: bool,
    mission: bool,
}

/// Which slot a fired chord belongs to, or `None` for one Flux does not hold.
///
/// A slot with no registration never matches: it cannot have fired. The two slots
/// can never hold the same chord — `setup` refuses to alias and `collides` refuses
/// to rebind into one — so the order these are checked in decides nothing.
fn slot_for(keys: &Hotkeys, fired: &Shortcut) -> Option<Slot> {
    if keys.launcher == Some(*fired) {
        Some(Slot::Launcher)
    } else if keys.mission == Some(*fired) {
        Some(Slot::Mission)
    } else {
        None
    }
}

/// Whether `candidate` is the chord the *other* slot already holds.
///
/// The check that keeps the two slots from sharing one registration. Because the
/// plugin keys on the chord, registering the other slot's combo under a different
/// spelling does not add a registration — it lands on the existing one, and
/// releasing it later takes the other slot's hotkey down with it, silently.
fn collides(keys: &Hotkeys, slot: Slot, candidate: &Shortcut) -> bool {
    keys.get(slot.other()) == Some(*candidate)
}

struct HotkeyState(Mutex<Hotkeys>);

/// Takes the hotkey lock, stepping over poisoning.
///
/// The two slots are independent values with no invariant a panic could leave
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
fn lock_hotkeys(state: &Mutex<Hotkeys>) -> std::sync::MutexGuard<'_, Hotkeys> {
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

fn show_overlay<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    move_to_cursor_monitor(window);
    if window.show().is_err() {
        return;
    }
    let _ = window.set_focus();
    // A lost emit after a successful show would leave the frontend convinced it
    // is hidden (no polls, no refetch) until the next cycle — leave a trace.
    //
    // Targeted at the main window rather than broadcast: the Mission Control
    // satellites listen on this channel too, and a launcher showing must not
    // wake a hidden satellite into capturing a desktop nobody can see.
    if let Err(e) = window.emit_to("main", VISIBILITY_EVENT, true) {
        eprintln!("flux: visibility emit failed: {e}");
    }
}

/// The windows that make Mission Control cover every monitor at once.
///
/// The main window shows on the cursor's monitor; each *other* monitor gets a
/// satellite — a fullscreen overlay window of its own, labelled `mission-<n>`,
/// rendering Mission Control standalone (see `main.tsx`). Each satellite runs
/// the same per-monitor filter the main view does, so each screen shows its own
/// windows, the way each macOS display does.
const MISSION_SAT_PREFIX: &str = "mission-";

/// Shows a satellite on every monitor the main overlay is not about to be on.
///
/// Windows are created once and then reused across showings, like the widget
/// windows. Every failure is logged and skipped: Mission Control on fewer
/// monitors beats Mission Control on none.
fn sync_mission_sats<R: tauri::Runtime>(app: &AppHandle<R>) {
    let Some(main) = app.get_webview_window("main") else {
        return;
    };
    let Ok(monitors) = main.available_monitors() else {
        return;
    };
    // Where the main window is headed — the cursor's monitor, the same answer
    // `move_to_cursor_monitor` is about to act on — falling back to where it is.
    let anchor = main
        .cursor_position()
        .ok()
        .and_then(|c| main.monitor_from_point(c.x, c.y).ok().flatten())
        .or_else(|| main.current_monitor().ok().flatten())
        .map(|m| *m.position());

    let mut index = 0usize;
    for monitor in monitors {
        if Some(*monitor.position()) == anchor {
            continue;
        }
        let label = format!("{MISSION_SAT_PREFIX}{index}");
        index += 1;
        let window = match app.get_webview_window(&label) {
            Some(w) => w,
            None => {
                let built = WebviewWindowBuilder::new(
                    app,
                    &label,
                    WebviewUrl::App("index.html?view=mission-sat".into()),
                )
                .title("Flux")
                .transparent(true)
                .background_color(tauri::window::Color(0, 0, 0, 0))
                .decorations(false)
                .shadow(false)
                .always_on_top(true)
                .skip_taskbar(true)
                // Never activatable: a click on a satellite must not pull focus
                // off the main window, whose blur is a dismissal in release
                // builds — focusable(false) is what lets a satellite tile be
                // clicked without the whole of Mission Control vanishing under
                // the pointer mid-press.
                .focusable(false)
                .focused(false)
                .visible(false)
                .build();
                match built {
                    Ok(w) => w,
                    Err(e) => {
                        eprintln!("flux: could not create the {label} window: {e}");
                        continue;
                    }
                }
            }
        };
        // The same drop-move-restore dance as the main overlay: a fullscreen
        // window is pinned to its monitor and ignores set_position.
        let _ = window.set_fullscreen(false);
        let _ = window.set_position(*monitor.position());
        let _ = window.set_fullscreen(true);
        if window.show().is_err() {
            continue;
        }
        if let Err(e) = app.emit_to(label.as_str(), VISIBILITY_EVENT, true) {
            eprintln!("flux: satellite visibility emit failed: {e}");
        }
    }
}

/// Hides every satellite that is up. Safe to call when none are.
fn hide_mission_sats<R: tauri::Runtime>(app: &AppHandle<R>) {
    for (label, window) in app.webview_windows() {
        if !label.starts_with(MISSION_SAT_PREFIX) {
            continue;
        }
        if !window.is_visible().unwrap_or(false) {
            continue;
        }
        let _ = app.emit_to(label.as_str(), VISIBILITY_EVENT, false);
        let _ = window.hide();
    }
}

/// Hides every overlay window except the calling one.
///
/// `lib/hide.ts` calls this alongside hiding its own window, so a dismissal
/// anywhere — Esc on the main overlay, a click-away on a satellite — takes the
/// whole of Mission Control down at once. Each hidden window is told, on its
/// own channel, so its React tree stops capturing and clears.
#[tauri::command]
fn hide_others(app: AppHandle, window: tauri::WebviewWindow) {
    let caller = window.label().to_string();
    for (label, w) in app.webview_windows() {
        if label == caller {
            continue;
        }
        if label != "main" && !label.starts_with(MISSION_SAT_PREFIX) {
            continue;
        }
        if !w.is_visible().unwrap_or(false) {
            continue;
        }
        let _ = app.emit_to(label.as_str(), VISIBILITY_EVENT, false);
        let _ = w.hide();
    }
}

/// Names the view a showing is for, so a hotkey can open straight into Mission
/// Control instead of the launcher, and the tray's Settings item can open
/// Settings.
///
/// Emitted *before* the visibility event whenever Rust is about to show the
/// window, so the frontend has the view in hand by the time the showing asks it
/// to draw.
pub const OPEN_VIEW_EVENT: &str = "flux:open-view";

/// The views a showing can be for. Named here rather than spelled inline so the
/// hotkey routing and the frontend that reads these strings agree on them; the
/// frontend's copy is `FluxView` in `src/lib/openView.ts`.
pub const VIEW_OVERLAY: &str = "overlay";
pub const VIEW_MISSION: &str = "mission";
pub const VIEW_SETTINGS: &str = "settings";

/// Asks for a view, showing the window first if it is down.
///
/// When the window is already up this only emits. The frontend owns the current
/// view, so it is the only thing that can tell "switch to Mission Control" from
/// "Mission Control is already what I am looking at, put it away" — and in the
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
pub(crate) fn request_view<R: tauri::Runtime>(app: &tauri::AppHandle<R>, view: &str) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    // Emitted even when the window is already up: that showing is exactly the
    // case only the frontend can resolve.
    if let Err(e) = window.emit_to("main", OPEN_VIEW_EVENT, view) {
        eprintln!("flux: open-view emit failed: {e}");
    }
    if !window.is_visible().unwrap_or(false) {
        show_overlay(&window);
    }
    // The satellites are deliberately not touched here. The frontend owns the
    // current view — only it can tell "open Mission Control" from "Mission
    // Control is up, put it away" — so it also owns whether the satellites
    // should be up, through the `set_mission_sats` command. Rust deciding here
    // would race the frontend's answer on exactly the toggle case.
}

/// Puts the satellites up or down, as the main window's view dictates.
///
/// `async` so the window creation inside `sync_mission_sats` runs off the
/// main thread — the build itself is proxied to the event loop, which is free
/// because nothing here blocks it.
#[tauri::command(async)]
fn set_mission_sats(app: AppHandle, up: bool) {
    if up {
        sync_mission_sats(&app);
    } else {
        hide_mission_sats(&app);
    }
}

/// Rebinds one slot's combo, live.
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
/// A slot holding nothing has no registration to release and nothing to put back:
/// its previous combo was lost to another app or refused as a duplicate, so a
/// rebind is a first registration rather than a swap.
///
/// No handler is passed: the plugin falls back to the one installed on the
/// Builder, which works out which slot fired from the combo it was handed.
///
/// Deliberately not `async`: `RegisterHotKey` binds the combo to the calling
/// thread's message queue, so it has to run on the message-pumping main thread
/// that Tauri gives a synchronous command.
#[tauri::command]
fn set_hotkey(
    app: AppHandle,
    current: State<'_, HotkeyState>,
    slot: Slot,
    hotkey: String,
) -> Result<(), String> {
    let mut keys = lock_hotkeys(&current.0);

    let shortcut: Shortcut = hotkey
        .parse()
        .map_err(|e| format!("{hotkey} is not a valid shortcut: {e}"))?;

    let shortcuts = app.global_shortcut();
    if keys.get(slot) == Some(shortcut) && shortcuts.is_registered(shortcut) {
        return Ok(());
    }

    // Refuse a combo the other slot already holds. Registering it would not fail
    // — it would quietly land on the registration that slot already owns, and
    // then the next rebind here would release theirs — so this check is the only
    // thing standing between the two slots and a shared key.
    if collides(&keys, slot, &shortcut) {
        return Err(format!("{hotkey} is already Flux's other shortcut"));
    }

    let previous = keys.get(slot);
    if let Some(previous) = previous {
        // Recorded as held, so a failure here is the OS refusing to release a
        // live registration — which leaves a hotkey nothing claims. Rare enough
        // to be worth a line when it happens.
        if let Err(e) = shortcuts.unregister(previous) {
            eprintln!(
                "flux: failed to release {previous} while rebinding the {} shortcut: {e}",
                slot.label()
            );
        }
    }

    match shortcuts.register(shortcut) {
        Ok(()) => {
            keys.set(slot, Some(shortcut));
            Ok(())
        }
        Err(e) => {
            if let Some(previous) = previous {
                if let Err(back) = shortcuts.register(previous) {
                    // Both combos are gone: the state has to say so, or the next
                    // rebind would try to release a registration that no longer
                    // exists and could belong to the other slot by then.
                    keys.set(slot, None);
                    eprintln!(
                        "flux: failed to restore {previous} after a failed rebind; the {} shortcut is dead until it is rebound: {back}",
                        slot.label()
                    );
                }
            }
            Err(format!("could not register {hotkey}: {e}"))
        }
    }
}

/// Reports which slots are live, for the note Settings shows beside a shortcut
/// that owns nothing.
///
/// Reads the tracked state rather than asking the plugin, because the state is
/// what the handler routes on: a chord the plugin considers registered but this
/// state does not hold is one Flux would ignore anyway.
#[tauri::command]
fn get_hotkey_status(current: State<'_, HotkeyState>) -> HotkeyStatus {
    lock_hotkeys(&current.0).status()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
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
                    // Two combos are registered, so "which one fired" is a real
                    // question. One that matches neither slot is ignored rather
                    // than assumed to be the launcher.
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
                    let slot = {
                        let keys = lock_hotkeys(&state.0);
                        slot_for(&keys, shortcut)
                    };
                    let view = match slot {
                        Some(Slot::Launcher) => VIEW_OVERLAY,
                        Some(Slot::Mission) => VIEW_MISSION,
                        None => return,
                    };
                    request_view(app, view);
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
            windows_list::get_active_apps,
            windows_list::focus_window,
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
            set_hotkey,
            get_hotkey_status,
            hide_others,
            set_mission_sats
        ])
        .setup(|app| {
            // The CPU reading is a delta between two refreshes of the same probe,
            // so it has to live for the life of the app rather than per command.
            app.manage(stats::init_state());

            // The saved hotkeys, or the defaults when the config is unreadable —
            // an unreachable settings file must not also cost the user the way
            // into the app.
            let cfg = config::config_path(app.handle())
                .and_then(|path| config::load(&path))
                .unwrap_or_else(|e| {
                    eprintln!(
                        "flux: could not read the configured hotkeys ({e}); using the defaults"
                    );
                    config::FluxConfig::default()
                });

            // Managed empty before anything is registered, so a keypress landing
            // in the gap finds the state rather than nothing: the plugin handler
            // gives up when `try_state` comes back None, and the OS can deliver
            // the first combo the moment it is registered.
            app.manage(HotkeyState(Mutex::new(Hotkeys::EMPTY)));

            // Ctrl+Space is contended on Windows (IMEs, other launchers). Losing that
            // race must not take the app down; the tray stays as the way in, and
            // Settings can rebind to something free. That holds per slot: one combo
            // going unregistered leaves the other one working.
            //
            // The launcher goes first, so if a hand-edited config gives both slots
            // the same chord it is Mission Control that goes without.
            for (slot, saved) in [
                (Slot::Launcher, &cfg.hotkey),
                (Slot::Mission, &cfg.mission_hotkey),
            ] {
                let combo = saved.parse::<Shortcut>().unwrap_or_else(|e| {
                    let combo = fallback(slot);
                    eprintln!(
                        "flux: the saved {} shortcut {saved} is not a valid combo ({e}); using {combo}",
                        slot.label()
                    );
                    combo
                });

                // Read into a bool and the guard dropped, so the lock is not held
                // across the register call below. Nothing else can be holding it
                // yet — no command can run before `setup` returns — but the rule
                // is worth keeping visible at every one of these call sites.
                let state = app.state::<HotkeyState>();
                let aliases_the_other = {
                    let keys = lock_hotkeys(&state.0);
                    collides(&keys, slot, &combo)
                };
                if aliases_the_other {
                    // The plugin would accept this and quietly alias the other
                    // slot's registration. "Already registered" from the plugin
                    // would read as another app holding it; the other app is Flux.
                    eprintln!(
                        "flux: the {} shortcut {combo} is the same combination as the other one, so it has been left unbound; give them different combinations in Settings",
                        slot.label()
                    );
                    continue;
                }

                match app.global_shortcut().register(combo) {
                    Ok(()) => lock_hotkeys(&state.0).set(slot, Some(combo)),
                    Err(e) => eprintln!(
                        "flux: failed to register the {} shortcut {combo}: {e}",
                        slot.label()
                    ),
                }
            }

            // The desktop layer comes up with the app when it is switched on, and
            // a failure is logged rather than fatal: a widget that will not open
            // must not cost the user their launcher.
            if cfg.widgets {
                if let Err(e) = widgets::sync(app.handle()) {
                    eprintln!("flux: could not open the desktop widgets: {e}");
                }
            }

            let open = MenuItem::with_id(app, "open", "Open", true, None::<&str>)?;
            let settings = MenuItem::with_id(app, "settings", "Settings", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit Flux", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &settings, &quit])?;

            let icon = app
                .default_window_icon()
                .ok_or("no default window icon")?
                .clone();

            TrayIconBuilder::new()
                .icon(icon)
                .tooltip("Flux")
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
        .run(tauri::generate_context!())
        .expect("error while running flux");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chord(s: &str) -> Shortcut {
        s.parse().expect("test chord should parse")
    }

    fn bound(launcher: &str, mission: &str) -> Hotkeys {
        Hotkeys {
            launcher: Some(chord(launcher)),
            mission: Some(chord(mission)),
        }
    }

    /// The fallbacks are built rather than parsed, so nothing but this test keeps
    /// them honest if the config defaults are ever changed.
    #[test]
    fn fallbacks_match_the_config_defaults() {
        let defaults = config::FluxConfig::default();
        assert_eq!(fallback(Slot::Launcher), chord(&defaults.hotkey));
        assert_eq!(fallback(Slot::Mission), chord(&defaults.mission_hotkey));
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
        assert_eq!(VIEW_MISSION, "mission");
        assert_eq!(VIEW_SETTINGS, "settings");
    }

    #[test]
    fn slot_for_tells_the_two_slots_apart() {
        let keys = bound("Ctrl+Space", "Ctrl+Alt+Space");
        assert_eq!(slot_for(&keys, &chord("Ctrl+Space")), Some(Slot::Launcher));
        assert_eq!(
            slot_for(&keys, &chord("Ctrl+Alt+Space")),
            Some(Slot::Mission)
        );
    }

    #[test]
    fn slot_for_ignores_a_combo_flux_does_not_hold() {
        let keys = bound("Ctrl+Space", "Ctrl+Alt+Space");
        assert_eq!(slot_for(&keys, &chord("Ctrl+Shift+M")), None);
    }

    /// A slot with no registration cannot have fired, so it must not answer for
    /// a chord that happens to equal the combo it wanted.
    #[test]
    fn slot_for_ignores_an_unregistered_slot() {
        let keys = Hotkeys {
            launcher: Some(chord("Ctrl+Space")),
            mission: None,
        };
        assert_eq!(slot_for(&keys, &chord("Ctrl+Alt+Space")), None);
    }

    /// The plugin routes on the chord, not the spelling, so the config saying
    /// "Control+Space" must still be recognised as the launcher.
    #[test]
    fn slot_for_matches_another_spelling_of_the_same_chord() {
        let keys = bound("Control+Space", "Ctrl+Alt+Space");
        assert_eq!(slot_for(&keys, &chord("Ctrl+Space")), Some(Slot::Launcher));
    }

    #[test]
    fn collides_refuses_the_other_slots_combo() {
        let keys = bound("Ctrl+Space", "Ctrl+Alt+Space");
        assert!(collides(&keys, Slot::Mission, &chord("Ctrl+Space")));
        assert!(collides(&keys, Slot::Launcher, &chord("Ctrl+Alt+Space")));
    }

    /// The regression that raw strings missed: one registration serves both
    /// spellings, so binding Mission to "Control+Space" while the launcher holds
    /// "Ctrl+Space" would give the two slots one key — and the next rebind of
    /// Mission would release the launcher's.
    #[test]
    fn collides_sees_a_respelled_chord() {
        let keys = bound("Ctrl+Space", "Ctrl+Alt+Space");
        assert!(collides(&keys, Slot::Mission, &chord("Control+Space")));
    }

    /// Re-picking a slot's own combo is a retry, not a collision.
    #[test]
    fn collides_allows_a_slot_its_own_combo() {
        let keys = bound("Ctrl+Space", "Ctrl+Alt+Space");
        assert!(!collides(&keys, Slot::Launcher, &chord("Ctrl+Space")));
    }

    /// Nothing to collide with, so a slot the other one lost is free to take any
    /// combo — including the one it failed to register a moment ago.
    #[test]
    fn nothing_collides_with_an_unregistered_slot() {
        let keys = Hotkeys {
            launcher: None,
            mission: Some(chord("Ctrl+Alt+Space")),
        };
        assert!(!collides(&keys, Slot::Mission, &chord("Ctrl+Space")));
    }

    #[test]
    fn get_and_set_address_the_slots_independently() {
        let mut keys = Hotkeys::EMPTY;
        keys.set(Slot::Mission, Some(chord("Ctrl+Alt+Space")));

        assert_eq!(keys.get(Slot::Launcher), None);
        assert_eq!(keys.get(Slot::Mission), Some(chord("Ctrl+Alt+Space")));

        keys.set(Slot::Mission, None);
        assert_eq!(keys, Hotkeys::EMPTY);
    }

    /// The whole point of the readout: a slot holding nothing reads false, even
    /// though the config still names a combo for it.
    #[test]
    fn status_reports_a_slot_that_holds_nothing() {
        assert_eq!(
            bound("Ctrl+Space", "Ctrl+Alt+Space").status(),
            HotkeyStatus {
                launcher: true,
                mission: true
            }
        );
        assert_eq!(
            Hotkeys {
                launcher: Some(chord("Ctrl+Space")),
                mission: None,
            }
            .status(),
            HotkeyStatus {
                launcher: true,
                mission: false
            }
        );
        assert_eq!(
            Hotkeys::EMPTY.status(),
            HotkeyStatus {
                launcher: false,
                mission: false
            }
        );
    }

    #[test]
    fn slot_other_is_the_other_one() {
        assert_eq!(Slot::Launcher.other(), Slot::Mission);
        assert_eq!(Slot::Mission.other(), Slot::Launcher);
    }
}
