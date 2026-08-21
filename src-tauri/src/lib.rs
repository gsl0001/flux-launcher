mod actions;
mod apps;
mod config;
mod recent;
mod stats;
mod thumbs;
mod windows_list;

use std::sync::Mutex;

use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, State,
};
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

/// Which of Flux's two shortcuts a rebind — or a keypress — is talking about.
#[derive(serde::Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Slot {
    Launcher,
    Mission,
}

/// The combos Flux last asked the OS for, one per slot.
///
/// Tracked rather than re-derived from the config, because the two can disagree:
/// startup registration is allowed to fail (see `setup`), and `set_hotkey` has to
/// release exactly what it registered, not what the file happens to say now.
struct Hotkeys {
    launcher: String,
    mission: String,
}

impl Hotkeys {
    fn slot(&mut self, slot: Slot) -> &mut String {
        match slot {
            Slot::Launcher => &mut self.launcher,
            Slot::Mission => &mut self.mission,
        }
    }
}

struct HotkeyState(Mutex<Hotkeys>);

/// Announces every show and hide the overlay goes through, payload `true` when
/// it is now on screen.
///
/// The frontend has no reliable way to work this out for itself: focus events
/// fire for this window on some showings and not others (the WebView2 child
/// window holds the keyboard, so the window winit watches barely sees focus),
/// `is_focused` reads false even while Flux is the foreground window, and the
/// webview's own `document.visibilityState` and `requestAnimationFrame` carry
/// on as if nothing happened after `hide()`. Rust always knows, so Rust says so
/// — which is what lets the stats poll stop dead while the overlay is down.
///
/// Hides started by the frontend re-announce themselves from `lib/hide.ts`;
/// this covers every transition Rust initiates (hotkey, tray Open, tray
/// Settings), because they all come through the two helpers below.
pub const VISIBILITY_EVENT: &str = "flux:visibility";

/// Show or hide the overlay and announce it. Announcing only on success keeps
/// the frontend's idea of the window in step with the window.
fn set_overlay_visible<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>, visible: bool) {
    let moved = if visible {
        window.show().is_ok()
    } else {
        window.hide().is_ok()
    };
    if !moved {
        return;
    }
    if visible {
        let _ = window.set_focus();
    }
    // A lost emit after a successful show would leave the frontend convinced it
    // is hidden (no polls, no refetch) until the next cycle — leave a trace.
    if let Err(e) = window.emit(VISIBILITY_EVENT, visible) {
        eprintln!("flux: visibility emit failed: {e}");
    }
}

fn toggle_overlay<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let showing = window.is_visible().unwrap_or(false);
        set_overlay_visible(&window, !showing);
    }
}

fn show_overlay<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        set_overlay_visible(&window, true);
    }
}

/// The views a showing can be for. Named here rather than spelled inline so the
/// hotkey routing and the frontend that will read these strings agree on them.
pub const VIEW_OVERLAY: &str = "overlay";
pub const VIEW_MISSION: &str = "mission";

/// Asks for a view.
///
/// Both shortcuts currently land on the same toggle: telling the frontend which
/// view a showing is for needs an event it listens for, which is the next piece
/// of work. Routing the keypress is separate from acting on it, so the handler
/// below is already right — only this body has to grow.
fn request_view<R: tauri::Runtime>(app: &tauri::AppHandle<R>, _view: &str) {
    toggle_overlay(app);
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
    let mut keys = current
        .0
        .lock()
        .map_err(|e| format!("hotkey state is poisoned: {e}"))?;

    let shortcuts = app.global_shortcut();
    if hotkey == *keys.slot(slot) && shortcuts.is_registered(hotkey.as_str()) {
        return Ok(());
    }

    let shortcut: Shortcut = hotkey
        .parse()
        .map_err(|e| format!("{hotkey} is not a valid shortcut: {e}"))?;

    // Refuse a combo the other slot already holds. Registering it would fail
    // anyway — Windows hands a combo to one owner — but the plugin's error would
    // blame "another app" for something Flux is doing to itself.
    let other = match slot {
        Slot::Launcher => Slot::Mission,
        Slot::Mission => Slot::Launcher,
    };
    if hotkey == *keys.slot(other) {
        return Err(format!("{hotkey} is already Flux's other shortcut"));
    }

    let registered = keys.slot(slot);

    // Failure here means it was not registered in the first place, which is the
    // state we were after.
    let _ = shortcuts.unregister(registered.as_str());

    match shortcuts.register(shortcut) {
        Ok(()) => {
            *registered = hotkey;
            Ok(())
        }
        Err(e) => {
            if let Err(back) = shortcuts.register(registered.as_str()) {
                eprintln!("flux: failed to restore {registered} after a failed rebind: {back}");
            }
            Err(format!("could not register {hotkey}: {e}"))
        }
    }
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
                    let Ok(keys) = state.0.lock() else {
                        return;
                    };
                    // Compared as parsed shortcuts, not as strings: the stored
                    // combo is whatever the user's config spells, and two
                    // spellings of one chord are the same registration.
                    let matches = |combo: &str| {
                        combo
                            .parse::<Shortcut>()
                            .map(|parsed| parsed == *shortcut)
                            .unwrap_or(false)
                    };
                    let view = if matches(&keys.launcher) {
                        VIEW_OVERLAY
                    } else if matches(&keys.mission) {
                        VIEW_MISSION
                    } else {
                        return;
                    };
                    // Released before showing the window: the lock is only here
                    // to read the two combos.
                    drop(keys);
                    request_view(app, view);
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            config::get_config,
            config::set_config,
            apps::index_apps,
            apps::launch_app,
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
            set_hotkey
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

            // Ctrl+Space is contended on Windows (IMEs, other launchers). Losing that
            // race must not take the app down; the tray stays as the way in, and
            // Settings can rebind to something free. That holds per slot: one combo
            // going unregistered leaves the other one working.
            for (label, combo) in [("launcher", &cfg.hotkey), ("mission", &cfg.mission_hotkey)] {
                if let Err(e) = app.global_shortcut().register(combo.as_str()) {
                    eprintln!("flux: failed to register the {label} shortcut {combo}: {e}");
                }
            }
            app.manage(HotkeyState(Mutex::new(Hotkeys {
                launcher: cfg.hotkey,
                mission: cfg.mission_hotkey,
            })));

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
                    "open" => show_overlay(app),
                    // ponytail: opens the overlay, not the Settings view — the
                    // frontend resets to the launcher on every show, so landing
                    // on Settings needs an event it listens for. One click away.
                    "settings" => show_overlay(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running flux");
}
