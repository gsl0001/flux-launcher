use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::Path;

use tauri::{AppHandle, Manager};

use windows::core::{Interface, HSTRING, PWSTR};
use windows::Win32::Foundation::SIZE;
use windows::Win32::Graphics::Gdi::{
    DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO, BITMAPINFOHEADER,
    BI_RGB, DIB_RGB_COLORS, HBITMAP, HGDIOBJ,
};
use windows::Win32::System::Com::{
    CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_MULTITHREADED,
};
use windows::Win32::UI::Shell::{
    BHID_EnumItems, IEnumShellItems, IShellItem, IShellItemImageFactory, SHCreateItemFromParsingName,
    SIGDN, SIGDN_NORMALDISPLAY, SIGDN_PARENTRELATIVEPARSING, SIIGBF_BIGGERSIZEOK, SIIGBF_ICONONLY,
};

/// The logo is asked for at 64px to match the Start Menu extraction, so a tile
/// cannot tell a packaged app from a Win32 one by its sharpness.
const LOGO_PX: i32 = 64;

/// Initialises COM for the duration of one enumeration.
///
/// Mirrors `actions::ComGuard` rather than sharing it: that one is private to
/// its module and making it public for a single caller would widen its surface
/// for no gain. The apartment matches it too, and for the same reason: `list` is
/// reached from `index_apps`, which is `(async)`, so it runs on a tokio worker.
/// An STA on a thread with no message pump has nothing to dispatch its outgoing
/// calls with, and the shell's apartment-threaded handlers are perfectly happy
/// to be called cross-apartment through a proxy from an MTA thread.
///
/// S_FALSE means this thread was already initialised the same way — still a
/// successful init that we must balance. RPC_E_CHANGED_MODE means some other
/// apartment already owns the thread; the calls below still work, but the
/// uninit is not ours to make.
pub struct ComGuard(bool);

impl ComGuard {
    pub fn new() -> Self {
        let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        ComGuard(hr.is_ok())
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.0 {
            unsafe { CoUninitialize() };
        }
    }
}

/// A Store app as the shell describes it.
pub struct PackagedApp {
    pub name: String,
    /// The AppUserModelID, which is also how it is launched.
    pub aumid: String,
    /// Path to the cached PNG of the package logo, when one could be had.
    pub icon: Option<String>,
}

/// Every packaged app the shell knows about.
///
/// `shell:AppsFolder` is the "all applications" list, so it includes Win32
/// programs as well; those are dropped here because the Start Menu `.lnk` scan
/// already found them, with real icons and real target paths.
///
/// Errors are swallowed into an empty list by the caller: a shell that will not
/// enumerate should cost the user their Store apps, not their search.
pub fn list(icon_cache: Option<&Path>) -> Result<Vec<PackagedApp>, String> {
    // Declared first so it is dropped last: every interface below has to be
    // released before the apartment it came from is torn down.
    let _com = ComGuard::new();

    unsafe {
        let folder: IShellItem =
            SHCreateItemFromParsingName(&HSTRING::from("shell:AppsFolder"), None)
                .map_err(|e| format!("could not open the apps folder: {e}"))?;
        let items: IEnumShellItems = folder
            .BindToHandler(None, &BHID_EnumItems)
            .map_err(|e| format!("could not enumerate the apps folder: {e}"))?;

        let mut out = Vec::new();
        loop {
            // `Option<IShellItem>` is not `Copy`, so this cannot be `[None; 1]`.
            let mut fetched: [Option<IShellItem>; 1] = [None];
            let mut count = 0u32;
            // `Next` reports the end of the enumeration as S_FALSE, which is a
            // success — the fetched count is the thing that says "stop".
            if items.Next(&mut fetched, Some(&mut count)).is_err() || count == 0 {
                break;
            }
            let Some(item) = fetched[0].take() else { break };

            let Some(aumid) = display_name(&item, SIGDN_PARENTRELATIVEPARSING) else {
                continue;
            };
            if !is_packaged_aumid(&aumid) {
                continue;
            }
            let Some(name) = display_name(&item, SIGDN_NORMALDISPLAY) else {
                continue;
            };
            // The logo comes off the shell item we are already holding, which
            // is the whole reason extraction happens here rather than back in
            // `index_apps`: re-resolving an AUMID to an item costs another COM
            // round trip per app, and there are a few hundred of them.
            let icon = icon_cache.and_then(|cache| cached_logo(&item, &aumid, cache));
            out.push(PackagedApp { name, aumid, icon });
        }
        Ok(out)
    }
}

/// Reads one of an item's names, freeing the buffer the shell allocated for it.
///
/// `GetDisplayName` hands back memory the caller owns, so the free happens here
/// on every path — including the one where the UTF-16 does not decode.
unsafe fn display_name(item: &IShellItem, kind: SIGDN) -> Option<String> {
    let raw: PWSTR = unsafe { item.GetDisplayName(kind) }.ok()?;
    let text = unsafe { raw.to_string() }.ok();
    unsafe { CoTaskMemFree(Some(raw.0 as *const _)) };
    text
}

/// The package logo as a cached PNG, keyed by AUMID.
///
/// Mirrors `apps::cache_icon`, including its zero-byte negative cache: a package
/// whose logo cannot be read fails the same way every time, and this runs for
/// every Store app on every showing of the overlay.
///
/// Both live in the same directory and cannot collide: one hashes a file system
/// path, the other an AUMID, and no string is both.
fn cached_logo(item: &IShellItem, aumid: &str, cache: &Path) -> Option<String> {
    let mut hasher = DefaultHasher::new();
    aumid.to_lowercase().hash(&mut hasher);
    let file = cache.join(format!("{:016x}.png", hasher.finish()));

    match std::fs::metadata(&file) {
        Ok(meta) if meta.len() == 0 => return None,
        Ok(_) => return Some(file.to_string_lossy().into_owned()),
        Err(_) => {}
    }
    std::fs::create_dir_all(cache).ok()?;

    let Some(png) = logo_png(item) else {
        let _ = std::fs::write(&file, b"");
        return None;
    };

    // Same temp-and-rename as the Start Menu cache: two indexing passes racing
    // on one file would otherwise serve its half-written bytes forever.
    let tmp = file.with_extension(format!("{}.tmp", std::process::id()));
    std::fs::write(&tmp, png).ok()?;
    if std::fs::rename(&tmp, &file).is_err() {
        let _ = std::fs::remove_file(&tmp);
        if !file.exists() {
            return None;
        }
    }
    Some(file.to_string_lossy().into_owned())
}

/// Renders the item's icon through `IShellItemImageFactory` and encodes it.
///
/// This is the interface behind the icons Explorer itself draws, so it answers
/// for a packaged app — where `systemicons`, which resolves from a file path,
/// has nothing to work with — as well as for anything else the shell can draw.
///
/// `SIIGBF_ICONONLY` because the alternative is a *thumbnail*: for some packages
/// the shell would happily hand back a screenshot-like preview, and a grid of
/// those is not a row of app icons. `SIIGBF_BIGGERSIZEOK` lets it return the
/// next size up rather than upscaling a small asset, which is why the bitmap's
/// real dimensions are read back below instead of assumed to be `LOGO_PX`.
fn logo_png(item: &IShellItem) -> Option<Vec<u8>> {
    let factory: IShellItemImageFactory = item.cast().ok()?;
    let size = SIZE {
        cx: LOGO_PX,
        cy: LOGO_PX,
    };
    // SAFETY: the factory came from a live item, and the bitmap it returns is
    // ours to delete — which happens on both paths out below.
    let bitmap =
        unsafe { factory.GetImage(size, SIIGBF_ICONONLY | SIIGBF_BIGGERSIZEOK) }.ok()?;
    let png = bitmap_png(bitmap);
    unsafe {
        let _ = DeleteObject(HGDIOBJ(bitmap.0));
    }
    png
}

/// Reads a 32-bit DIB section back out of GDI and encodes it as a PNG.
///
/// The shell returns premultiplied BGRA. Nothing here un-premultiplies it: the
/// icons are composited over a dark panel either way, and the visible error on a
/// semi-transparent edge pixel is smaller than the halo un-premultiplying badly
/// would produce. What does need handling is an all-zero alpha channel — some
/// packages' logos come back with no alpha at all, and trusting that would paint
/// an invisible icon.
pub fn bitmap_png(bitmap: HBITMAP) -> Option<Vec<u8>> {
    unsafe {
        let mut header = BITMAP::default();
        let read = GetObjectW(
            HGDIOBJ(bitmap.0),
            std::mem::size_of::<BITMAP>() as i32,
            Some((&raw mut header).cast()),
        );
        if read == 0 {
            return None;
        }
        let (w, h) = (header.bmWidth.max(0) as u32, header.bmHeight.max(0) as u32);
        if w == 0 || h == 0 {
            return None;
        }

        let screen = GetDC(None);
        if screen.is_invalid() {
            return None;
        }
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w as i32,
                // Negative asks for top-down rows; the default is bottom-up and
                // the logo would arrive upside down.
                biHeight: -(h as i32),
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bgra = vec![0u8; (w as usize) * (h as usize) * 4];
        let lines = GetDIBits(
            screen,
            bitmap,
            0,
            h,
            Some(bgra.as_mut_ptr().cast()),
            &mut info,
            DIB_RGB_COLORS,
        );
        ReleaseDC(None, screen);
        if lines != h as i32 {
            return None;
        }

        let opaque = bgra.as_chunks::<4>().0.iter().all(|px| px[3] == 0);
        let mut rgba = Vec::with_capacity(bgra.len());
        for px in bgra.as_chunks::<4>().0 {
            rgba.extend_from_slice(&[px[2], px[1], px[0], if opaque { 255 } else { px[3] }]);
        }

        let image = image::RgbaImage::from_raw(w, h, rgba)?;
        let mut png = Vec::new();
        image
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .ok()?;
        Some(png)
    }
}

/// True for a packaged (Store/UWP) app's AppUserModelID.
///
/// A packaged AUMID is `PackageFamilyName!ApplicationId` — the `!` is what
/// separates it from a Win32 entry, which `shell:AppsFolder` gives as a file
/// system path or a shell GUID path. Path separators rule out the shapes that
/// happen to contain a `!` in a folder name.
/// The logo for one packaged app, resolved on its own.
///
/// `list` extracts every logo while it already holds each shell item, because
/// re-resolving an AUMID costs a COM round trip and there are a few hundred of
/// them. This is the other case: one known id, wanted now — the app behind the
/// current media session — where one round trip is the cheap answer and
/// enumerating the whole apps folder to find it is not.
///
/// Shares `cached_logo`, so an app already indexed costs nothing here.
#[tauri::command(async)]
pub fn get_app_logo(app: AppHandle, aumid: String) -> Result<Option<String>, String> {
    let Some(cache) = app.path().app_data_dir().ok().map(|dir| dir.join("icons")) else {
        return Ok(None);
    };
    // Only packaged ids resolve this way. A Win32 session reports something
    // else entirely and gets no logo rather than a wrong one.
    if !is_packaged_aumid(&aumid) {
        return Ok(None);
    }

    // Declared first so it is dropped last, exactly as in `list`.
    let _com = ComGuard::new();
    // SAFETY: the item is a COM object this scope owns and drops, and the
    // apartment above outlives it.
    unsafe {
        // Same call shape as `list` above: the interface comes from the
        // binding's type rather than a turbofish, which this signature does not
        // take in the form it looks like it should.
        let path = format!("shell:AppsFolder\\{aumid}");
        let Ok(item): windows::core::Result<IShellItem> =
            SHCreateItemFromParsingName(&HSTRING::from(path), None)
        else {
            return Ok(None);
        };
        Ok(cached_logo(&item, &aumid, &cache))
    }
}

pub fn is_packaged_aumid(id: &str) -> bool {
    match id.split_once('!') {
        Some((family, app)) => {
            !family.is_empty() && !app.is_empty() && !id.contains('\\') && !id.contains('/')
        }
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packaged_ids_are_the_ones_with_an_app_part() {
        // shell:AppsFolder lists Win32 programs too, and without this filter
        // every Start Menu shortcut would appear twice — once from the .lnk
        // scan and once from here.
        assert!(is_packaged_aumid(
            "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App"
        ));
        assert!(is_packaged_aumid(
            "Microsoft.WindowsTerminal_8wekyb3d8bbwe!App"
        ));

        assert!(!is_packaged_aumid("C:\\Program Files\\App\\app.exe"));
        assert!(!is_packaged_aumid(
            "{7C5A40EF-A0FB-4BFC-874A-C0F2E0B9FA8E}\\App\\app.exe"
        ));
        assert!(!is_packaged_aumid("Some.Thing_hash"));
        assert!(!is_packaged_aumid(""));
    }

    /// Hits the real shell, so it is opt-in: `cargo test packaged -- --ignored`.
    #[test]
    #[ignore]
    fn the_real_apps_folder_has_packaged_apps() {
        let apps = list(None).expect("enumeration failed");
        println!("found {} packaged apps", apps.len());
        for app in apps.iter().take(10) {
            println!("  {} -> {}", app.name, app.aumid);
        }
        assert!(
            !apps.is_empty(),
            "no Store apps found — is this a stripped Windows?"
        );
        assert!(apps.iter().all(|a| is_packaged_aumid(&a.aumid)));
    }
}
