//! The click area of a shaped widget card (theme builder piece 4).
//!
//! The page is the source of truth: it reads `--w-shape` and the card's corner
//! radius and sends them from the same `fit()` that sizes the window. Rust keeps
//! the last values per window and applies them with `SetWindowRgn`, again on
//! every resize. `rect` removes the region, so the window is the plain
//! rectangle it always was.
//!
//! Rejected: `WM_NCHITTEST` answering `HTTRANSPARENT` never runs over the page
//! (the pointer lands on WebView2's child window, and it only passes clicks
//! within one thread), and toggling `set_ignore_cursor_events` from the page
//! cannot turn itself back on, since the page gets no pointer events while
//! ignored.

use std::collections::HashMap;
use std::sync::Mutex;

use tauri::{AppHandle, Manager, WebviewWindow};

/// The rim past the drawn outline, so the edge's anti-aliased pixels are kept.
const RIM: f64 = 2.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind {
    Ellipse,
    Round { diameter: i32 },
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Region {
    pub kind: Kind,
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[derive(Debug, Clone)]
struct Shape {
    shape: String,
    radius: f64,
    rect: [f64; 4],
}

#[derive(Default)]
struct State {
    /// What each page last sent.
    shapes: HashMap<String, Shape>,
    /// What each window was last given, so a resize that changes nothing (every
    /// one, for a plain card) skips `SetWindowRgn` and the repaint it forces.
    applied: HashMap<String, Option<Region>>,
}

static STATE: Mutex<Option<State>> = Mutex::new(None);

/// The state, whatever a panic elsewhere left in it: a shape is a value to
/// overwrite, never a half-done change.
fn state() -> std::sync::MutexGuard<'static, Option<State>> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

/// The region for one card, or `None` for a plain rectangular window.
pub fn region_for(shape: &str, radius: f64, rect: [f64; 4], window: (i32, i32)) -> Option<Region> {
    let [x, y, w, h] = rect;
    if ![x, y, w, h].iter().all(|v| v.is_finite()) || w <= 0.0 || h <= 0.0 {
        return None;
    }
    let kind = match shape {
        "circle" => Kind::Ellipse,
        "rounded" => {
            let max = w.min(h) / 2.0;
            let r = if radius.is_finite() {
                radius.clamp(0.0, max)
            } else {
                max
            };
            Kind::Round {
                diameter: (2.0 * (r + RIM)).round() as i32,
            }
        }
        _ => return None,
    };
    let clamp = |v: f64, hi: i32| (v as i32).clamp(0, hi + 1);
    Some(Region {
        kind,
        left: clamp((x - RIM).floor(), window.0),
        top: clamp((y - RIM).floor(), window.1),
        right: clamp((x + w + RIM).ceil() + 1.0, window.0),
        bottom: clamp((y + h + RIM).ceil() + 1.0, window.1),
    })
}

/// Applies the remembered shape to `window`, or removes the region.
pub fn apply(window: &WebviewWindow) {
    use windows::Win32::Graphics::Gdi::{
        CreateEllipticRgn, CreateRoundRectRgn, DeleteObject, SetWindowRgn, HRGN,
    };

    let label = window.label().to_string();
    let shape = state().as_ref().and_then(|s| s.shapes.get(&label).cloned());
    let Ok(hwnd) = window.hwnd() else { return };
    // Tauri links its own copy of the `windows` crate, so its HWND is a
    // different type from ours.
    let hwnd = windows::Win32::Foundation::HWND(hwnd.0 as _);
    let size = window
        .inner_size()
        .map(|s| (s.width as i32, s.height as i32))
        .unwrap_or((0, 0));
    let region = shape.and_then(|s| region_for(&s.shape, s.radius, s.rect, size));
    {
        let mut guard = state();
        let applied = &mut guard.get_or_insert_with(State::default).applied;
        // A window never given one has no region, which is what `None` asks for.
        if applied.get(&label).copied().unwrap_or(None) == region {
            return;
        }
        applied.insert(label.clone(), region);
    }
    unsafe {
        let hrgn = match region {
            None => HRGN::default(),
            Some(Region {
                kind: Kind::Ellipse,
                left,
                top,
                right,
                bottom,
            }) => CreateEllipticRgn(left, top, right, bottom),
            Some(Region {
                kind: Kind::Round { diameter },
                left,
                top,
                right,
                bottom,
            }) => CreateRoundRectRgn(left, top, right, bottom, diameter, diameter),
        };
        if region.is_some() && hrgn.is_invalid() {
            tracing::warn!("flux: could not make the {label} widget's region");
            forget_applied(&label);
            return;
        }
        // On success the system owns the region; on failure it is still ours.
        // A null region removes any region the window had.
        if SetWindowRgn(hwnd, Some(hrgn), true) == 0 {
            tracing::warn!("flux: could not shape the {label} widget");
            if !hrgn.is_invalid() {
                let _ = DeleteObject(hrgn.into());
            }
            forget_applied(&label);
        }
    }
}

/// So the next resize tries again rather than trusting a call that failed.
fn forget_applied(label: &str) {
    if let Some(s) = state().as_mut() {
        s.applied.remove(label);
    }
}

/// Forgets a window's shape when it closes.
pub fn forget(label: &str) {
    if let Some(s) = state().as_mut() {
        s.shapes.remove(label);
        s.applied.remove(label);
    }
}

/// Sent by a widget page whenever it fits its window: the card's shape, its
/// corner radius and its rectangle, all in physical pixels relative to the window.
#[tauri::command]
pub fn set_widget_shape(
    app: AppHandle,
    window: WebviewWindow,
    shape: String,
    radius: f64,
    rect: [f64; 4],
) {
    state().get_or_insert_with(State::default).shapes.insert(
        window.label().to_string(),
        Shape {
            shape,
            radius,
            rect,
        },
    );
    let label = window.label().to_string();
    let handle = app.clone();
    if let Err(e) = app.run_on_main_thread(move || {
        if let Some(w) = handle.get_webview_window(&label) {
            apply(&w);
        }
    }) {
        tracing::warn!("flux: could not shape a widget: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const WIN: (i32, i32) = (400, 300);

    #[test]
    fn rect_and_unknown_shapes_have_no_region() {
        assert_eq!(
            region_for("rect", 20.0, [0.0, 0.0, 400.0, 300.0], WIN),
            None
        );
        assert_eq!(
            region_for("hexagon", 20.0, [0.0, 0.0, 400.0, 300.0], WIN),
            None
        );
        assert_eq!(region_for("", 20.0, [0.0, 0.0, 400.0, 300.0], WIN), None);
    }

    #[test]
    fn a_circle_is_the_inscribed_ellipse_two_pixels_out() {
        assert_eq!(
            region_for("circle", 0.0, [10.0, 10.0, 200.0, 120.0], WIN),
            Some(Region {
                kind: Kind::Ellipse,
                left: 8,
                top: 8,
                right: 213,
                bottom: 133
            }),
        );
    }

    #[test]
    fn a_rounded_card_gets_its_corner_diameter() {
        assert_eq!(
            region_for("rounded", 26.0, [0.0, 0.0, 360.0, 200.0], WIN),
            Some(Region {
                kind: Kind::Round { diameter: 56 },
                left: 0,
                top: 0,
                right: 363,
                bottom: 203
            }),
        );
    }

    #[test]
    fn the_radius_is_clamped_to_half_the_smaller_side() {
        let r = region_for("rounded", 999.0, [0.0, 0.0, 100.0, 60.0], WIN).unwrap();
        assert_eq!(r.kind, Kind::Round { diameter: 64 });
    }

    #[test]
    fn the_region_never_leaves_the_window() {
        let r = region_for("circle", 0.0, [0.0, 0.0, 400.0, 300.0], WIN).unwrap();
        assert_eq!((r.left, r.top, r.right, r.bottom), (0, 0, 401, 301));
    }

    #[test]
    fn nonsense_numbers_mean_no_region() {
        assert_eq!(
            region_for("circle", 0.0, [f64::NAN, 0.0, 10.0, 10.0], WIN),
            None
        );
        assert_eq!(region_for("circle", 0.0, [0.0, 0.0, 0.0, 10.0], WIN), None);
        assert_eq!(
            region_for("rounded", f64::INFINITY, [0.0, 0.0, 10.0, 10.0], WIN)
                .unwrap()
                .kind,
            Kind::Round { diameter: 14 }
        );
    }
}
