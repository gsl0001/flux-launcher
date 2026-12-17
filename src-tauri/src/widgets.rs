//! The desktop widget layer.
//!
//! Windows that live *on* the desktop rather than over it: always at the bottom
//! of the z-order, never in the taskbar, never taking focus. The opposite of
//! the overlay in every way that matters — the overlay is summoned, answers a
//! question and leaves; these are furniture.
//!
//! **One window per card.** The first cut stacked every card in a single panel,
//! which is cheaper — each top-level window on Windows costs its own message
//! pump and webview — but it also meant the clock could not sit in one corner
//! and the meters in another, and a widget you cannot place is a panel wearing
//! a widget's clothes. So each card is its own window, labelled `widget-<card>`,
//! carrying its own saved position.

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

use crate::config;

/// Every window this module owns starts with this, which is also how they are
/// found again: nothing else may take the prefix.
pub const LABEL_PREFIX: &str = "widget-";

/// Card width, in logical pixels — a card re-asks in physical ones once it has
/// measured itself, so this is only what the window opens at.
const WIDTH: f64 = 360.0;

/// Opening height, likewise: every card measures its own content and asks for
/// the height it actually needs.
const HEIGHT: f64 = 200.0;

/// How far the column of never-moved cards sits from the screen edges, and how
/// much air is left between two of them. Logical pixels, scaled at use.
const MARGIN: f64 = 24.0;
const GAP: f64 = 14.0;

/// Broadcast whenever something a widget draws from has changed on disk.
///
/// Must match the name `WidgetWindow` listens for.
pub const WIDGETS_CHANGED_EVENT: &str = "flux:widgets-changed";

/// Tells every widget to re-read the config.
///
/// A widget reads the config when its window opens and never again, which is
/// fine for a window nobody else writes behind — but Settings, the strip's own
/// pin picker and the row stepper all write to the same file from elsewhere. A
/// broadcast is cheaper than a watcher and lands in the same tick as the save.
pub fn announce_change(app: &AppHandle) {
    if let Err(e) = app.emit(WIDGETS_CHANGED_EVENT, ()) {
        tracing::warn!("flux: could not tell the widgets the config changed: {e}");
    }
    // The theme is one of the things that can have changed.
    refresh_glass(app);
}

/// How the widgets are dressed. One value, every card — see `widgetTheme.ts`.
#[tauri::command(async)]
pub fn set_widget_theme(app: AppHandle, theme: String) -> Result<(), String> {
    let path = config::config_path(&app)?;
    config::update(&path, |cfg| {
        cfg.widget_theme = theme;
        true
    })?;
    announce_change(&app);
    Ok(())
}

/// Labels `sync_layer` is closing itself, so the crash recovery in `lib.rs`
/// can tell them from a webview that died.
static CLOSING: std::sync::Mutex<std::collections::BTreeSet<String>> =
    std::sync::Mutex::new(std::collections::BTreeSet::new());

/// Whether `label` was closed by the layer, consuming the mark.
pub fn closed_on_purpose(label: &str) -> bool {
    CLOSING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(label)
}

/// Whether the layer is closing `label`, without consuming the mark: the
/// close request reads it and the `Destroyed` that follows consumes it.
pub fn closing_on_purpose(label: &str) -> bool {
    CLOSING
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains(label)
}

/// The label a card's window carries.
fn label_for(card: &str) -> String {
    format!("{LABEL_PREFIX}{card}")
}

/// Brings the desktop layer in line with the config: a window for every card
/// that is switched on, and none for the rest.
///
/// Reconciliation rather than open and close calls, because there are three
/// ways the set can change — the layer toggle, a card toggle, and startup — and
/// all three want the same answer. Errors are per window and logged: one card
/// that will not open must not cost the user the other four.
///
/// **Main thread only, and never from inside a command.** See `reconcile`.
pub fn sync(app: &AppHandle) -> Result<(), String> {
    sync_layer(app, None)
}

/// Runs `work` on the event loop's own turn and waits for what it answers.
///
/// This exists because of a deadlock, and the shape of it is worth keeping
/// written down. Building a window means `WebviewWindowBuilder::build`, which
/// creates a WebView2 and needs the main thread's message loop to pump while it
/// initialises. A synchronous `#[tauri::command]` is called *inline from the
/// IPC handler*, which WebView2 raises on that same main thread — so a command
/// that built a window was asking the message loop to service a new webview
/// from inside a callback the message loop had not finished dispatching. The
/// pump kept answering `WM_NULL`, so the process looked alive and `Responding`
/// stayed true, while every further command queued behind one that would never
/// return. What the user saw was the whole app freezing the moment a card was
/// switched on, with the half-built window left invisible at its opening size.
///
/// Startup never hit it because `setup` runs before the event loop starts,
/// which is exactly why this was only ever reachable through Settings.
///
/// The caller must be on a worker — every user of this is `(async)` — because
/// the wait below is a main thread the caller is not allowed to be.
fn on_main<T, F>(app: &AppHandle, work: F) -> Result<T, String>
where
    F: FnOnce(&AppHandle) -> T + Send + 'static,
    T: Send + 'static,
{
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        // A receiver that has gone away means the caller gave up; the work is
        // still worth doing, so the result is simply dropped.
        let _ = tx.send(work(&handle));
    })
    .map_err(|e| format!("could not reach the main thread: {e}"))?;

    rx.recv()
        .map_err(|_| "the main thread went away before the widgets were reconciled".to_string())
}

/// Reconciles the desktop from a command, on the event loop's own turn.
///
/// The only entry point the `#[tauri::command(async)]` pair below may use.
fn reconcile(app: &AppHandle, layer: Option<bool>) -> Result<(), String> {
    on_main(app, move |app| sync_layer(app, layer))?
}

/// Which cards the desktop should be showing.
///
/// `layer` overrides the config's own switch, and exists because the two can
/// legitimately disagree for the width of one call: the frontend's toggle asks
/// the windows to move *and* writes the flag, and it does not get to choose
/// which lands first. Reading the flag back off disk regardless was a real bug
/// — switching the layer on called this while the file still said off, so it
/// computed "no cards wanted" and closed everything instead of opening it, and
/// the widgets did not appear until the next launch.
fn wanted_cards(cfg: &config::FluxConfig, layer: Option<bool>) -> Vec<String> {
    if layer.unwrap_or(cfg.widgets) {
        cfg.widget_cards.clone()
    } else {
        Vec::new()
    }
}

fn sync_layer(app: &AppHandle, layer: Option<bool>) -> Result<(), String> {
    let cfg = config::config_path(app).and_then(|path| config::load(&path))?;

    let wanted = wanted_cards(&cfg, layer);

    // Close first, so a card switched off releases its window before anything
    // else is placed — otherwise a new card can land under one on its way out.
    for (label, window) in app.webview_windows() {
        let Some(card) = label.strip_prefix(LABEL_PREFIX) else {
            continue;
        };
        if !wanted.iter().any(|w| w == card) {
            CLOSING
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(label.clone());
            if let Err(e) = window.close() {
                tracing::warn!("flux: could not close the {card} widget: {e}");
                // The window is still up, so this was not an intentional close
                // after all: a stale marker would make a later crash of this
                // card, re-enabled, look deliberate and leave it unrecovered.
                CLOSING
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&label);
            }
        }
    }

    for (slot, card) in wanted.iter().enumerate() {
        if app.get_webview_window(&label_for(card)).is_some() {
            continue;
        }
        if let Err(e) = open_card(app, card, slot, &cfg) {
            tracing::warn!("flux: could not open the {card} widget: {e}");
        }
    }

    apply_glass(app, &cfg);
    Ok(())
}

/// The widget theme whose panes are frosted glass. While the launcher follows
/// it, the launcher's window is given Windows' own acrylic, so everything
/// behind the launcher is blurred. A page cannot blur the desktop under a
/// transparent window; only the compositor can.
///
/// The widgets do not get it. Acrylic is drawn over a window's whole
/// rectangle, which leaves a square of frost behind a rounded card, and the
/// older blur renders black on a transparent window. Neither honoured a
/// rounded window region when tried.
const GLASS_THEME: &str = "aura";

/// Whether the launcher has the blur now, so a config change that does not
/// touch the theme does not set it again.
static LAUNCHER_GLASS: std::sync::Mutex<Option<bool>> = std::sync::Mutex::new(None);

/// For a launcher window that has just been rebuilt: it is a new window with
/// no effect, whatever the old one had.
pub fn glass_after_rebuild(app: &AppHandle) {
    *LAUNCHER_GLASS.lock().unwrap_or_else(|e| e.into_inner()) = None;
    refresh_glass(app);
}

/// Re-reads the config and brings the launcher's blur in line with it.
pub fn refresh_glass(app: &AppHandle) {
    if let Ok(cfg) = config::config_path(app).and_then(|path| config::load(&path)) {
        apply_glass(app, &cfg);
    }
}

fn apply_glass(app: &AppHandle, cfg: &config::FluxConfig) {
    use tauri::window::{Color, Effect, EffectsBuilder};

    let Some(window) = app.get_webview_window("main") else {
        // A launcher that has gone comes back as a new window with no effect.
        *LAUNCHER_GLASS.lock().unwrap_or_else(|e| e.into_inner()) = None;
        return;
    };
    let want = cfg.widget_theme == GLASS_THEME && cfg.launcher_follows_widgets;
    if *LAUNCHER_GLASS.lock().unwrap_or_else(|e| e.into_inner()) == Some(want) {
        return;
    }
    let outcome = if want {
        window.set_effects(
            EffectsBuilder::new()
                .effect(Effect::Acrylic)
                // Barely tinted: the panes bring their own colour, and a heavy
                // tint here would grey the blur under them.
                .color(Color(16, 18, 40, 28))
                .build(),
        )
    } else {
        window.set_effects(None)
    };
    match outcome {
        Ok(()) => *LAUNCHER_GLASS.lock().unwrap_or_else(|e| e.into_inner()) = Some(want),
        Err(e) => tracing::warn!("flux: could not set the launcher's blur: {e}"),
    }
}

/// Where a card was left, but only if that spot still exists.
///
/// A saved position can outlive the screen it was saved on. Unplug a monitor,
/// change one's scaling, or move it in Display Settings, and the coordinates
/// that were over glass yesterday are over nothing today — physical screen
/// space is not contiguous when two monitors run at different scale factors,
/// so there are real holes between them. Windows will not leave a window in
/// one: it drags it back onto a screen, and the card turns up somewhere its
/// owner never put it, looking like it moved on its own.
///
/// Treating a stale spot as no spot puts the card back in the column instead,
/// which is at least somewhere the user can find it.
fn placed_at(
    window: &tauri::WebviewWindow,
    cfg: &config::FluxConfig,
    card: &str,
) -> Option<[f64; 2]> {
    let [x, y] = cfg.widget_pos.get(card).copied()?;

    // A monitor list we cannot read is not evidence the spot is bad.
    let Ok(monitors) = window.available_monitors() else {
        return Some([x, y]);
    };

    let lands_on_a_screen = monitors.iter().any(|monitor| {
        let corner = monitor.position();
        let size = monitor.size();
        let (left, top) = (f64::from(corner.x), f64::from(corner.y));
        x >= left
            && x < left + f64::from(size.width)
            && y >= top
            && y < top + f64::from(size.height)
    });

    lands_on_a_screen.then_some([x, y])
}

/// What every Flux window passes to WebView2.
///
/// `--process-per-site` puts the launcher and the cards in one renderer
/// process. Each window used to get its own, at about 30 MB apiece for pages
/// that share one origin and one bundle: seven renderers held 214 MB where one
/// holds 65. Measured on the release build, opening the launcher and typing in
/// it are no slower for it.
///
/// The first part is Tauri's own default, which passing anything replaces.
///
/// Must match `additionalBrowserArgs` in `tauri.conf.json` exactly. Windows
/// that share a data folder share one browser process, and WebView2 refuses to
/// create a window whose arguments differ from the ones that process was
/// started with. A test holds the two together.
pub(crate) const BROWSER_ARGS: &str =
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --process-per-site";

/// One card, in one window.
fn open_card(
    app: &AppHandle,
    card: &str,
    slot: usize,
    cfg: &config::FluxConfig,
) -> Result<(), String> {
    // `?view=widget&card=…` rather than a separate HTML entry point: one bundle,
    // one dev server, and `main.tsx` picks the card off the query string. A
    // second entry would mean a second Vite input and a second copy of the theme.
    let url = format!("index.html?view=widget&card={card}&slot={slot}");
    let window = WebviewWindowBuilder::new(app, label_for(card), WebviewUrl::App(url.into()))
        .title(format!("Flux · {card}"))
        .additional_browser_args(BROWSER_ARGS)
        .inner_size(WIDTH, HEIGHT)
        // Resizable, even though nothing offers a handle: the window has no
        // decorations, so there is no edge to drag — but a window created
        // non-resizable refuses the programmatic sizing a card does when it
        // measures itself, and everything past the first line stayed clipped.
        .resizable(true)
        // Resizable but not maximizable: the card is the whole drag region, and
        // a double-click on a drag region is Tauri's toggle-maximize — which on
        // a widget means the clock suddenly filling the screen.
        .maximizable(false)
        .decorations(false)
        .transparent(true)
        .background_color(tauri::window::Color(0, 0, 0, 0))
        // No system backdrop. A transparent window on Windows 11 otherwise
        // gets one by default, and it is drawn across the whole window rect —
        // which is the haze that sat around every rounded card, a good deal
        // larger than the card itself. An empty effects list turns it off.
        .effects(tauri::utils::config::WindowEffectsConfig {
            effects: Vec::new(),
            state: None,
            radius: None,
            color: None,
        })
        .shadow(false)
        .skip_taskbar(true)
        // The three that make these furniture rather than apps: they sit under
        // everything, they never take focus from what you are typing into, and
        // they are not in the Alt+Tab list.
        .always_on_bottom(true)
        .focused(false)
        .visible(false)
        .build()
        .map_err(|e| format!("could not create the window: {e}"))?;

    // Where the user left this card. Physical pixels, not logical: this webview
    // lays out at a different scale than the window manager reports — measured
    // at 1.22x on the machine this was built on — so a logical round trip loses
    // that factor and the card drifts and clips. Physical is the one unit both
    // sides agree on, so a card sizes, places and reports itself in it.
    //
    // A card that has never been moved is placed by `reflow`, once it has
    // measured itself — only the card knows how tall it has become, and a
    // column of guesses is a column that overlaps.
    match placed_at(&window, cfg, card) {
        Some([x, y]) => {
            if let Err(e) = window.set_position(tauri::PhysicalPosition::new(x, y)) {
                tracing::warn!(
                    "flux: could not place the {card} widget ({e}); leaving it where it landed"
                );
            }
        }
        None if cfg.widget_pos.contains_key(card) => {
            tracing::warn!(
                "flux: the {card} widget's saved spot is off every screen; stacking it instead"
            );
        }
        None => {}
    }

    // Every resize re-flows the unplaced ones. The cards settle a beat after
    // they open — the launch strip grows when the app index lands — so the
    // stack cannot be laid out once and left.
    let handle = app.clone();
    // The label, not the window: a window kept inside its own handler is a
    // cycle that outlives it.
    let label = window.label().to_string();
    window.on_window_event(move |event| match event {
        WindowEvent::Resized(_) => {
            if let Some(w) = handle.get_webview_window(&label) {
                crate::widget_shape::apply(&w);
            }
            reflow(&handle);
        }
        WindowEvent::Destroyed => crate::widget_shape::forget(&label),
        _ => {}
    });

    window.show().map_err(|e| e.to_string())
}

/// Stacks every never-moved card down the right edge of its monitor, in the
/// order Settings lists them, using the height each one has actually taken.
/// Cards the user has dragged are left exactly where they are — and they are
/// skipped in the running total too, because a card that has been moved is no
/// longer part of the column.
fn reflow(app: &AppHandle) {
    let Ok(cfg) = config::config_path(app).and_then(|path| config::load(&path)) else {
        return;
    };

    let mut y: Option<f64> = None;
    for card in &cfg.widget_cards {
        let Some(window) = app.get_webview_window(&label_for(card)) else {
            continue;
        };
        // A card the user has placed keeps its spot and is not part of the
        // column — unless that spot no longer lands on a screen, in which case
        // it is treated as unplaced, exactly as it is when the window opens.
        if placed_at(&window, &cfg, card).is_some() {
            continue;
        }
        let (Ok(monitor), Ok(size)) = (window.current_monitor(), window.outer_size()) else {
            continue;
        };
        let Some(monitor) = monitor else { continue };

        let scale = monitor.scale_factor();
        let top = y.unwrap_or(f64::from(monitor.position().y) + MARGIN * scale);
        let x = f64::from(monitor.position().x) + f64::from(monitor.size().width)
            - f64::from(size.width)
            - MARGIN * scale;

        if let Err(e) = window.set_position(tauri::PhysicalPosition::new(x, top)) {
            tracing::warn!("flux: could not stack the {card} widget: {e}");
        }
        y = Some(top + f64::from(size.height) + GAP * scale);
    }
}

/// Remembers where a card was dragged to.
///
/// Read-modify-write against the config file rather than taking a whole
/// `FluxConfig` the way `set_config` does: a widget window holds no copy of the
/// user's settings, and posting a stale one back would quietly revert whatever
/// Settings changed while the card was on screen.
#[tauri::command(async)]
pub fn set_widget_position(app: AppHandle, card: String, x: f64, y: f64) -> Result<(), String> {
    let path = config::config_path(&app)?;
    config::update(&path, |cfg| {
        cfg.widget_pos.insert(card, [x, y]);
        true
    })?;
    announce_change(&app);
    Ok(())
}

/// Remembers how big a card was pulled.
///
/// Separate from the position for the same reason it is separate from
/// `set_config`: a card knows its own size and nothing else, and the two
/// gestures land at different moments.
#[tauri::command(async)]
pub fn set_widget_scale(app: AppHandle, card: String, scale: f64) -> Result<(), String> {
    let path = config::config_path(&app)?;
    config::update(&path, |cfg| {
        cfg.widget_scale.insert(card, scale);
        true
    })?;
    announce_change(&app);
    Ok(())
}

/// Pins an app, or unpins one.
///
/// Read-modify-write against the file, like `set_widget_position` and for the
/// same reason: a widget holds the pin list from the moment its window opened,
/// and posting that whole list back would undo whatever Settings changed while
/// the card sat there. This way the card can only ever say "this one, on" or
/// "this one, off".
///
/// A request that changes nothing writes nothing — pinning what is already
/// pinned is not an error, it has simply already happened.
#[tauri::command(async)]
pub fn set_pin(app: AppHandle, path: String, pinned: bool) -> Result<(), String> {
    let cfg_path = config::config_path(&app)?;
    let changed = config::update(&cfg_path, |cfg| {
        match (pinned, cfg.pins.contains(&path)) {
            (true, false) => cfg.pins.push(path),
            (false, true) => cfg.pins.retain(|p| *p != path),
            _ => return false,
        }
        true
    })?;
    if changed {
        announce_change(&app);
    }
    Ok(())
}

/// The weather card's Connect button, and Settings' Disconnect.
///
/// A field of its own rather than part of setting a place: where the user is
/// and whether Flux may send that somewhere are two answers, and the card asks
/// for the second in so many words.
#[tauri::command(async)]
pub fn set_weather_connect(app: AppHandle, on: bool) -> Result<(), String> {
    let path = config::config_path(&app)?;
    config::update(&path, |cfg| {
        cfg.weather_connect = on;
        true
    })?;
    announce_change(&app);
    Ok(())
}

/// Sets how many tiles fit across the launch strip.
///
/// Read-modify-write like its neighbours: the widget holding this setting has
/// a copy of the config from the moment its window opened, and only this one
/// field is its to change.
///
/// The value is clamped on load rather than here, so a config edited by hand
/// is brought into range by the same rule that governs one edited by the card.
#[tauri::command(async)]
pub fn set_launch_columns(app: AppHandle, columns: usize) -> Result<(), String> {
    let path = config::config_path(&app)?;
    config::update(&path, |cfg| {
        cfg.launch_columns = columns;
        true
    })?;
    announce_change(&app);
    Ok(())
}

/// Which utilities the tools card draws.
///
/// Read-modify-write against the file like its neighbours, and `(async)` unlike
/// them: a command that touches the disk has no business on the thread that
/// pumps the message loop, which is the rule the rest of this tree already
/// follows and the ones above predate.
#[tauri::command(async)]
pub fn set_widget_tools(app: AppHandle, tools: Vec<String>) -> Result<(), String> {
    let path = config::config_path(&app)?;
    config::update(&path, |cfg| {
        cfg.widget_tools = tools;
        true
    })?;
    announce_change(&app);
    Ok(())
}

/// Turns the launch strip on its side.
#[tauri::command(async)]
pub fn set_launch_vertical(app: AppHandle, vertical: bool) -> Result<(), String> {
    let path = config::config_path(&app)?;
    config::update(&path, |cfg| {
        cfg.launch_vertical = vertical;
        true
    })?;
    announce_change(&app);
    Ok(())
}

/// Turns the whole layer on or off.
///
/// The config write is the frontend's, so this only moves windows — the two are
/// separate on purpose: a toggle that saved but did not open would be a lie the
/// next launch tells you about.
#[tauri::command(async)]
pub fn set_widgets(app: AppHandle, on: bool) -> Result<(), String> {
    // `on` rather than the config's copy of it, and that is the whole point of
    // the parameter: this is called by a switch that is also writing the flag,
    // and the write is not guaranteed to have landed yet. Trusting the file
    // here meant turning the layer on read "off", wanted nothing, and closed
    // every window it was being asked to open.
    reconcile(&app, Some(on))
}

/// Re-reads the config and reconciles the windows. Settings calls this after
/// changing which cards are on, so the desktop follows the switches live.
#[tauri::command(async)]
pub fn sync_widgets(app: AppHandle) -> Result<(), String> {
    reconcile(&app, None)
}

/// Opens Settings from a widget's context menu.
///
/// A widget grows no settings surface of its own — it asks for the one that
/// already exists, exactly as the tray's Settings item does.
#[tauri::command]
pub fn open_widget_settings(app: AppHandle) {
    crate::request_view(&app, crate::VIEW_SETTINGS);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_cards_start_webview2_with_the_launchers_arguments() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("valid config");
        assert_eq!(
            conf["app"]["windows"][0]["additionalBrowserArgs"],
            BROWSER_ARGS
        );
    }

    fn cfg(widgets: bool, cards: &[&str]) -> config::FluxConfig {
        config::FluxConfig {
            widgets,
            widget_cards: cards.iter().map(|c| c.to_string()).collect(),
            ..config::FluxConfig::default()
        }
    }

    /// With no override, the file decides — which is what startup and the
    /// per-card switches both want.
    #[test]
    fn the_config_decides_when_nothing_overrides_it() {
        assert_eq!(
            wanted_cards(&cfg(true, &["clock", "system"]), None),
            vec!["clock".to_string(), "system".to_string()]
        );
        assert!(wanted_cards(&cfg(false, &["clock"]), None).is_empty());
    }

    /// The regression, pinned. The layer switch calls this while its own write
    /// to the config may still be in flight, so a `true` override has to win
    /// over a file that still says `false` — reading the file instead meant the
    /// switch closed every window it was supposed to open, and the widgets did
    /// not appear until the app was restarted.
    #[test]
    fn switching_the_layer_on_beats_a_config_that_has_not_caught_up() {
        assert_eq!(
            wanted_cards(&cfg(false, &["clock", "weather"]), Some(true)),
            vec!["clock".to_string(), "weather".to_string()],
            "turning the layer on must open the cards even if the flag is not written yet"
        );
    }

    /// And the other direction, for the same reason.
    #[test]
    fn switching_the_layer_off_beats_a_config_that_still_says_on() {
        assert!(wanted_cards(&cfg(true, &["clock"]), Some(false)).is_empty());
    }

    /// An override says whether the layer is up, never which cards are on it.
    #[test]
    fn an_override_never_invents_cards() {
        assert!(wanted_cards(&cfg(false, &[]), Some(true)).is_empty());
    }
}
