use std::collections::HashMap;
use std::sync::Mutex;

use serde::Deserialize;
use tauri::{AppHandle, Manager};
use windows::Win32::Foundation::{HWND, RECT, SIZE};
use windows::Win32::Graphics::Dwm::{
    DwmQueryThumbnailSourceSize, DwmRegisterThumbnail, DwmUnregisterThumbnail,
    DwmUpdateThumbnailProperties, DWM_THUMBNAIL_PROPERTIES, DWM_TNP_RECTDESTINATION,
    DWM_TNP_SOURCECLIENTAREAONLY, DWM_TNP_VISIBLE,
};

/// One tile's slot in the overlay, in physical pixels of the overlay window's
/// client area. `source` is the window to preview, as the same `isize` HWND
/// `get_active_apps` hands out.
#[derive(Deserialize)]
pub struct PreviewRect {
    pub source: isize,
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

/// The live DWM thumbnail registrations, keyed by source HWND.
///
/// DWM thumbnails are the taskbar-preview machinery: the compositor draws the
/// *live* source window into a rectangle of ours — no polling, no pixel copies,
/// no frames crossing the IPC bridge. `capture_window` stays for Mission
/// Control, which wants a frozen grid; this strip wants motion.
///
/// Poison-tolerant like the other overlay locks: a panic can leave nothing
/// half-written here worse than a stale thumbnail, which the next set replaces.
static THUMBS: Mutex<Option<HashMap<isize, isize>>> = Mutex::new(None);

fn overlay_hwnd(app: &AppHandle) -> Result<HWND, String> {
    let window = app
        .get_webview_window("main")
        .ok_or("no main window to draw previews on")?;
    let hwnd = window.hwnd().map_err(|e| format!("no hwnd: {e}"))?;
    Ok(HWND(hwnd.0))
}

/// `slot`, shrunk to the source's aspect ratio and centred.
///
/// DWM stretches the source to fill the destination rect exactly, so a 4:3
/// window in a 16:10 slot would be drawn wider than it is — the one visual
/// mistake a "live" preview cannot afford, because it looks broken in motion.
fn aspect_fit(slot: &PreviewRect, source: SIZE) -> RECT {
    let (sw, sh) = (source.cx.max(1) as f64, source.cy.max(1) as f64);
    let scale = (slot.w as f64 / sw).min(slot.h as f64 / sh);
    let w = (sw * scale) as i32;
    let h = (sh * scale) as i32;
    let x = slot.x + (slot.w - w) / 2;
    let y = slot.y + (slot.h - h) / 2;
    RECT { left: x, top: y, right: x + w, bottom: y + h }
}

fn update(thumb: isize, slot: &PreviewRect) {
    // A source that will not answer keeps the whole slot; the thumbnail still
    // draws, just possibly letterboxed wrong until the next set.
    let source = unsafe { DwmQueryThumbnailSourceSize(thumb) }.unwrap_or_default();
    let rc = if source.cx > 0 {
        aspect_fit(slot, source)
    } else {
        RECT { left: slot.x, top: slot.y, right: slot.x + slot.w, bottom: slot.y + slot.h }
    };
    let props = DWM_THUMBNAIL_PROPERTIES {
        dwFlags: DWM_TNP_RECTDESTINATION | DWM_TNP_VISIBLE | DWM_TNP_SOURCECLIENTAREAONLY,
        rcDestination: rc,
        fVisible: true.into(),
        // The client area, not the whole window: a strip of title bars says
        // less than a strip of content, at this size.
        fSourceClientAreaOnly: true.into(),
        ..Default::default()
    };
    if let Err(e) = unsafe { DwmUpdateThumbnailProperties(thumb, &props) } {
        eprintln!("flux: thumbnail update failed ({e})");
    }
}

fn unregister(thumb: isize) {
    if let Err(e) = unsafe { DwmUnregisterThumbnail(thumb) } {
        eprintln!("flux: thumbnail unregister failed ({e})");
    }
}

/// Replaces the registered previews with exactly `rects`.
///
/// Idempotent per source: an already-registered window is moved, not
/// re-registered, so calling this on every scroll or relayout is cheap — DWM
/// does no work beyond remembering the new rectangle.
#[tauri::command]
pub fn set_window_previews(app: AppHandle, rects: Vec<PreviewRect>) -> Result<(), String> {
    let dest = overlay_hwnd(&app)?;
    let mut guard = THUMBS.lock().unwrap_or_else(|e| e.into_inner());
    let thumbs = guard.get_or_insert_with(HashMap::new);

    let wanted: std::collections::HashSet<isize> = rects.iter().map(|r| r.source).collect();
    thumbs.retain(|source, thumb| {
        let keep = wanted.contains(source);
        if !keep {
            unregister(*thumb);
        }
        keep
    });

    for slot in &rects {
        let thumb = match thumbs.get(&slot.source) {
            Some(existing) => *existing,
            None => {
                let registered = unsafe {
                    DwmRegisterThumbnail(dest, HWND(slot.source as *mut _))
                };
                match registered {
                    Ok(handle) => {
                        thumbs.insert(slot.source, handle);
                        handle
                    }
                    Err(e) => {
                        // The window closed between the poll and this call —
                        // ordinary. Its tile keeps the icon.
                        eprintln!("flux: thumbnail register failed for {} ({e})", slot.source);
                        continue;
                    }
                }
            }
        };
        update(thumb, slot);
    }
    Ok(())
}

/// Drops every preview. Called when the strip unmounts or the overlay hides;
/// a thumbnail left registered on a hidden window costs nothing, but one left
/// pointing at a closed window is a handle leak with no owner.
#[tauri::command]
pub fn clear_window_previews() -> Result<(), String> {
    let mut guard = THUMBS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(thumbs) = guard.take() {
        for (_, thumb) in thumbs {
            unregister(thumb);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aspect_fit_letterboxes_a_wide_source() {
        let slot = PreviewRect { source: 0, x: 100, y: 100, w: 160, h: 160 };
        let rc = aspect_fit(&slot, SIZE { cx: 1600, cy: 800 });
        assert_eq!((rc.right - rc.left, rc.bottom - rc.top), (160, 80));
        assert_eq!(rc.top, 140, "centred vertically");
        assert_eq!(rc.left, 100);
    }

    #[test]
    fn aspect_fit_pillarboxes_a_tall_source() {
        let slot = PreviewRect { source: 0, x: 0, y: 0, w: 160, h: 100 };
        let rc = aspect_fit(&slot, SIZE { cx: 500, cy: 1000 });
        assert_eq!((rc.right - rc.left, rc.bottom - rc.top), (50, 100));
        assert_eq!(rc.left, 55, "centred horizontally");
    }

    #[test]
    fn aspect_fit_survives_a_zero_size_source() {
        let slot = PreviewRect { source: 0, x: 0, y: 0, w: 160, h: 100 };
        let rc = aspect_fit(&slot, SIZE { cx: 0, cy: 0 });
        assert!(rc.right > rc.left && rc.bottom > rc.top);
    }
}
