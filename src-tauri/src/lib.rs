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

/// Used when the config cannot be read and when a saved hotkey turns out to be
/// unparseable — the same string `config::FluxConfig::default` starts from.
const DEFAULT_SHORTCUT: &str = "Ctrl+Space";

/// The combo Flux last asked the OS for.
///
/// Tracked rather than re-derived from the config, because the two can disagree:
/// startup registration is allowed to fail (see `setup`), and `set_hotkey` has to
/// release exactly what it registered, not what the file happens to say now.
struct Hotkey(Mutex<String>);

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

/// Rebinds the toggle combo, live.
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
/// Builder, which toggles on any registered shortcut. Exactly one is ever
/// registered, so "any" is this one.
///
/// Deliberately not `async`: `RegisterHotKey` binds the combo to the calling
/// thread's message queue, so it has to run on the message-pumping main thread
/// that Tauri gives a synchronous command.
#[tauri::command]
fn set_hotkey(app: AppHandle, current: State<'_, Hotkey>, hotkey: String) -> Result<(), String> {
    let mut registered = current
        .0
        .lock()
        .map_err(|e| format!("hotkey state is poisoned: {e}"))?;

    let shortcuts = app.global_shortcut();
    if hotkey == *registered && shortcuts.is_registered(hotkey.as_str()) {
        return Ok(());
    }

    let shortcut: Shortcut = hotkey
        .parse()
        .map_err(|e| format!("{hotkey} is not a valid shortcut: {e}"))?;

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
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        toggle_overlay(app);
                    }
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

            // The saved hotkey, or the default when the config is unreadable —
            // an unreachable settings file must not also cost the user the way
            // into the app.
            let hotkey = config::config_path(app.handle())
                .and_then(|path| config::load(&path))
                .map(|cfg| cfg.hotkey)
                .unwrap_or_else(|e| {
                    eprintln!("flux: could not read the configured hotkey ({e}); using the default");
                    DEFAULT_SHORTCUT.to_string()
                });

            // Ctrl+Space is contended on Windows (IMEs, other launchers). Losing that
            // race must not take the app down; the tray stays as the way in, and
            // Settings can rebind to something free.
            if let Err(e) = app.global_shortcut().register(hotkey.as_str()) {
                eprintln!("flux: failed to register {hotkey}: {e}");
            }
            app.manage(Hotkey(Mutex::new(hotkey)));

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
