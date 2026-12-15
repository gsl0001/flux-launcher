//! A small, soft desktop wallpaper crop for the Liquid launcher.
//! The composite is cached by monitor geometry, wallpaper files, fit, and colour.

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::SystemTime;

use image::{imageops, imageops::FilterType, Rgb, RgbImage};
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_ALL};
use windows::Win32::UI::Shell::{
    DesktopWallpaper, IDesktopWallpaper, DESKTOP_WALLPAPER_POSITION, DWPOS_CENTER, DWPOS_FIT,
    DWPOS_SPAN, DWPOS_STRETCH, DWPOS_TILE,
};

use crate::actions::ComGuard;

const BACKDROP_MAX_SIDE: u32 = 480;

#[derive(Clone, PartialEq, Debug)]
struct Monitor {
    rect: (i32, i32, i32, i32),
    path: Option<PathBuf>,
    modified: Option<SystemTime>,
}

#[derive(Clone, PartialEq, Debug)]
struct Layout {
    monitors: Vec<Monitor>,
    position: i32,
    background: [u8; 3],
}

struct Composite {
    layout: Layout,
    /// Top-left of the virtual screen, in physical pixels: where pixel (0, 0)
    /// of `image` sits on the desktop.
    origin: (i32, i32),
    image: RgbImage,
}

struct WallpaperCache {
    composite: Option<Composite>,
    revision: u32,
}

static CACHE: Mutex<WallpaperCache> = Mutex::new(WallpaperCache {
    composite: None,
    revision: 0,
});

fn take_string(p: PWSTR) -> Option<String> {
    if p.is_null() {
        return None;
    }
    let s = unsafe { p.to_string() }.ok();
    unsafe { CoTaskMemFree(Some(p.0 as *const _)) };
    s
}

/// What Windows says the desktop looks like right now.
fn read_layout() -> Result<Layout, String> {
    let _com = ComGuard::new();
    let wall: IDesktopWallpaper = unsafe { CoCreateInstance(&DesktopWallpaper, None, CLSCTX_ALL) }
        .map_err(|e| e.to_string())?;

    let count = unsafe { wall.GetMonitorDevicePathCount() }.map_err(|e| e.to_string())?;
    let mut monitors = Vec::new();
    for i in 0..count {
        let Some(id) =
            take_string(unsafe { wall.GetMonitorDevicePathAt(i) }.map_err(|e| e.to_string())?)
        else {
            continue;
        };
        let wide: Vec<u16> = id.encode_utf16().chain(Some(0)).collect();
        let id = PCWSTR(wide.as_ptr());
        // A monitor that is listed but detached has no rectangle; it is not
        // part of the desktop, so it is not part of the picture.
        let Ok(r) = (unsafe { wall.GetMonitorRECT(id) }) else {
            continue;
        };
        if r.right <= r.left || r.bottom <= r.top {
            continue;
        }
        let path = unsafe { wall.GetWallpaper(id) }
            .ok()
            .and_then(take_string)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from);
        let modified = path
            .as_ref()
            .and_then(|p| std::fs::metadata(p).ok())
            .and_then(|m| m.modified().ok());
        monitors.push(Monitor {
            rect: (r.left, r.top, r.right, r.bottom),
            path,
            modified,
        });
    }
    if monitors.is_empty() {
        return Err("no monitors".into());
    }

    let position = unsafe { wall.GetPosition() }.map(|p| p.0).unwrap_or(4);
    // COLORREF is 0x00BBGGRR.
    let c = unsafe { wall.GetBackgroundColor() }
        .map(|c| c.0)
        .unwrap_or(0);
    let background = [
        (c & 0xff) as u8,
        ((c >> 8) & 0xff) as u8,
        ((c >> 16) & 0xff) as u8,
    ];

    Ok(Layout {
        monitors,
        position,
        background,
    })
}

/// The picture Windows itself last rendered for the desktop. It is always a
/// JPEG, whatever the original was, so it is the fallback when the original is
/// a format this build cannot decode.
fn transcoded() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    let p = PathBuf::from(appdata).join("Microsoft\\Windows\\Themes\\TranscodedWallpaper");
    p.exists().then_some(p)
}

fn decode(path: &PathBuf) -> Option<RgbImage> {
    let open = |p: &PathBuf| {
        image::ImageReader::open(p)
            .ok()?
            .with_guessed_format()
            .ok()?
            .decode()
            .ok()
            .map(|i| i.to_rgb8())
    };
    open(path).or_else(|| transcoded().and_then(|t| open(&t)))
}

/// Draw `src` into the `rect` of `dst` (rect in `dst`'s own pixels) the way
/// the given wallpaper position does.
fn place(
    dst: &mut RgbImage,
    src: &RgbImage,
    rect: (i64, i64, u32, u32),
    position: DESKTOP_WALLPAPER_POSITION,
) {
    let (rx, ry, rw, rh) = rect;
    let (sw, sh) = (src.width() as f64, src.height() as f64);
    if sw == 0.0 || sh == 0.0 || rw == 0 || rh == 0 {
        return;
    }

    if position == DWPOS_TILE {
        let mut y = 0i64;
        while y < rh as i64 {
            let mut x = 0i64;
            while x < rw as i64 {
                blit(dst, src, (rx + x, ry + y), (rx, ry, rw, rh));
                x += src.width() as i64;
            }
            y += src.height() as i64;
        }
        return;
    }

    let (w, h) = match position {
        p if p == DWPOS_CENTER => (sw, sh),
        p if p == DWPOS_STRETCH => (rw as f64, rh as f64),
        p if p == DWPOS_FIT => {
            let k = (rw as f64 / sw).min(rh as f64 / sh);
            (sw * k, sh * k)
        }
        // Fill, Span and anything newer: cover the rectangle, cropping the
        // overflow evenly from both sides.
        _ => {
            let k = (rw as f64 / sw).max(rh as f64 / sh);
            (sw * k, sh * k)
        }
    };
    let (w, h) = (w.round().max(1.0) as u32, h.round().max(1.0) as u32);
    let scaled;
    let pic = if (w, h) == (src.width(), src.height()) {
        src
    } else {
        scaled = imageops::resize(src, w, h, FilterType::Triangle);
        &scaled
    };
    let at = (
        rx + (rw as i64 - w as i64) / 2,
        ry + (rh as i64 - h as i64) / 2,
    );
    blit(dst, pic, at, (rx, ry, rw, rh));
}

/// Copy `src` with its top-left at `at`, clipped to `clip` and to `dst`.
fn blit(dst: &mut RgbImage, src: &RgbImage, at: (i64, i64), clip: (i64, i64, u32, u32)) {
    let x0 = at.0.max(clip.0).max(0);
    let y0 = at.1.max(clip.1).max(0);
    let x1 = (at.0 + src.width() as i64)
        .min(clip.0 + clip.2 as i64)
        .min(dst.width() as i64);
    let y1 = (at.1 + src.height() as i64)
        .min(clip.1 + clip.3 as i64)
        .min(dst.height() as i64);
    for y in y0..y1 {
        for x in x0..x1 {
            let p = *src.get_pixel((x - at.0) as u32, (y - at.1) as u32);
            dst.put_pixel(x as u32, y as u32, p);
        }
    }
}

fn compose(layout: &Layout) -> Composite {
    let left = layout.monitors.iter().map(|m| m.rect.0).min().unwrap_or(0);
    let top = layout.monitors.iter().map(|m| m.rect.1).min().unwrap_or(0);
    let right = layout.monitors.iter().map(|m| m.rect.2).max().unwrap_or(1);
    let bottom = layout.monitors.iter().map(|m| m.rect.3).max().unwrap_or(1);
    let (w, h) = ((right - left).max(1) as u32, (bottom - top).max(1) as u32);
    let mut image = RgbImage::from_pixel(w, h, Rgb(layout.background));
    let position = DESKTOP_WALLPAPER_POSITION(layout.position);

    if position == DWPOS_SPAN {
        // One picture across the whole virtual screen.
        if let Some(pic) = layout
            .monitors
            .iter()
            .find_map(|m| m.path.as_ref())
            .and_then(decode)
        {
            place(&mut image, &pic, (0, 0, w, h), position);
        }
    } else {
        let mut decoded: Vec<(PathBuf, RgbImage)> = Vec::new();
        for m in &layout.monitors {
            let Some(path) = &m.path else { continue };
            if !decoded.iter().any(|(p, _)| p == path) {
                match decode(path) {
                    Some(pic) => decoded.push((path.clone(), pic)),
                    None => continue,
                }
            }
            let Some((_, pic)) = decoded.iter().find(|(p, _)| p == path) else {
                continue;
            };
            let rect = (
                (m.rect.0 - left) as i64,
                (m.rect.1 - top) as i64,
                (m.rect.2 - m.rect.0) as u32,
                (m.rect.3 - m.rect.1) as u32,
            );
            place(&mut image, pic, rect, position);
        }
    }

    Composite {
        layout: layout.clone(),
        origin: (left, top),
        image,
    }
}

fn backdrop(c: &Composite, x: i32, y: i32, width: u32, height: u32, revision: u32) -> Vec<u8> {
    let step = width.max(height).div_ceil(BACKDROP_MAX_SIDE).max(1);
    let (out_w, out_h) = (width.max(1).div_ceil(step), height.max(1).div_ceil(step));
    let (iw, ih) = (c.image.width() as i64, c.image.height() as i64);
    let sample = RgbImage::from_fn(out_w, out_h, |col, row| {
        let px = (2 * i64::from(col) + 1) * i64::from(width) / (2 * i64::from(out_w));
        let py = (2 * i64::from(row) + 1) * i64::from(height) / (2 * i64::from(out_h));
        let sx = (i64::from(x) - i64::from(c.origin.0) + px).clamp(0, iw - 1) as u32;
        let sy = (i64::from(y) - i64::from(c.origin.1) + py).clamp(0, ih - 1) as u32;
        *c.image.get_pixel(sx, sy)
    });
    let soft = imageops::blur(&sample, 3.0);
    let mut out = Vec::with_capacity(12 + (out_w * out_h * 4) as usize);
    out.extend_from_slice(&revision.to_le_bytes());
    out.extend_from_slice(&out_w.to_le_bytes());
    out.extend_from_slice(&out_h.to_le_bytes());
    for p in soft.pixels() {
        out.extend_from_slice(&[p[0], p[1], p[2], 255]);
    }
    out
}

/// Returns no pixels when the caller already has this wallpaper at this geometry.
/// A fresh result is [revision, width, height] as LE u32s, followed by RGBA.
#[tauri::command]
pub async fn wallpaper_backdrop(
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    known_revision: Option<u32>,
) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let layout = read_layout()?;
        let mut cache = CACHE
            .lock()
            .map_err(|_| "wallpaper cache poisoned".to_string())?;
        if cache.composite.as_ref().map(|c| &c.layout) != Some(&layout) {
            cache.composite = Some(compose(&layout));
            cache.revision = cache.revision.wrapping_add(1);
        }
        let c = cache.composite.as_ref().ok_or("no wallpaper")?;
        let pixels = if known_revision == Some(cache.revision) {
            Vec::new()
        } else {
            backdrop(c, x, y, width, height, cache.revision)
        };
        Ok(tauri::ipc::Response::new(pixels))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn solid(w: u32, h: u32, v: u8) -> RgbImage {
        RgbImage::from_pixel(w, h, Rgb([v, v, v]))
    }

    #[test]
    fn fill_covers_the_monitor_and_crops_evenly() {
        let mut dst = solid(100, 50, 0);
        // A square picture on a 2:1 monitor: scaled to 100x100, cropped top and
        // bottom, so every pixel of the monitor is picture.
        place(
            &mut dst,
            &solid(10, 10, 200),
            (0, 0, 100, 50),
            DESKTOP_WALLPAPER_POSITION(4),
        );
        assert!(dst.pixels().all(|p| p[0] == 200));
    }

    #[test]
    fn fit_letterboxes_in_the_background_colour() {
        let mut dst = solid(100, 50, 7);
        place(&mut dst, &solid(10, 10, 200), (0, 0, 100, 50), DWPOS_FIT);
        assert_eq!(
            dst.get_pixel(0, 25)[0],
            7,
            "the bars either side stay background"
        );
        assert_eq!(dst.get_pixel(50, 25)[0], 200);
    }

    #[test]
    fn backdrop_caps_four_k_output_and_clamps_to_the_desktop_edges() {
        let c = Composite {
            layout: Layout {
                monitors: vec![],
                position: 0,
                background: [0; 3],
            },
            origin: (-2, -2),
            image: solid(2, 2, 128),
        };
        let buf = backdrop(&c, -3840, -2160, 3840, 2160, 7);
        let header = |offset| u32::from_le_bytes(buf[offset..offset + 4].try_into().unwrap());
        assert_eq!((header(0), header(4), header(8)), (7, 480, 270));
        assert_eq!(buf.len(), 12 + 480 * 270 * 4);
        let (pixels, rest) = buf[12..].as_chunks::<4>();
        assert!(rest.is_empty());
        assert!(pixels.iter().all(|p| *p == [128, 128, 128, 255]));
    }

    /// Reads this machine's real desktop, so it is not part of the suite:
    /// `cargo test --lib wallpaper -- --ignored`, with `FLUX_WALLPAPER_OUT`
    /// naming a PNG to write the crop to.
    #[test]
    #[ignore]
    fn reads_the_real_desktop() {
        let at: Vec<i32> = std::env::var("FLUX_WALLPAPER_AT")
            .unwrap_or_else(|_| "400,300,900,400".into())
            .split(',')
            .filter_map(|n| n.trim().parse().ok())
            .collect();
        let c = compose(&read_layout().expect("the desktop's wallpaper"));
        let buf = backdrop(&c, at[0], at[1], at[2] as u32, at[3] as u32, 1);
        let w = u32::from_le_bytes(buf[4..8].try_into().unwrap());
        let h = u32::from_le_bytes(buf[8..12].try_into().unwrap());
        assert!(w.max(h) <= BACKDROP_MAX_SIDE);
        if let Ok(out) = std::env::var("FLUX_WALLPAPER_OUT") {
            image::RgbaImage::from_raw(w, h, buf[12..].to_vec())
                .unwrap()
                .save(out)
                .unwrap();
        }
    }

    #[test]
    fn a_monitor_left_of_the_primary_lands_at_its_own_offset() {
        let layout = Layout {
            monitors: vec![
                Monitor {
                    rect: (-100, 0, 0, 50),
                    path: None,
                    modified: None,
                },
                Monitor {
                    rect: (0, 0, 100, 50),
                    path: None,
                    modified: None,
                },
            ],
            position: 4,
            background: [9, 9, 9],
        };
        let c = compose(&layout);
        assert_eq!(c.origin, (-100, 0));
        assert_eq!((c.image.width(), c.image.height()), (200, 50));
    }
}
