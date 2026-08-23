use base64::Engine;
use image::codecs::jpeg::JpegEncoder;
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits, PatBlt,
    ReleaseDC, SelectObject, SetBrushOrgEx, SetStretchBltMode, StretchBlt, BITMAPINFO,
    BITMAPINFOHEADER, BI_RGB, BLACKNESS, DIB_RGB_COLORS, HALFTONE, HBITMAP, HDC, HGDIOBJ, SRCCOPY,
};
// `PrintWindow` lives under Storage::Xps in the windows crate even though it is
// a plain user32 call — the metadata files it by the header it appears in.
use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowRect, IsHungAppWindow, IsIconic, IsWindow, PW_RENDERFULLCONTENT,
};

// ponytail: the capture is the whole window rect, so it includes the invisible
// resize border DWM leaves around a window — a few pixels of desktop on three
// sides. Trimming needs DwmGetWindowAttribute(DWMWA_EXTENDED_FRAME_BOUNDS) and a
// clipped blit; at thumbnail scale the border is under a pixel wide.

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
/// `Ok(None)` means "there is no usable image, draw the icon card instead". That
/// covers every way a capture of a live window can come to nothing — protected
/// content, a minimized or hung window, a driver that refuses the blit — because
/// none of them are anything the frontend can act on and all of them have the
/// same answer. `Err` is reserved for a handle that is not a window at all, the
/// one case that tells the frontend something useful: its list is stale.
///
/// Runs on the blocking pool rather than the IPC runtime. `PrintWindow` sends
/// WM_PRINT synchronously and waits for the target to answer, so a window that
/// stops pumping messages holds this thread for as long as it likes; on a Tokio
/// IPC worker a few of those would stall every other command behind them.
#[tauri::command]
pub async fn capture_window(hwnd: isize, max_width: u32) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || capture(hwnd, max_width))
        .await
        // A panicked worker is our bug, not a stale handle, and `Err` is the
        // frontend's signal to go refetch its window list. Say so in the log and
        // let the tile fall back to the app icon like any other capture that
        // produced nothing.
        .unwrap_or_else(|e| {
            eprintln!("flux: the capture worker went away: {e}");
            Ok(None)
        })
}

fn capture(hwnd: isize, max_width: u32) -> Result<Option<String>, String> {
    let hwnd = HWND(hwnd as *mut core::ffi::c_void);
    // SAFETY: a stale handle fails the `IsWindow` guard rather than reaching
    // deeper into user32; the other two tolerate a window that died meanwhile.
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() {
            return Err("that window is gone".into());
        }
        // A minimized window has nothing on screen to copy; PrintWindow returns
        // stale or empty pixels for one. The caller skips these anyway — this is
        // the backstop for a window minimized between listing and capture.
        if IsIconic(hwnd).as_bool() {
            eprintln!("flux: no thumbnail for {hwnd:?}: minimized");
            return Ok(None);
        }
        // A window that has stopped answering messages will never answer WM_PRINT
        // either, and asking would pin this thread until it recovers. The same
        // hazard `windows_list` sidesteps before it calls GetWindowTextW.
        if IsHungAppWindow(hwnd).as_bool() {
            eprintln!("flux: no thumbnail for {hwnd:?}: the window is not answering");
            return Ok(None);
        }
    }

    // The cap comes from the webview, and 0 would ask for a zero-width image.
    let max_width = max_width.max(1);
    let Some((width, height)) = window_size(hwnd) else {
        return Ok(None);
    };
    let (tw, th) = scaled_size(width, height, max_width);

    let Some(bgra) = grab_pixels(hwnd, width, height, tw, th) else {
        eprintln!("flux: no thumbnail for {hwnd:?}: the capture itself failed");
        return Ok(None);
    };
    let rgb = bgra_to_rgb(&bgra);
    if is_blank(&rgb) {
        eprintln!("flux: no thumbnail for {hwnd:?}: the frame came back one flat colour");
        return Ok(None);
    }

    // Both of these can only fail if this function has contradicted itself about
    // the buffer size, so they are bugs rather than conditions: logged, and
    // answered with the icon card, because the frontend can do nothing either way.
    let Some(image) = image::RgbImage::from_raw(tw, th, rgb) else {
        eprintln!("flux: a {tw}x{th} capture did not match its own dimensions");
        return Ok(None);
    };
    let mut jpeg = Vec::new();
    if let Err(e) = JpegEncoder::new_with_quality(&mut jpeg, JPEG_QUALITY).encode_image(&image) {
        eprintln!("flux: could not encode a thumbnail: {e}");
        return Ok(None);
    }

    let b64 = base64::engine::general_purpose::STANDARD.encode(&jpeg);
    Ok(Some(format!("data:image/jpeg;base64,{b64}")))
}

fn window_size(hwnd: HWND) -> Option<(u32, u32)> {
    let mut rect = RECT::default();
    // SAFETY: `hwnd` was checked live above; the rect is ours and correctly sized.
    if let Err(e) = unsafe { GetWindowRect(hwnd, &mut rect) } {
        eprintln!("flux: no rect for a live window: {e}");
        return None;
    }
    let w = (rect.right - rect.left).max(0) as u32;
    let h = (rect.bottom - rect.top).max(0) as u32;
    if w == 0 || h == 0 {
        return None;
    }
    Some((w, h))
}

/// Every GDI object a capture needs, freed in `Drop` so that no way out of
/// `grab_pixels` — early return or panic — can leak one. The grid calls that a
/// dozen times per showing, and a handle lost there is lost for the life of the
/// process.
#[derive(Default)]
struct Surface {
    screen: HDC,
    src: HDC,
    src_bmp: HBITMAP,
    src_prev: HGDIOBJ,
    dst: HDC,
    dst_bmp: HBITMAP,
    dst_prev: HGDIOBJ,
}

impl Surface {
    /// Puts a DC's original bitmap back. Called before the readback as well as
    /// from `Drop`, because `GetDIBits` may not touch a bitmap that is still
    /// selected into a DC; clearing the handle makes the second call a no-op.
    ///
    /// # Safety
    /// `dc` must be a live DC that `prev` came out of.
    unsafe fn deselect(dc: HDC, prev: &mut HGDIOBJ) {
        if !prev.is_invalid() {
            unsafe { SelectObject(dc, *prev) };
            *prev = HGDIOBJ::default();
        }
    }
}

impl Drop for Surface {
    fn drop(&mut self) {
        // SAFETY: every handle here is either invalid — and skipped — or one this
        // struct owns and has not freed yet.
        unsafe {
            Self::deselect(self.src, &mut self.src_prev);
            Self::deselect(self.dst, &mut self.dst_prev);
            for bmp in [self.src_bmp, self.dst_bmp] {
                if !bmp.is_invalid() {
                    let _ = DeleteObject(HGDIOBJ(bmp.0));
                }
            }
            for dc in [self.src, self.dst] {
                if !dc.is_invalid() {
                    let _ = DeleteDC(dc);
                }
            }
            if !self.screen.is_invalid() {
                ReleaseDC(None, self.screen);
            }
        }
    }
}

/// Copies the window into a memory bitmap, lets GDI shrink it to `tw`x`th`, and
/// reads that back as BGRA.
///
/// The downscale happens in GDI rather than in user space because the source is
/// as big as the window: a 4K window is 33 MB of BGRA to read back and another
/// 25 MB to convert, and resizing 8 megapixels is most of the CPU cost of a
/// capture. Shrinking first makes the readback a few hundred kilobytes, and the
/// grid runs four of these at once.
///
/// `None` for every failure — see `capture_window` on why none of them are
/// errors.
fn grab_pixels(hwnd: HWND, width: u32, height: u32, tw: u32, th: u32) -> Option<Vec<u8>> {
    // SAFETY: `Surface` frees everything below on every path out, including the
    // early returns. Each call's result is checked before it is used.
    unsafe {
        let mut gdi = Surface {
            screen: GetDC(None),
            ..Default::default()
        };
        if gdi.screen.is_invalid() {
            return None;
        }
        gdi.src = CreateCompatibleDC(Some(gdi.screen));
        gdi.src_bmp = CreateCompatibleBitmap(gdi.screen, width as i32, height as i32);
        gdi.dst = CreateCompatibleDC(Some(gdi.screen));
        gdi.dst_bmp = CreateCompatibleBitmap(gdi.screen, tw as i32, th as i32);
        if gdi.src.is_invalid()
            || gdi.src_bmp.is_invalid()
            || gdi.dst.is_invalid()
            || gdi.dst_bmp.is_invalid()
        {
            return None;
        }

        gdi.src_prev = SelectObject(gdi.src, HGDIOBJ(gdi.src_bmp.0));
        gdi.dst_prev = SelectObject(gdi.dst, HGDIOBJ(gdi.dst_bmp.0));
        if gdi.src_prev.is_invalid() || gdi.dst_prev.is_invalid() {
            return None;
        }

        // A fresh compatible bitmap's contents are undefined and PrintWindow is
        // free to leave parts of it alone, so anything it does not draw would
        // otherwise be whatever was in that video memory. Black is at least a
        // colour we picked, and one `is_blank` recognises.
        let _ = PatBlt(gdi.src, 0, 0, width as i32, height as i32, BLACKNESS);

        if !PrintWindow(hwnd, gdi.src, RENDER_FULL_CONTENT).as_bool() {
            eprintln!("flux: PrintWindow refused {hwnd:?}");
            return None;
        }

        // HALFTONE is the only stretch mode that averages the pixels it drops
        // rather than simply dropping them, which is what keeps text in a shrunk
        // window legible.
        let _ = SetStretchBltMode(gdi.dst, HALFTONE);
        // Setting HALFTONE leaves the brush origin wrong; MSDN says to reset it
        // immediately, and a shifted origin shows as an offset dither pattern.
        let _ = SetBrushOrgEx(gdi.dst, 0, 0, None);
        if !StretchBlt(
            gdi.dst,
            0,
            0,
            tw as i32,
            th as i32,
            Some(gdi.src),
            0,
            0,
            width as i32,
            height as i32,
            SRCCOPY,
        )
        .as_bool()
        {
            return None;
        }

        // GetDIBits is not allowed to read a bitmap that is still selected into a
        // DC. It usually works anyway, which is the trap: the failures are
        // driver-dependent and turn up on someone else's machine.
        Surface::deselect(gdi.dst, &mut gdi.dst_prev);

        // Negative height asks GDI for top-down rows; the default is bottom-up
        // and the image would arrive upside down.
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: tw as i32,
                biHeight: -(th as i32),
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };

        let mut bgra = vec![0u8; (tw as usize) * (th as usize) * 4];
        let lines = GetDIBits(
            gdi.dst,
            gdi.dst_bmp,
            0,
            th,
            Some(bgra.as_mut_ptr().cast()),
            &mut info,
            DIB_RGB_COLORS,
        );
        // GetDIBits returns how many scan lines it copied. A short read leaves
        // the rest of the buffer zeroed, which passes every length check and
        // renders as part of a window sitting above a black band.
        if lines != th as i32 {
            eprintln!("flux: short readback for {hwnd:?}: {lines} of {th} lines");
            return None;
        }
        Some(bgra)
    }
}

/// GDI hands back BGRA whose alpha byte is meaningless for most windows — often
/// zero, which would render the whole thumbnail invisible if it were trusted.
/// Drop it and keep BGR, reordered to RGB.
fn bgra_to_rgb(bgra: &[u8]) -> Vec<u8> {
    let mut rgb = Vec::with_capacity(bgra.len() / 4 * 3);
    for px in bgra.as_chunks::<4>().0 {
        rgb.extend_from_slice(&[px[2], px[1], px[0]]);
    }
    rgb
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

/// True when every *pixel* is the same colour, which is what a capture of
/// protected or GPU-exclusive content looks like: one flat fill, usually black.
/// Callers treat that as "no image" and fall back to the app icon rather than
/// showing the user a coloured rectangle and calling it a thumbnail.
///
/// Compared per pixel rather than per byte: a window that captures as solid navy
/// repeats `0, 0, 128`, whose bytes are plainly not all equal, and a byte-wise
/// check would wave it through as a picture of something.
fn is_blank(pixels: &[u8]) -> bool {
    let pixels = pixels.as_chunks::<3>().0;
    match pixels.first() {
        None => true,
        Some(first) => pixels.iter().all(|px| px == first),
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

    #[test]
    fn is_blank_compares_pixels_not_bytes() {
        // A flat colour whose channels differ is still a flat colour. Byte-wise
        // this buffer looks varied; it is two identical pixels.
        assert!(is_blank(&[10, 20, 30, 10, 20, 30]));
        // One channel off by one in the second pixel is real content.
        assert!(!is_blank(&[10, 20, 30, 10, 20, 31]));
    }

    #[test]
    fn bgra_to_rgb_reorders_channels_and_drops_alpha() {
        // Two pixels, the first with the alpha byte GDI usually leaves at zero —
        // trusting it would make the thumbnail fully transparent.
        let bgra = [200, 100, 50, 0, 1, 2, 3, 255];
        assert_eq!(bgra_to_rgb(&bgra), vec![50, 100, 200, 3, 2, 1]);
        assert!(bgra_to_rgb(&[]).is_empty());
    }

    /// Opt-in: needs a real window on a real desktop. Flux's own enumeration is
    /// not available here, so this drives the foreground window, whatever it is.
    #[test]
    #[ignore]
    fn captures_a_real_window() {
        use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
        let hwnd = unsafe { GetForegroundWindow() };
        let url = capture(hwnd.0 as isize, 400)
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
