use base64::Engine;
use image::codecs::jpeg::JpegEncoder;
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
    ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HGDIOBJ,
};
// `PrintWindow` lives under Storage::Xps in the windows crate even though it is
// a plain user32 call — the metadata files it by the header it appears in.
use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowRect, IsIconic, IsWindow, PW_RENDERFULLCONTENT,
};

/// The flag that makes `PrintWindow` work on the modern desktop. Without it,
/// anything drawing through the compositor — Chromium, Electron, WebView2, which
/// is most of what is open — comes back black.
const RENDER_FULL_CONTENT: PRINT_WINDOW_FLAGS = PRINT_WINDOW_FLAGS(PW_RENDERFULLCONTENT);

/// JPEG rather than PNG: these are photographic, need no alpha, and land around
/// 40 KB each instead of several hundred. They cross to the webview as data URLs
/// rather than files — a thumbnail is good for one showing, so writing a dozen
/// of them to disk every time the grid opens would be churn for nothing.
const JPEG_QUALITY: u8 = 70;

/// Captures `hwnd` and returns a `data:image/jpeg;base64,…` URL.
///
/// `Ok(None)` means "there is no usable image, draw the icon card instead" — a
/// blank capture is an ordinary outcome for protected content, not a failure.
/// `Err` is kept for a handle that is not a window at all, which is worth
/// telling the frontend about because it means its list is stale.
///
/// Async because a capture of a large window costs tens of milliseconds and the
/// grid asks for several at once; on the main thread that would be visible.
#[tauri::command(async)]
pub fn capture_window(hwnd: isize, max_width: u32) -> Result<Option<String>, String> {
    let hwnd = HWND(hwnd as *mut core::ffi::c_void);
    // SAFETY: a stale handle fails the `IsWindow` guard rather than reaching
    // deeper into user32; both calls tolerate a window that died meanwhile.
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() {
            return Err("that window is gone".into());
        }
        // A minimized window has nothing on screen to copy; PrintWindow returns
        // stale or empty pixels for one. The caller skips these anyway — this is
        // the backstop for a window minimized between listing and capture.
        if IsIconic(hwnd).as_bool() {
            return Ok(None);
        }
    }

    let (width, height) = window_size(hwnd)?;
    let pixels = grab_pixels(hwnd, width, height)?;
    if is_blank(&pixels) {
        return Ok(None);
    }

    let (tw, th) = scaled_size(width, height, max_width);
    let source = image::RgbImage::from_raw(width, height, pixels)
        .ok_or("captured pixel buffer did not match the window size")?;
    let scaled = image::imageops::resize(&source, tw, th, image::imageops::FilterType::Triangle);

    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, JPEG_QUALITY)
        .encode_image(&scaled)
        .map_err(|e| format!("could not encode the thumbnail: {e}"))?;

    let b64 = base64::engine::general_purpose::STANDARD.encode(&jpeg);
    Ok(Some(format!("data:image/jpeg;base64,{b64}")))
}

fn window_size(hwnd: HWND) -> Result<(u32, u32), String> {
    let mut rect = RECT::default();
    // SAFETY: `hwnd` was checked live above; the rect is ours and correctly sized.
    unsafe { GetWindowRect(hwnd, &mut rect) }.map_err(|e| format!("no window rect: {e}"))?;
    let w = (rect.right - rect.left).max(0) as u32;
    let h = (rect.bottom - rect.top).max(0) as u32;
    if w == 0 || h == 0 {
        return Err("that window has no area".into());
    }
    Ok((w, h))
}

/// Copies the window into a memory bitmap and reads it back as tightly packed
/// RGB. Every GDI object created here is released on every path, including the
/// early returns — leaking a DC or a bitmap in a function the grid calls a dozen
/// times per showing would bleed handles for the life of the process.
fn grab_pixels(hwnd: HWND, width: u32, height: u32) -> Result<Vec<u8>, String> {
    // SAFETY: every handle below is released through `finish`, which is the only
    // way out of this block once the screen DC exists.
    unsafe {
        let screen = GetDC(None);
        if screen.is_invalid() {
            return Err("no screen DC".into());
        }
        let mem = CreateCompatibleDC(Some(screen));
        let bitmap = CreateCompatibleBitmap(screen, width as i32, height as i32);

        let finish = |ok: Result<Vec<u8>, String>| {
            if !bitmap.is_invalid() {
                let _ = DeleteObject(HGDIOBJ(bitmap.0));
            }
            if !mem.is_invalid() {
                let _ = DeleteDC(mem);
            }
            ReleaseDC(None, screen);
            ok
        };

        if mem.is_invalid() || bitmap.is_invalid() {
            return finish(Err("could not make a capture surface".into()));
        }
        // The bitmap has to be out of the DC before DeleteObject can free it, so
        // the original is put back on every path below.
        let previous = SelectObject(mem, HGDIOBJ(bitmap.0));

        if !PrintWindow(hwnd, mem, RENDER_FULL_CONTENT).as_bool() {
            SelectObject(mem, previous);
            return finish(Err("PrintWindow refused this window".into()));
        }

        // Negative height asks GDI for top-down rows; the default is bottom-up
        // and the image would arrive upside down.
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width as i32,
                biHeight: -(height as i32),
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };

        let mut bgra = vec![0u8; (width as usize) * (height as usize) * 4];
        let read = GetDIBits(
            mem,
            bitmap,
            0,
            height,
            Some(bgra.as_mut_ptr().cast()),
            &mut info,
            DIB_RGB_COLORS,
        );
        SelectObject(mem, previous);
        if read == 0 {
            return finish(Err("could not read the captured pixels".into()));
        }

        // GDI hands back BGRA whose alpha byte is meaningless for most windows —
        // often zero, which would render the whole thumbnail invisible if it were
        // trusted. Drop it and keep BGR, reordered to RGB.
        let mut rgb = Vec::with_capacity((width as usize) * (height as usize) * 3);
        for px in bgra.as_chunks::<4>().0 {
            rgb.extend_from_slice(&[px[2], px[1], px[0]]);
        }
        finish(Ok(rgb))
    }
}

/// Fits `w`x`h` inside `max_width`, keeping the aspect ratio and never
/// upscaling: a window smaller than the cap is already the best image we have.
/// Never returns a zero dimension — `image` rejects those, and a zero-area
/// window is a real thing Windows will hand us.
fn scaled_size(w: u32, h: u32, max_width: u32) -> (u32, u32) {
    if w == 0 || h == 0 {
        return (1, 1);
    }
    if w <= max_width {
        return (w, h);
    }
    let height = ((h as u64 * max_width as u64) / w as u64) as u32;
    (max_width, height.max(1))
}

/// True when every byte is the same, which is what a capture of protected or
/// GPU-exclusive content looks like: one flat colour, usually black. Callers
/// treat that as "no image" and fall back to the app icon rather than showing
/// the user a black rectangle and calling it a thumbnail.
fn is_blank(pixels: &[u8]) -> bool {
    match pixels.first() {
        None => true,
        Some(first) => pixels.iter().all(|b| b == first),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scaled_size_keeps_aspect_and_never_upscales() {
        // Wider than the cap: scaled down, aspect kept.
        assert_eq!(scaled_size(1600, 900, 400), (400, 225));
        // Taller than wide, still capped on width.
        assert_eq!(scaled_size(600, 1200, 400), (400, 800));
        // Already narrower: left alone rather than blown up.
        assert_eq!(scaled_size(320, 240, 400), (320, 240));
        // Degenerate sizes must not divide by zero or return zero dimensions.
        assert_eq!(scaled_size(0, 0, 400), (1, 1));
        assert_eq!(scaled_size(1000, 1, 400), (400, 1));
    }

    #[test]
    fn is_blank_spots_uniform_frames_only() {
        // All black — what a protected or GPU-exclusive window gives back.
        assert!(is_blank(&[0, 0, 0, 0, 0, 0]));
        // All white is just as uniform, and just as useless.
        assert!(is_blank(&[255, 255, 255, 255, 255, 255]));
        // Any variation at all means there is something to look at.
        assert!(!is_blank(&[0, 0, 0, 1, 0, 0]));
        // An empty buffer has nothing to show, so it counts as blank.
        assert!(is_blank(&[]));
    }

    /// Opt-in: needs a real window on a real desktop. Flux's own enumeration is
    /// not available here, so this drives the foreground window, whatever it is.
    #[test]
    #[ignore]
    fn captures_a_real_window() {
        use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
        let hwnd = unsafe { GetForegroundWindow() };
        let url = capture_window(hwnd.0 as isize, 400)
            .expect("capture failed")
            .expect("foreground window produced a blank frame");
        assert!(url.starts_with("data:image/jpeg;base64,"));
        // A real capture is not a handful of bytes.
        assert!(
            url.len() > 2000,
            "suspiciously small thumbnail: {} bytes",
            url.len()
        );
        println!("captured {} bytes of data URL", url.len());
    }
}
