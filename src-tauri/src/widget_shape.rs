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

static SHAPES: Mutex<Option<HashMap<String, Shape>>> = Mutex::new(None);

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
        CreateEllipticRgn, CreateRoundRectRgn, SetWindowRgn, HRGN,
    };

    let shape = SHAPES
        .lock()
        .ok()
        .and_then(|s| s.as_ref()?.get(window.label()).cloned());
    let Ok(hwnd) = window.hwnd() else { return };
    // Tauri links its own copy of the `windows` crate, so its HWND is a
    // different type from ours.
    let hwnd = windows::Win32::Foundation::HWND(hwnd.0 as _);
    let size = window
        .inner_size()
        .map(|s| (s.width as i32, s.height as i32))
        .unwrap_or((0, 0));
    let region = shape.and_then(|s| region_for(&s.shape, s.radius, s.rect, size));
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
        // The system owns the region from here, including on failure of the
        // call; a null region removes any region the window had.
        if SetWindowRgn(hwnd, Some(hrgn), true) == 0 {
            tracing::warn!("flux: could not shape the {} widget", window.label());
        }
    }
}

/// Forgets a window's shape when it closes.
pub fn forget(label: &str) {
    if let Ok(mut s) = SHAPES.lock() {
        if let Some(map) = s.as_mut() {
            map.remove(label);
        }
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
    if let Ok(mut s) = SHAPES.lock() {
        s.get_or_insert_with(HashMap::new).insert(
            window.label().to_string(),
            Shape {
                shape,
                radius,
                rect,
            },
        );
    }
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
