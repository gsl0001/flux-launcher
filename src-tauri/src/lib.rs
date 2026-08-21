mod actions;
mod apps;
mod config;
mod recent;
mod stats;
mod windows_list;

use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Emitter, Manager,
};
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

// ponytail: the toggle hotkey is hardcoded to Ctrl+Space. Ceiling: users cannot
// rebind it, and it silently loses to any app that already owns the combo.
// Upgrade path: read it from the config store (task 2) and re-register on change.
const TOGGLE_SHORTCUT: &str = "Ctrl+Space";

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
            windows_list::focus_window
        ])
        .setup(|app| {
            // The CPU reading is a delta between two refreshes of the same probe,
            // so it has to live for the life of the app rather than per command.
            app.manage(stats::init_state());

            // Ctrl+Space is contended on Windows (IMEs, other launchers). Losing that
            // race must not take the app down; the tray stays as the way in.
            if let Err(e) = app.global_shortcut().register(TOGGLE_SHORTCUT) {
                eprintln!("flux: failed to register {TOGGLE_SHORTCUT}: {e}");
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
                    "open" => show_overlay(app),
                    // ponytail: routes to Settings view once Task 13 adds frontend routing (emit event then)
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
