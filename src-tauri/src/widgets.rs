//! The desktop widget layer.
//!
//! A second window that lives *on* the desktop rather than over it: always at
//! the bottom of the z-order, never in the taskbar, never taking focus. It is
//! the opposite of the overlay in every way that matters — the overlay is
//! summoned, answers a question and leaves; this one is furniture.
//!
//! One window holds every widget rather than one window per widget. Windows
//! gives each top-level window its own message pump, its own webview process
//! and its own memory, and a clock beside a meter is not worth three of those.

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::config;

/// The label the frontend routes on, and the handle everything here looks up.
pub const LABEL: &str = "widgets";

/// Panel width, in logical pixels. Fixed: the cards are designed to one column
/// width, and a resizable widget panel is a window, which is the thing this is
/// deliberately not.
const WIDTH: f64 = 300.0;

/// Opening height. The panel measures its own content once the cards have
/// rendered and asks for the height it actually needs — how many cards are on
/// is a config question, and Rust would have to duplicate the layout to guess.
const HEIGHT: f64 = 260.0;

/// How far the panel sits from the top-right corner of the work area.
const MARGIN: f64 = 24.0;

/// Opens the widget layer, or brings the existing one back if it is already up.
///
/// Errors are strings for the same reason every other command's are: the caller
/// is a settings toggle, and the only useful thing it can do with a failure is
/// print it next to the switch that did not take.
pub fn open(app: &AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(LABEL) {
        return window.show().map_err(|e| e.to_string());
    }

    // `?view=widgets` rather than a separate HTML entry point: one bundle, one
    // dev server, and `main.tsx` picks the view off the query string. A second
    // entry would mean a second Vite input and a second copy of the theme.
    let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html?view=widgets".into()))
        .title("Flux widgets")
        .inner_size(WIDTH, HEIGHT)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .skip_taskbar(true)
        // The three that make it furniture rather than an app: it sits under
        // everything, it never takes focus from what you are typing into, and
        // it is not in the Alt+Tab list.
        .always_on_bottom(true)
        .focused(false)
        .visible(false)
        .build()
        .map_err(|e| format!("could not create the widget window: {e}"))?;

    // Where the user left it, or top-right of the work area the first time.
    // A failure here is not worth refusing the window over: the panel simply
    // opens wherever Windows put it, which is still usable.
    let saved = config::config_path(app)
        .and_then(|path| config::load(&path))
        .ok()
        .and_then(|cfg| cfg.widget_x.zip(cfg.widget_y));

    let placed = match saved {
        Some((x, y)) => window
            .set_position(tauri::LogicalPosition::new(x, y))
            .map_err(|e| e.to_string()),
        None => park_top_right(&window),
    };
    if let Err(e) = placed {
        eprintln!("flux: could not place the widget panel ({e}); leaving it where it landed");
    }

    window.show().map_err(|e| e.to_string())
}

/// Takes the widget layer down. Closing rather than hiding: nothing about it is
/// expensive to rebuild, and a hidden webview still holds its process.
pub fn close(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        if let Err(e) = window.close() {
            eprintln!("flux: could not close the widget panel: {e}");
        }
    }
}

/// Places the panel against the top-right corner of the monitor it opened on.
fn park_top_right(window: &tauri::WebviewWindow) -> Result<(), String> {
    let monitor = window
        .current_monitor()
        .map_err(|e| e.to_string())?
        .ok_or("no monitor")?;
    let scale = monitor.scale_factor();
    let area = monitor.size().to_logical::<f64>(scale);
    let origin = monitor.position().to_logical::<f64>(scale);

    window
        .set_position(tauri::LogicalPosition::new(
            origin.x + area.width - WIDTH - MARGIN,
            origin.y + MARGIN,
        ))
        .map_err(|e| e.to_string())
}

/// Remembers where the panel was dragged to.
///
/// Read-modify-write against the config file rather than taking a whole
/// `FluxConfig` the way `set_config` does: the widget window holds no copy of
/// the user's settings, and posting a stale one back would quietly revert
/// whatever Settings changed while the panel was on screen.
#[tauri::command]
pub fn set_widget_position(app: AppHandle, x: f64, y: f64) -> Result<(), String> {
    let path = config::config_path(&app)?;
    let mut cfg = config::load(&path)?;
    cfg.widget_x = Some(x);
    cfg.widget_y = Some(y);
    config::save(&path, &cfg)
}

/// Turns the widget layer on or off. The config write is the frontend's, so
/// this only moves the window — the two are separate on purpose: a toggle that
/// saved but did not open would be a lie the next launch tells you about.
#[tauri::command]
pub fn set_widgets(app: AppHandle, on: bool) -> Result<(), String> {
    if on {
        open(&app)
    } else {
        close(&app);
        Ok(())
    }
}
