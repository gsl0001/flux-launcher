use serde::Serialize;
use std::collections::hash_map::DefaultHasher;
use std::collections::HashSet;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, OnceLock};
use tauri::AppHandle;

use crate::packaged;

/// Where an entry came from, which is also what says how to launch it.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum AppKind {
    /// Found as a Start Menu `.lnk`; `path` is the shortcut, `target` the exe.
    Win32,
    /// Found in shell:AppsFolder; `path` is the AppUserModelID and there is no
    /// target — a packaged app has no exe to point at.
    Packaged,
}

#[derive(Serialize, Clone)]
pub struct AppEntry {
    pub name: String,
    pub path: String,
    pub target: String,
    pub icon: Option<String>,
    pub kind: AppKind,
}

/// Scans `dir` recursively for `.lnk` shortcuts. `icon_cache` is the directory
/// extracted PNGs are written to; `None` skips icon extraction entirely, which
/// is what tests and the smoke check use.
pub fn scan_dir(dir: &Path, icon_cache: Option<&Path>) -> Vec<AppEntry> {
    let mut entries = Vec::new();
    walk(dir, icon_cache, &mut entries, true);
    entries
}

/// `top` is true for a Start Menu root itself, the only level where Windows' own
/// Startup folder lives.
fn walk(dir: &Path, icon_cache: Option<&Path>, out: &mut Vec<AppEntry>, top: bool) {
    let Ok(read) = std::fs::read_dir(dir) else {
        return; // an unreadable Start Menu subfolder should not sink the whole index
    };

    for entry in read.flatten() {
        let path = entry.path();
        if path.is_dir() {
            // Startup holds what runs at sign-in, not what a person launches:
            // an Edge web app set to open at login leaves a second shortcut
            // there whose arguments differ only by its login mode, and the
            // apps themselves are already listed once (Start Menu or shell).
            // Only at the root: a vendor's own subfolder named Startup holds
            // ordinary launch shortcuts.
            if top
                && path
                    .file_name()
                    .is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case("Startup"))
            {
                continue;
            }
            walk(&path, icon_cache, out, false);
            continue;
        }
        if !path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("lnk"))
        {
            continue;
        }
        if let Some(app) = parse_shortcut(&path, icon_cache) {
            out.push(app);
        }
    }
}

fn parse_shortcut(path: &Path, icon_cache: Option<&Path>) -> Option<AppEntry> {
    let name = path.file_stem()?.to_string_lossy().into_owned();
    if name.to_lowercase().contains("uninstall") {
        return None;
    }

    let target = resolve_lnk_target(path)?;
    if !Path::new(&target).exists() {
        return None;
    }

    let icon = icon_cache.and_then(|cache| cache_icon(&target, cache));
    Some(AppEntry {
        name,
        path: path.to_string_lossy().into_owned(),
        target,
        icon,
        kind: AppKind::Win32,
    })
}

/// What makes two Start Menu shortcuts the same app: the target *and* its
/// arguments.
///
/// The target alone collapsed every shortcut to one executable into whichever
/// was scanned first. A browser's web apps all point at the same
/// `msedge_proxy.exe` / `chrome_proxy.exe` and differ only in `--app-id`, and a
/// developer's `msedge.exe --app=<a local dev server>` shortcut in the
/// per-user menu (scanned first) took "Microsoft Edge" itself out of the index.
/// The same shortcut present in both the per-user and all-users menus still
/// collapses, because there the arguments match too.
fn dedup_key(entry: &AppEntry) -> String {
    let args = lnk::ShellLink::open(Path::new(&entry.path), lnk::encoding::WINDOWS_1252)
        .ok()
        .and_then(|link| link.string_data().command_line_arguments().clone())
        .unwrap_or_default();
    format!(
        "{}\u{0}{}",
        entry.target.to_lowercase(),
        args.trim().to_lowercase()
    )
}

/// Reads a `.lnk` from disk and returns the path it points at. The only entry
/// point for shell-link parsing, so the `lnk` crate and the encoding choice stay
/// private to this module. Existence is *not* checked; callers decide what a live
/// target means for them.
///
/// WINDOWS_1252 is only consulted for non-Unicode links; modern shortcuts set the
/// IS_UNICODE flag and are decoded as UTF-16 regardless.
///
/// Two readers, in this order. The file format answers for almost every
/// shortcut and costs one read with no COM; [`shell_target`] answers for the
/// rest, which are the ones that carry no plain path at all.
pub(crate) fn resolve_lnk_target(path: &Path) -> Option<String> {
    let parsed = lnk::ShellLink::open(path, lnk::encoding::WINDOWS_1252)
        .ok()
        .and_then(|link| resolve_target(&link));
    parsed.or_else(|| shell_target(path))
}

/// LinkInfo holds the absolute path for ordinary shortcuts. Where it is absent —
/// MSI advertised shortcuts, links written by installers that only set a relative
/// path — fall back to working dir + relative path.
///
/// What this cannot read, [`shell_target`] can: a shortcut whose target lives
/// only in its ItemIDList, and an advertised one whose "target" is a triple of
/// installer GUIDs rather than a path at all.
fn resolve_target(link: &lnk::ShellLink) -> Option<String> {
    if let Some(info) = link.link_info() {
        let base = info
            .local_base_path_unicode()
            .as_deref()
            .or_else(|| info.local_base_path());
        if let Some(base) = base {
            let suffix = info
                .common_path_suffix_unicode()
                .as_deref()
                .unwrap_or_else(|| info.common_path_suffix());
            let full = if suffix.is_empty() {
                base.to_string()
            } else {
                format!("{}\\{}", base.trim_end_matches('\\'), suffix)
            };
            return Some(expand_env(&full));
        }
    }

    let dir = link.string_data().working_dir().as_deref()?;
    let relative = link.string_data().relative_path().as_deref()?;
    let joined = Path::new(&expand_env(dir)).join(expand_env(relative));
    Some(normalize(&joined).to_string_lossy().into_owned())
}

/// What the shell says a shortcut points at, for the ones whose bytes do not
/// say it in words.
///
/// Two kinds of shortcut reach here, and they are missing apps rather than
/// exotica. A link written with only an **ItemIDList** — no LinkInfo, no
/// relative path — is a plain file the parser above cannot name, because a PIDL
/// is a chain of shell binary blobs and only the shell knows how to turn one
/// back into `C:\...`. An **advertised** shortcut, which is what an MSI writes
/// by default, does not carry a path in any form: its IDList is a *Darwin
/// descriptor*, a packed product-feature-component triple, and Windows resolves
/// it against the installer database at click time (which is how "install on
/// first use" and self-repair work). Both used to be dropped by
/// [`parse_shortcut`]'s existence check, so the apps behind them were silently
/// absent from the index — the user typed a name they could see in the Start
/// Menu and Flux had never heard of it.
///
/// Ordered so the cheap answer comes first: `SHGetPathFromIDListW` is a local
/// call, and the MSI lookup below only runs for the descriptors it refuses.
fn shell_target(path: &Path) -> Option<String> {
    id_list_target(path).or_else(|| advertised_target(path))
}

/// The shell's own reading of a shortcut's ItemIDList.
///
/// `IShellLinkW` rather than the `lnk` crate for this one because the PIDL is
/// the shell's private format: `SHGetPathFromIDListW` is the documented way to
/// ask what it names, and it answers `FALSE` — not a wrong path — for the ones
/// that name no file, which is exactly the split this function needs.
///
/// `Resolve` is deliberately not called. It would chase a moved target, and it
/// is also allowed to put a dialog on screen and to walk the disk looking for
/// it; this runs inside an index scan over hundreds of shortcuts, where a
/// second of searching each is a scan that never finishes.
fn id_list_target(path: &Path) -> Option<String> {
    use windows::core::{Interface, PCWSTR};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoTaskMemFree, IPersistFile, CLSCTX_INPROC_SERVER, STGM_READ,
    };
    use windows::Win32::UI::Shell::{IShellLinkW, SHGetPathFromIDListW, ShellLink};

    // The scan runs on a worker thread that may never have seen COM, and the
    // guard is the one every other COM caller in the crate uses.
    let _com = crate::actions::ComGuard::new();
    let file = wide(path);

    // SAFETY: `file` outlives the `Load` call and is NUL-terminated; the PIDL
    // is owned by us from `GetIDList` and freed on both ways out below.
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        let persist: IPersistFile = link.cast().ok()?;
        persist.Load(PCWSTR(file.as_ptr()), STGM_READ).ok()?;

        let pidl = link.GetIDList().ok()?;
        if pidl.is_null() {
            return None;
        }
        let mut buffer = [0u16; 260];
        let named = SHGetPathFromIDListW(pidl, &mut buffer).as_bool();
        CoTaskMemFree(Some(pidl.cast()));
        named.then(|| from_wide(&buffer)).filter(|p| !p.is_empty())
    }
}

/// The installed path behind an advertised shortcut's Darwin descriptor.
///
/// `MsiGetShortcutTargetW` unpacks the descriptor into the product, feature and
/// component GUIDs it stands for, and `MsiGetComponentPathW` says where that
/// component's key file actually is. Both are ordinary registry-and-database
/// lookups: neither installs anything, neither triggers the self-repair that
/// `MsiProvideComponent` would, and both answer quickly enough for a scan.
///
/// Only `INSTALLSTATE_LOCAL` is accepted. A component advertised but not
/// installed answers `INSTALLSTATE_ADVERTISED` with no path, and a source-run
/// one points at a network share that may not be there — in both cases there is
/// no local file for [`parse_shortcut`]'s existence check or for the icon
/// extractor, so the entry is dropped exactly as it was before.
fn advertised_target(path: &Path) -> Option<String> {
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::System::ApplicationInstallationAndServicing::{
        MsiGetComponentPathW, MsiGetShortcutTargetW, INSTALLSTATE_LOCAL,
    };

    /// A registry-formatted GUID is 38 characters, and the installer's own
    /// `MAX_FEATURE_CHARS` is 38 as well; one more for the NUL. The API writes
    /// blindly into these, so they are sized by its contract, not by ours.
    const GUID_CHARS: usize = 39;

    let file = wide(path);
    let mut product = [0u16; GUID_CHARS];
    let mut feature = [0u16; GUID_CHARS];
    let mut component = [0u16; GUID_CHARS];

    // SAFETY: every buffer is at least the size the API documents for it, and
    // `file` is NUL-terminated. A shortcut that is not advertised comes back
    // with a non-zero error and nothing written.
    unsafe {
        let read = MsiGetShortcutTargetW(
            PCWSTR(file.as_ptr()),
            Some(PWSTR(product.as_mut_ptr())),
            Some(PWSTR(feature.as_mut_ptr())),
            Some(PWSTR(component.as_mut_ptr())),
        );
        if read != 0 {
            return None;
        }

        // `pcchbuf` is the buffer's length in characters excluding the NUL on
        // the way in and the written length on the way out, so the buffer is
        // one longer than the number handed over.
        let mut written: u32 = 32_767;
        let mut buffer = vec![0u16; written as usize + 1];
        let state = MsiGetComponentPathW(
            PCWSTR(product.as_ptr()),
            PCWSTR(component.as_ptr()),
            Some(PWSTR(buffer.as_mut_ptr())),
            Some(&mut written),
        );
        if state != INSTALLSTATE_LOCAL {
            return None;
        }
        buffer.truncate(written as usize);
        Some(String::from_utf16_lossy(&buffer)).filter(|p| !p.is_empty())
    }
}

/// A path as the NUL-terminated UTF-16 every one of these APIs wants.
fn wide(path: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    path.as_os_str().encode_wide().chain(Some(0)).collect()
}

/// A fixed-size UTF-16 buffer as a `String`, cut at its NUL.
fn from_wide(buffer: &[u16]) -> String {
    let end = buffer.iter().position(|c| *c == 0).unwrap_or(buffer.len());
    String::from_utf16_lossy(&buffer[..end])
}

/// Expands `%VAR%` references. Unknown variables are left as written, so a bad
/// expansion fails the existence check rather than silently pointing elsewhere.
fn expand_env(raw: &str) -> String {
    if !raw.contains('%') {
        return raw.to_string();
    }
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        match after.find('%') {
            Some(end) => {
                let name = &after[..end];
                match std::env::var(name) {
                    Ok(value) => out.push_str(&value),
                    Err(_) => {
                        out.push('%');
                        out.push_str(name);
                        out.push('%');
                    }
                }
                rest = &after[end + 1..];
            }
            None => {
                out.push('%');
                out.push_str(after);
                return out;
            }
        }
    }
    out.push_str(rest);
    out
}

/// Resolves `.` and `..` lexically — relative paths inside shortcuts routinely
/// climb out of the working dir, and `Path::exists` will not do that for us.
fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            std::path::Component::ParentDir => {
                out.pop();
            }
            std::path::Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Extracts the target's icon once per target path and returns the cached PNG.
/// Every failure mode collapses to `None`; the frontend draws a letter avatar.
///
/// Shared with `windows_list`, which keys it on a running process's exe path —
/// the same cache directory, so an app already indexed costs nothing there.
pub(crate) fn cache_icon(target: &str, cache: &Path) -> Option<String> {
    let mut hasher = DefaultHasher::new();
    target.to_lowercase().hash(&mut hasher);
    let file = cache.join(format!("{:016x}.png", hasher.finish()));

    // A zero-byte file is the negative cache. Extraction is the expensive part and
    // it fails the same way every time for a given target, so a failure is
    // remembered rather than retried forever — `windows_list` calls this once per
    // visible window every time the overlay opens.
    match std::fs::metadata(&file) {
        Ok(meta) if meta.len() == 0 => return None,
        Ok(_) => return Some(file.to_string_lossy().into_owned()),
        Err(_) => {}
    }
    std::fs::create_dir_all(cache).ok()?;
    let Ok(png) = systemicons::get_icon(target, 64) else {
        // No temp-and-rename here: nothing ever reads a sentinel's contents, so a
        // racing or interrupted write cannot leave a misleading file behind.
        let _ = std::fs::write(&file, b"");
        return None;
    };

    // For a handful of executables (7-Zip's 7zFM.exe among them) the shell hands
    // back a valid PNG whose every pixel is transparent. Caching that paints an
    // empty tile forever, which reads as a bug; the letter avatar is the better
    // answer, so a blank extraction is failed and remembered like any other.
    if is_blank_png(&png) {
        let _ = std::fs::write(&file, b"");
        return None;
    }

    // Two indexing passes racing on the same PNG would interleave their writes and
    // the half-written file would then be served from cache forever. Write to a
    // per-process temp name and rename, which is atomic within a volume.
    let tmp = file.with_extension(format!("{}.tmp", std::process::id()));
    std::fs::write(&tmp, png).ok()?;
    if std::fs::rename(&tmp, &file).is_err() {
        // Losing the rename (the other pass holds the destination) is fine as long
        // as its complete file landed; otherwise there is no icon this pass.
        let _ = std::fs::remove_file(&tmp);
        if !file.exists() {
            return None;
        }
    }
    Some(file.to_string_lossy().into_owned())
}

/// The stock Windows folder icon, extracted once and cached as `folder.png`.
///
/// `systemicons` cannot produce this: it asks the shell with
/// `SHGFI_USEFILEATTRIBUTES | FILE_ATTRIBUTE_NORMAL`, which treats every path
/// as an ordinary file — a directory comes back as the generic page. The stock
/// icon API asks for the folder by name instead, so this matches Explorer.
pub(crate) fn folder_icon(cache: &Path) -> Option<String> {
    let file = cache.join("folder.png");
    // Same negative-cache contract as `cache_icon`: zero bytes means "failed
    // once, do not retry on every scan".
    match std::fs::metadata(&file) {
        Ok(meta) if meta.len() == 0 => return None,
        Ok(_) => return Some(file.to_string_lossy().into_owned()),
        Err(_) => {}
    }
    std::fs::create_dir_all(cache).ok()?;
    let Some(png) = stock_folder_png() else {
        let _ = std::fs::write(&file, b"");
        return None;
    };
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

/// `SIID_FOLDER` as PNG bytes, alpha intact, or `None` on any API failure.
fn stock_folder_png() -> Option<Vec<u8>> {
    use windows::Win32::Graphics::Gdi::{
        DeleteObject, GetDC, GetDIBits, ReleaseDC, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
        DIB_RGB_COLORS,
    };
    use windows::Win32::UI::Shell::{
        SHGetStockIconInfo, SHGSI_ICON, SHGSI_LARGEICON, SHSTOCKICONINFO, SIID_FOLDER,
    };
    use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, ICONINFO};

    unsafe {
        let mut info = SHSTOCKICONINFO {
            cbSize: std::mem::size_of::<SHSTOCKICONINFO>() as u32,
            ..Default::default()
        };
        SHGetStockIconInfo(SIID_FOLDER, SHGSI_ICON | SHGSI_LARGEICON, &mut info).ok()?;
        let icon = info.hIcon;

        let mut icon_info = ICONINFO::default();
        let got = GetIconInfo(icon, &mut icon_info).is_ok();
        // The icon itself is no longer needed once its bitmaps are in hand.
        let _ = DestroyIcon(icon);
        if !got {
            return None;
        }
        // GetIconInfo hands out both bitmaps as owned copies; free them on
        // every path from here.
        let color = icon_info.hbmColor;
        let mask = icon_info.hbmMask;
        let free = || {
            let _ = DeleteObject(color.into());
            let _ = DeleteObject(mask.into());
        };

        let dc = GetDC(None);
        let mut header = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                ..Default::default()
            },
            ..Default::default()
        };
        // First call with no buffer fills the header with the bitmap's shape.
        if GetDIBits(dc, color, 0, 0, None, &mut header, DIB_RGB_COLORS) == 0 {
            let _ = ReleaseDC(None, dc);
            free();
            return None;
        }
        let width = header.bmiHeader.biWidth.max(0) as u32;
        let height = header.bmiHeader.biHeight.unsigned_abs();
        if width == 0 || height == 0 {
            let _ = ReleaseDC(None, dc);
            free();
            return None;
        }

        // 32bpp top-down BGRA, which a modern stock icon carries alpha in.
        header.bmiHeader.biBitCount = 32;
        header.bmiHeader.biCompression = BI_RGB.0;
        header.bmiHeader.biHeight = -(height as i32);
        let mut bgra = vec![0u8; (width * height * 4) as usize];
        let rows = GetDIBits(
            dc,
            color,
            0,
            height,
            Some(bgra.as_mut_ptr().cast()),
            &mut header,
            DIB_RGB_COLORS,
        );
        let _ = ReleaseDC(None, dc);
        free();
        if rows == 0 {
            return None;
        }

        for px in bgra.as_chunks_mut::<4>().0 {
            px.swap(0, 2); // BGRA → RGBA
        }
        let img = image::RgbaImage::from_raw(width, height, bgra)?;
        let mut png = Vec::new();
        img.write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .ok()?;
        Some(png)
    }
}

/// True when `png` carries no visible pixels — every pixel fully transparent —
/// or when it does not decode at all. Undecodable bytes count as blank because
/// there is nothing useful to serve from them either.
///
/// Decoding 64x64 is negligible next to the shell icon extraction that produced
/// it, and this runs once per target thanks to the on-disk cache.
fn is_blank_png(png: &[u8]) -> bool {
    match image::load_from_memory_with_format(png, image::ImageFormat::Png) {
        Ok(img) => img.to_rgba8().pixels().all(|px| px.0[3] == 0),
        Err(_) => true,
    }
}

fn start_menu_roots() -> Vec<PathBuf> {
    const SUFFIX: &str = r"Microsoft\Windows\Start Menu\Programs";
    ["APPDATA", "ProgramData"]
        .iter()
        .filter_map(std::env::var_os)
        .map(|base| PathBuf::from(base).join(SUFFIX))
        .collect()
}

/// Indexes both Start Menu trees, then the shell's packaged apps. Duplicates (an
/// app pinned in both the per-user and machine-wide tree) are collapsed on target
/// path, first scan winning.
///
/// `(async)` because this blocks for the better part of a second — two Start Menu
/// tree walks with icon extraction, then a full `shell:AppsFolder` COM
/// enumeration (~0.86s measured) — and it runs on every showing of the overlay. A
/// synchronous `#[tauri::command]` is called inline from the IPC handler, which
/// WebView2 raises on the thread that created it, so this used to stall the
/// message pump: the UI and the tray with it. Every other blocking command in the
/// tree is `(async)` for the same reason.
/// PA-32's warm index: the result of the startup scan, and the signal that says
/// it has landed.
///
/// `None` inside the mutex means "still building"; `Some` means the scan
/// finished, whatever it found. The `Condvar` is what lets startup wait for it
/// with a deadline rather than polling.
static WARM: OnceLock<(Mutex<Option<Vec<AppEntry>>>, Condvar)> = OnceLock::new();

/// Whether the startup scan has finished. The slot alone cannot say: it is
/// `None` both before the scan lands and after `take_warm` has emptied it.
static WARM_LANDED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn warm_slot() -> &'static (Mutex<Option<Vec<AppEntry>>>, Condvar) {
    WARM.get_or_init(|| (Mutex::new(None), Condvar::new()))
}

/// Starts the app index on a worker, as the first thing `setup` does (PA-32).
///
/// The scan is the better part of a second — two Start Menu tree walks with icon
/// extraction, then a full `shell:AppsFolder` COM enumeration — and doing it on
/// the first showing is what made the first keystroke land in a field that was
/// not ready. Doing it here means the index is in memory before the hotkey is
/// even registered.
///
/// A detached thread rather than a task: there is no async runtime at this point
/// in startup, this runs exactly once, and nothing ever needs to cancel it.
pub fn warm(app: AppHandle) {
    std::thread::Builder::new()
        .name("flux-app-index".into())
        .spawn(move || {
            let entries = build_index(&app).unwrap_or_else(|e| {
                // A failed scan must still release startup: the hotkey waiting
                // on this would otherwise sit out its whole 1.5 s deadline for
                // nothing, on every launch.
                tracing::warn!("flux: the startup app index failed ({e}); starting empty");
                Vec::new()
            });
            let (lock, ready) = warm_slot();
            *lock.lock().unwrap_or_else(|e| e.into_inner()) = Some(entries);
            WARM_LANDED.store(true, std::sync::atomic::Ordering::SeqCst);
            ready.notify_all();
        })
        .map(|_| ())
        .unwrap_or_else(|e| tracing::warn!("flux: could not start the app index worker: {e}"));
}

/// Blocks until the warm index has landed, or `timeout` expires. True if it
/// landed (PA-32's "or after 1.5 s, whichever comes first").
pub fn wait_for_warm(timeout: std::time::Duration) -> bool {
    let (lock, ready) = warm_slot();
    let guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let (guard, _) = ready
        .wait_timeout_while(guard, timeout, |entries| entries.is_none())
        .unwrap_or_else(|e| e.into_inner());
    guard.is_some()
}

/// Takes the warm index if it is there, leaving nothing behind.
///
/// Consumed once rather than cached for the session, deliberately. The win PA-32
/// is after is the *first* showing; every later call rescans exactly as it
/// always did, so an app installed while Flux is running still appears the next
/// time the user searches. A cache with a staleness window would trade that for
/// milliseconds nobody is waiting on.
fn take_warm() -> Option<Vec<AppEntry>> {
    let (lock, _) = warm_slot();
    take_unless_spent(lock, &WARM_SPENT)
}

/// Set once anything has answered `index_apps`, the warm index or a scan.
///
/// The startup scan can outlast the wait a caller gives it. That caller scans
/// for itself, and the startup result then lands in the slot afterwards,
/// older than an answer already given. Without this the next caller would be
/// handed it in place of a fresh scan.
static WARM_SPENT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Empties `slot`, and returns what was in it only to the first to ask.
fn take_unless_spent<T>(
    slot: &Mutex<Option<T>>,
    spent: &std::sync::atomic::AtomicBool,
) -> Option<T> {
    let held = slot.lock().unwrap_or_else(|e| e.into_inner()).take();
    if spent.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return None;
    }
    held
}

/// One scan answering every caller that was waiting while it ran.
///
/// Not a cache, for the reason `take_warm` gives: an app installed while Flux
/// is running must turn up the next time the user searches, so a caller that
/// arrives after a scan has finished always gets a scan of its own. This only
/// covers the callers that overlap. The overlay and up to three desktop cards
/// each ask for the index as they mount, and without it every one of them
/// after the first ran the whole scan again, at the same moment, at login.
struct SharedScan<T> {
    /// How many answers have been produced. A caller reads this as it arrives;
    /// if it has moved by the time the caller holds `scanning`, an answer was
    /// produced while the caller waited and that answer is as fresh as its own
    /// would have been.
    finished: std::sync::atomic::AtomicU64,
    last: Mutex<Option<T>>,
    scanning: Mutex<()>,
}

impl<T: Clone> SharedScan<T> {
    const fn new() -> Self {
        Self {
            finished: std::sync::atomic::AtomicU64::new(0),
            last: Mutex::new(None),
            scanning: Mutex::new(()),
        }
    }

    /// Taken on arrival, before any waiting, and handed back to `run`.
    fn arrive(&self) -> u64 {
        self.finished.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// The answer produced while this caller waited, or `scan`'s.
    fn run(&self, arrived: u64, scan: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
        let _scanning = self.scanning.lock().unwrap_or_else(|e| e.into_inner());
        if self.finished.load(std::sync::atomic::Ordering::SeqCst) != arrived {
            let last = self.last.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(answer) = last.as_ref() {
                return Ok(answer.clone());
            }
        }
        let answer = scan()?;
        *self.last.lock().unwrap_or_else(|e| e.into_inner()) = Some(answer.clone());
        self.finished
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Ok(answer)
    }
}

static INDEX: SharedScan<Vec<AppEntry>> = SharedScan::new();

#[tauri::command(async)]
pub fn index_apps(app: AppHandle, generation: Option<u64>) -> Result<Vec<AppEntry>, String> {
    let search = crate::search_gen::Search::begin(generation);
    let arrived = INDEX.arrive();
    // A caller that arrives while the startup scan is still running waits for
    // it rather than racing it with a second one.
    if !WARM_LANDED.load(std::sync::atomic::Ordering::SeqCst) {
        wait_for_warm(std::time::Duration::from_secs(3));
    }
    INDEX.run(arrived, || {
        // The warm index is already in memory, so a stale check in front of
        // it would refuse a free answer. Only the rescan can be abandoned.
        if let Some(warm) = take_warm() {
            return Ok(warm);
        }
        search.bail_if_stale()?;
        build_index_cancellable(&app, Some(&search))
    })
}

/// The scan itself, split from the command so `warm` can run it off the IPC
/// thread and `index_apps` can fall back to it.
fn build_index(app: &AppHandle) -> Result<Vec<AppEntry>, String> {
    build_index_cancellable(app, None)
}

/// The scan, checking `search` at each yield point PA-33 names — here, one per
/// Start Menu root and once before the COM enumeration, which are the three
/// places this function spends its time.
fn build_index_cancellable(
    app: &AppHandle,
    search: Option<&crate::search_gen::Search>,
) -> Result<Vec<AppEntry>, String> {
    let cache = crate::datastore::icon_cache_dir(app);

    let mut seen = HashSet::new();
    let mut entries = Vec::new();
    for root in start_menu_roots() {
        if let Some(search) = search {
            search.bail_if_stale()?;
        }
        for entry in scan_dir(&root, cache.as_deref()) {
            if seen.insert(dedup_key(&entry)) {
                entries.push(entry);
            }
        }
    }

    // Packaged apps carry their own logo now: `systemicons` resolves icons from
    // a file path and an AUMID has none, so these are rendered through the shell
    // image factory instead — see `packaged::cached_logo`.
    //
    // A shell that will not enumerate costs the user their Store apps, not their
    // search, so this logs and leaves the Start Menu index alone.
    if let Some(search) = search {
        search.bail_if_stale()?;
    }
    match packaged::list(cache.as_deref()) {
        Ok(found) => entries.extend(found.into_iter().map(|app| AppEntry {
            name: app.name,
            path: app.aumid.clone(),
            target: app.aumid,
            icon: app.icon,
            kind: AppKind::Packaged,
        })),
        Err(e) => tracing::warn!("flux: could not list Store apps ({e}); Start Menu apps only"),
    }

    // Sorted after the merge so the two sources interleave rather than reading
    // as two blocks.
    entries.sort_by_key(|e| e.name.to_lowercase());
    Ok(entries)
}

/// Builds the `cmd` command line by hand. `Command::args` quotes for the C
/// runtime's rules, which `cmd.exe` does not follow: a shortcut named `AT&T.lnk`
/// would go unquoted and `&` would then split the line into two commands. The
/// empty `""` is `start`'s title argument, which it otherwise steals from the path.
///
/// A quote would end our quoting and a `%` would be expanded as a variable even
/// inside quotes, so paths containing either are refused rather than mangled.
fn launch_command_line(path: &str) -> Result<String, String> {
    if path.contains('"') || path.contains('%') {
        return Err(format!(
            "refusing to launch path containing a quote or percent sign: {path}"
        ));
    }
    // `/V:OFF` because a user with DelayedExpansion set in the registry would
    // otherwise have `!` expanded inside the quotes; `/D` skips AutoRun hooks.
    Ok(format!("/D /V:OFF /C start \"\" \"{path}\""))
}

/// Launches through `cmd /C start` so a `.lnk` opens with exactly the target,
/// arguments and working directory Explorer would use, and a document opens with
/// whatever it is associated with. Shared by `launch_app` and `recent::open_path`.
pub(crate) fn start(path: &str) -> Result<(), String> {
    // Without CREATE_NO_WINDOW the cmd host flashes a console over the overlay.
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    use std::os::windows::process::CommandExt;

    std::process::Command::new("cmd")
        .raw_arg(launch_command_line(path)?)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("failed to launch {path}: {e}"))
}

/// Hands the target straight to `ShellExecuteExW`, which takes it as one opaque
/// wide string — no command line is built and no process parses it again.
///
/// This is `tauri-plugin-opener`, already in the tree and already registered in
/// `lib.rs`; with its `shellexecute-on-windows` feature (which it enables) the
/// call is exactly that one API and nothing else.
///
/// The obvious cheaper answer, `Command::new("explorer").arg(target)`, was tried
/// first and is wrong: `explorer.exe` silently opens the Documents folder for any
/// URL carrying a query string. Verified on this machine — `https://example.com`
/// opened the browser, `https://example.com/?q=hello` opened Documents.
pub(crate) fn shell_open(target: &str) -> Result<(), String> {
    tauri_plugin_opener::open_url(target, None::<&str>)
        .map_err(|e| format!("failed to launch {target}: {e}"))
}

/// True for targets that must not be routed through `cmd`.
///
/// Two shapes qualify. A URL is percent-encoded, and `cmd` expands `%…%` even
/// inside quotes, so every multi-word web search — `%20` in the query string —
/// is either mangled or refused outright by `launch_command_line`'s guard. A
/// packaged app's AUMID contains a `!`, which `cmd` strips when the user has
/// DelayedExpansion enabled under `HKCU\Software\Microsoft\Command Processor`.
///
/// Everything else — plain file paths and `.lnk` shortcuts — keeps the proven
/// `cmd /C start` route, which is what gets a shortcut's arguments and working
/// directory right.
pub(crate) fn needs_shell_open(target: &str) -> bool {
    if packaged::is_packaged_aumid(target) {
        return true;
    }
    let lower = target.to_lowercase();
    if lower.starts_with("shell:") {
        return true;
    }
    // A URL scheme, as opposed to a drive letter: a scheme is letters, digits
    // and `+-.` only, and at least two characters — a single letter before a
    // colon is `C:`, and `C://x` is a path Windows normalises, not a URL.
    match target.split_once("://") {
        Some((scheme, _)) => {
            scheme.len() > 1
                && scheme.starts_with(|c: char| c.is_ascii_alphabetic())
                && scheme
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
        }
        None => false,
    }
}

/// Opens whatever `target` names, picking the launcher that will not mangle it.
/// Shared by `launch_app` and `recent::open_path`.
pub(crate) fn open(target: &str) -> Result<(), String> {
    if needs_shell_open(target) {
        return shell_open(target);
    }
    start(target)
}

/// Launches an indexed app, whichever source it came from.
///
/// Routed on the shape of `path` rather than an extra parameter, so the frontend
/// does not have to know the difference: a packaged app has no path to start and
/// the shell launches it by AUMID instead.
#[tauri::command(async)]
pub fn launch_app(path: String) -> Result<(), String> {
    if packaged::is_packaged_aumid(&path) {
        return shell_open(&format!("shell:AppsFolder\\{path}"));
    }
    open(&path)
}

/// Runs a program with arguments, for a user's own `/command`.
///
/// **An argv array, never a command line.** `launch_app` above routes through
/// the shell, which is right for "open the thing this path names" and is why
/// `launch_command_line` has to refuse a `"` or a `%` — it is building a string
/// that `cmd` will parse. This one hands the pieces to `CreateProcess`
/// separately, so there is no shell in the picture at all: `&&`, `|` and `>`
/// arrive at the program as characters in an argument, because nothing between
/// here and it is looking for operators.
///
/// That is what makes a user-authored command with arguments safe enough to
/// ship without a confirmation step. It launches and forgets, exactly as every
/// other launch here does — it does not wait, capture output or report an exit
/// code, and a command that needs any of those is a different feature.
#[tauri::command(async)]
pub fn run_program(path: String, args: Vec<String>) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    // Without this a console flashes over the overlay for the fraction of a
    // second the process takes to get going, the same as in `actions::spawn`.
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    if path.trim().is_empty() {
        return Err("a command with no program to run".into());
    }

    Command::new(&path)
        .args(&args)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("could not run {path}: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn callers_that_overlap_a_scan_share_its_answer() {
        let shared: SharedScan<u32> = SharedScan::new();
        // Both arrive before either has scanned, as the cards do at login.
        let first = shared.arrive();
        let second = shared.arrive();
        assert_eq!(shared.run(first, || Ok(1)), Ok(1));
        assert_eq!(
            shared.run(second, || panic!("the waiting caller scanned again")),
            Ok(1)
        );
    }

    #[test]
    fn a_caller_that_arrives_after_a_scan_gets_its_own() {
        let shared: SharedScan<u32> = SharedScan::new();
        assert_eq!(shared.run(shared.arrive(), || Ok(1)), Ok(1));
        // An app installed a second later must be in the next answer.
        assert_eq!(shared.run(shared.arrive(), || Ok(2)), Ok(2));
    }

    #[test]
    fn a_startup_index_that_lands_late_is_thrown_away() {
        let spent = std::sync::atomic::AtomicBool::new(false);
        let slot: Mutex<Option<u32>> = Mutex::new(None);
        // The first caller gave up waiting, found nothing and scanned.
        assert_eq!(take_unless_spent(&slot, &spent), None);
        // The startup scan lands after that.
        *slot.lock().unwrap() = Some(1);
        assert_eq!(take_unless_spent(&slot, &spent), None);
        assert_eq!(*slot.lock().unwrap(), None);
    }

    #[test]
    fn a_startup_index_that_landed_in_time_is_used_once() {
        let spent = std::sync::atomic::AtomicBool::new(false);
        let slot = Mutex::new(Some(1));
        assert_eq!(take_unless_spent(&slot, &spent), Some(1));
        assert_eq!(take_unless_spent(&slot, &spent), None);
    }

    #[test]
    fn a_scan_that_fails_is_not_shared() {
        let shared: SharedScan<u32> = SharedScan::new();
        let first = shared.arrive();
        let second = shared.arrive();
        assert!(shared.run(first, || Err("stale".into())).is_err());
        assert_eq!(shared.run(second, || Ok(7)), Ok(7));
    }
    use std::path::PathBuf;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("flux-apps-test-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Creates a real `.lnk` through the same COM object Explorer uses, so the
    /// tests exercise genuine shell-link bytes rather than a hand-rolled fixture.
    fn make_lnk(lnk: &Path, target: &Path) {
        let script = format!(
            "$s = (New-Object -ComObject WScript.Shell).CreateShortcut('{}'); \
             $s.TargetPath = '{}'; $s.Save()",
            lnk.display(),
            target.display()
        );
        let out = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .output()
            .expect("powershell should be available on Windows");
        assert!(
            out.status.success() && lnk.exists(),
            "failed to create {}: {}",
            lnk.display(),
            String::from_utf8_lossy(&out.stderr)
        );
    }

    fn make_lnk_with_args(lnk: &Path, target: &Path, args: &str) {
        let script = format!(
            "$s = (New-Object -ComObject WScript.Shell).CreateShortcut('{}'); \
             $s.TargetPath = '{}'; $s.Arguments = '{}'; $s.Save()",
            lnk.display(),
            target.display(),
            args
        );
        let out = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .output()
            .expect("powershell should be available on Windows");
        assert!(
            out.status.success() && lnk.exists(),
            "failed to create {}",
            lnk.display()
        );
    }

    /// A browser and its web apps share an executable and differ only in
    /// arguments; they are different apps. The same shortcut twice is not.
    #[test]
    fn shortcuts_to_one_executable_are_one_app_only_when_their_arguments_match() {
        let dir = temp_dir("dedup-args");
        let exe = Path::new(r"C:\Windows\System32\notepad.exe");
        make_lnk(&dir.join("Browser.lnk"), exe);
        make_lnk_with_args(
            &dir.join("Web app.lnk"),
            exe,
            "--app-id=webapp --profile-directory=Default",
        );
        make_lnk(&dir.join("Browser copy.lnk"), exe);

        let entries = scan_dir(&dir, None);
        let key = |name: &str| dedup_key(entries.iter().find(|e| e.name == name).unwrap());
        assert_ne!(
            key("Browser"),
            key("Web app"),
            "a web app must not hide its browser"
        );
        assert_eq!(
            key("Browser"),
            key("Browser copy"),
            "a duplicate shortcut still collapses"
        );

        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Startup is what runs at sign-in, not a list of apps to launch.
    #[test]
    fn skips_the_startup_folder() {
        let dir = temp_dir("startup");
        let startup = dir.join("Startup");
        std::fs::create_dir_all(&startup).unwrap();
        let exe = Path::new(r"C:\Windows\System32\notepad.exe");
        make_lnk(&dir.join("Notepad.lnk"), exe);
        make_lnk_with_args(&startup.join("Login thing.lnk"), exe, "--at-login");
        // A vendor's own folder that happens to be called Startup is kept.
        let vendor = dir.join("Contoso").join("Startup");
        std::fs::create_dir_all(&vendor).unwrap();
        make_lnk_with_args(&vendor.join("Contoso Launcher.lnk"), exe, "--contoso");

        let mut names: Vec<String> = scan_dir(&dir, None).into_iter().map(|e| e.name).collect();
        names.sort();
        assert_eq!(
            names,
            vec!["Contoso Launcher".to_string(), "Notepad".to_string()]
        );

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn scans_a_real_shortcut() {
        let dir = temp_dir("scan");
        make_lnk(
            &dir.join("Notepad.lnk"),
            Path::new(r"C:\Windows\System32\notepad.exe"),
        );

        let entries = scan_dir(&dir, None);

        assert_eq!(entries.len(), 1, "one .lnk should yield one entry");
        assert_eq!(entries[0].name, "Notepad");
        assert!(
            entries[0].target.to_lowercase().ends_with("notepad.exe"),
            "target should resolve to the exe, got {}",
            entries[0].target
        );
        assert_eq!(entries[0].path, dir.join("Notepad.lnk").to_string_lossy());
        assert!(entries[0].icon.is_none(), "no icon cache means no icon");

        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// The shell reader has to agree with the file-format reader about an
    /// ordinary shortcut before it can be trusted with the ones the format
    /// cannot answer for. A `.lnk` written by `IShellLinkW::SetPath` — which is
    /// what `make_lnk` drives through WScript.Shell — carries both a LinkInfo
    /// and an ItemIDList, so it is the one shortcut where the two readers can
    /// be put side by side.
    #[test]
    fn the_shell_reads_a_shortcuts_id_list() {
        let dir = temp_dir("idlist");
        let lnk = dir.join("Notepad.lnk");
        let notepad = Path::new(r"C:\Windows\System32\notepad.exe");
        make_lnk(&lnk, notepad);

        let from_shell = id_list_target(&lnk).expect("the shell should name this shortcut's PIDL");
        assert!(
            from_shell.eq_ignore_ascii_case(&notepad.to_string_lossy()),
            "the shell resolved {from_shell} rather than {}",
            notepad.display()
        );
        // And the two readers agree, which is what makes the fallback a
        // fallback rather than a second opinion.
        assert!(resolve_lnk_target(&lnk)
            .expect("the file format names it too")
            .eq_ignore_ascii_case(&from_shell));

        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// The MSI lookup is asked only about shortcuts the first two readers gave
    /// up on, and it has to say no about an ordinary one rather than guessing:
    /// a `.lnk` that is not advertised carries no Darwin descriptor at all, and
    /// `MsiGetShortcutTargetW` answers with an error and writes nothing.
    #[test]
    fn an_ordinary_shortcut_is_not_an_advertised_one() {
        let dir = temp_dir("advertised");
        let lnk = dir.join("Notepad.lnk");
        make_lnk(&lnk, Path::new(r"C:\Windows\System32\notepad.exe"));

        assert_eq!(advertised_target(&lnk), None);
        // A path that is not a shortcut at all takes the same way out.
        assert_eq!(advertised_target(&dir.join("nothing here.lnk")), None);

        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// The live half: a real advertised shortcut, which only an MSI can write.
    ///
    /// Run it with `cargo test -p flux --lib apps -- --ignored --nocapture`. It
    /// walks both Start Menus for a shortcut the file format cannot name, and
    /// reports what the shell made of it. It asserts nothing when it finds
    /// none — a machine whose installed software happens to write no advertised
    /// shortcut is not a failure of this code — and everything when it does:
    /// the whole point is that such a shortcut now resolves to a file that
    /// exists, which is what puts the app back in the index.
    #[test]
    #[ignore = "walks the real Start Menu; depends on what this machine has installed"]
    fn an_advertised_shortcut_in_the_start_menu_resolves() {
        let mut checked = 0;
        let mut recovered = Vec::new();
        for root in start_menus() {
            let mut shortcuts = Vec::new();
            collect_lnks(&root, &mut shortcuts);
            for lnk in shortcuts {
                checked += 1;
                let parsed = lnk::ShellLink::open(&lnk, lnk::encoding::WINDOWS_1252)
                    .ok()
                    .and_then(|link| resolve_target(&link));
                if parsed.is_some() {
                    continue;
                }
                let Some(target) = shell_target(&lnk) else {
                    println!("unresolved even by the shell: {}", lnk.display());
                    continue;
                };
                println!("{} -> {target}", lnk.display());
                assert!(
                    Path::new(&target).exists(),
                    "{} resolved to {target}, which is not on disk",
                    lnk.display()
                );
                recovered.push(lnk);
            }
        }
        println!(
            "{checked} shortcuts checked, {} recovered by the shell reader",
            recovered.len()
        );
    }

    fn start_menus() -> Vec<PathBuf> {
        ["ProgramData", "AppData"]
            .iter()
            .filter_map(|var| std::env::var(var).ok())
            .map(|base| {
                PathBuf::from(base)
                    .join("Microsoft")
                    .join("Windows")
                    .join("Start Menu")
            })
            .filter(|dir| dir.is_dir())
            .collect()
    }

    fn collect_lnks(dir: &Path, out: &mut Vec<PathBuf>) {
        let Ok(read) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in read.flatten() {
            let path = entry.path();
            if path.is_dir() {
                collect_lnks(&path, out);
            } else if path
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("lnk"))
            {
                out.push(path);
            }
        }
    }

    #[test]
    fn drops_shortcuts_whose_target_is_gone() {
        let dir = temp_dir("dead");
        let ghost = dir.join("ghost.exe");
        std::fs::write(&ghost, b"not really an exe").unwrap();
        make_lnk(&dir.join("Ghost.lnk"), &ghost);
        make_lnk(
            &dir.join("Notepad.lnk"),
            Path::new(r"C:\Windows\System32\notepad.exe"),
        );
        std::fs::remove_file(&ghost).unwrap();

        let entries = scan_dir(&dir, None);

        assert_eq!(
            entries.len(),
            1,
            "the dead-target shortcut should be dropped, got {:?}",
            entries.iter().map(|e| &e.name).collect::<Vec<_>>()
        );
        assert_eq!(entries[0].name, "Notepad");

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn skips_uninstallers_and_recurses_into_subdirs() {
        let dir = temp_dir("uninstall");
        let sub = dir.join("Some Vendor");
        std::fs::create_dir_all(&sub).unwrap();
        let notepad = Path::new(r"C:\Windows\System32\notepad.exe");
        make_lnk(&sub.join("Uninstall Some Vendor.lnk"), notepad);
        make_lnk(&sub.join("Some Vendor.lnk"), notepad);

        let entries = scan_dir(&dir, None);

        assert_eq!(entries.len(), 1, "uninstaller should be skipped");
        assert_eq!(entries[0].name, "Some Vendor");

        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Covers both sides of the icon cache: a real extraction is served from disk
    /// on the second call, and the zero-byte sentinel a failed extraction leaves
    /// behind reads back as "no icon" instead of an empty PNG or a fresh attempt.
    ///
    /// The sentinel is written by hand because `systemicons::get_icon` cannot be
    /// made to fail from a test — it answers every malformed or missing path with
    /// the shell's generic icon rather than an error.
    #[test]
    fn a_zero_byte_cache_entry_reads_back_as_no_icon() {
        let dir = temp_dir("icon");
        let notepad = r"C:\Windows\System32\notepad.exe";

        let cached = cache_icon(notepad, &dir).expect("notepad should yield an icon");
        assert!(
            std::fs::metadata(&cached).unwrap().len() > 0,
            "a real extraction is not empty"
        );
        assert_eq!(
            cache_icon(notepad, &dir).as_deref(),
            Some(cached.as_str()),
            "the second call is served from the cache"
        );

        std::fs::write(&cached, b"").unwrap();
        assert!(
            cache_icon(notepad, &dir).is_none(),
            "a zero-byte entry is a remembered failure, not a usable icon"
        );

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn launch_quotes_the_path_and_rejects_shell_metacharacters() {
        assert_eq!(
            launch_command_line(r"C:\Apps\AT&T.lnk").unwrap(),
            "/D /V:OFF /C start \"\" \"C:\\Apps\\AT&T.lnk\""
        );
        assert!(launch_command_line(r#"C:\a" & calc.exe"#).is_err());
        // cmd expands %VAR% even inside quotes, so a literal % cannot be passed through
        assert!(launch_command_line(r"C:\Apps\100%.lnk").is_err());
    }

    /// The two shapes `cmd` cannot carry intact. Both were live bugs: a
    /// multi-word web search reached `launch_command_line` as `%20`-encoded and
    /// was refused outright, and an AUMID's `!` is stripped when the user has
    /// DelayedExpansion on.
    #[test]
    fn urls_and_aumids_route_around_cmd() {
        assert!(
            needs_shell_open("https://www.google.com/search?q=budget%20spreadsheet%20notes"),
            "a multi-word web search is percent-encoded and cmd would eat it"
        );
        assert!(needs_shell_open("http://example.com/a+b"));
        assert!(
            needs_shell_open("Microsoft.WindowsCalculator_8wekyb3d8bbwe!App"),
            "a packaged AUMID carries a bare !"
        );
        assert!(needs_shell_open(
            r"shell:AppsFolder\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App"
        ));

        // Plain paths keep the cmd route, which is what gets a .lnk's arguments
        // and working directory right.
        assert!(!needs_shell_open(r"C:\Apps\Some App.lnk"));
        assert!(!needs_shell_open(r"C:\Users\me\quarterly report.docx"));
        assert!(!needs_shell_open(r"\\server\share\notes.txt"));
        assert!(!needs_shell_open("C://not-a-scheme"));
    }

    #[test]
    fn expand_env_substitutes_known_vars_and_leaves_the_rest_alone() {
        std::env::set_var("FLUX_TEST_VAR", r"C:\Flux");

        assert_eq!(expand_env(r"%FLUX_TEST_VAR%\app.exe"), r"C:\Flux\app.exe");
        assert_eq!(expand_env(r"C:\plain\path.exe"), r"C:\plain\path.exe");
        assert_eq!(
            expand_env(r"%FLUX_NO_SUCH_VAR%\app.exe"),
            r"%FLUX_NO_SUCH_VAR%\app.exe",
            "an unknown variable stays literal so the existence check rejects it"
        );
        assert_eq!(
            expand_env(r"C:\weird\50%\app.exe"),
            r"C:\weird\50%\app.exe",
            "an unterminated % is passed through, not swallowed"
        );
        assert_eq!(
            expand_env(r"%FLUX_TEST_VAR%\%FLUX_TEST_VAR%"),
            r"C:\Flux\C:\Flux",
            "every occurrence is expanded, not just the first"
        );
    }

    #[test]
    fn normalize_resolves_dot_segments_including_climbs_above_the_working_dir() {
        assert_eq!(
            normalize(Path::new(r"C:\Program Files\Vendor\..\Other\app.exe")),
            PathBuf::from(r"C:\Program Files\Other\app.exe")
        );
        assert_eq!(
            normalize(Path::new(
                r"C:\Program Files\Vendor\Sub\..\..\..\Tools\app.exe"
            )),
            PathBuf::from(r"C:\Tools\app.exe"),
            "a relative path may climb clear out of the working dir"
        );
        assert_eq!(
            normalize(Path::new(r"C:\Apps\.\app.exe")),
            PathBuf::from(r"C:\Apps\app.exe")
        );
    }

    fn encode_png(pixels: image::RgbaImage) -> Vec<u8> {
        let mut out = std::io::Cursor::new(Vec::new());
        pixels
            .write_to(&mut out, image::ImageFormat::Png)
            .expect("png encode");
        out.into_inner()
    }

    #[test]
    fn blank_png_detection_separates_empty_icons_from_real_ones() {
        let transparent = encode_png(image::RgbaImage::new(8, 8));
        assert!(
            is_blank_png(&transparent),
            "a fully transparent icon is what the shell returns for 7zFM.exe and friends"
        );

        let mut drawn = image::RgbaImage::new(8, 8);
        drawn.put_pixel(3, 3, image::Rgba([0, 0, 0, 1]));
        assert!(
            !is_blank_png(&encode_png(drawn)),
            "a single barely-visible pixel is still an icon"
        );

        assert!(is_blank_png(b"not a png"), "garbage is not servable either");
    }

    /// Hits the real Start Menu, so it is opt-in: `cargo test -- --ignored`.
    #[test]
    #[ignore]
    fn index_returns_entries() {
        let entries: Vec<AppEntry> = start_menu_roots()
            .iter()
            .flat_map(|root| scan_dir(root, None))
            .collect();

        println!("indexed {} entries from the real Start Menu", entries.len());
        assert!(!entries.is_empty(), "the real Start Menu should have apps");
    }
}
