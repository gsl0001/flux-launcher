//! The "where should this go?" picker, for PA-51's bundle (ST-16, PR-7).
//!
//! Hand-rolled on `IFileSaveDialog` rather than taken from
//! `tauri-plugin-dialog`, and that is a PA-61 decision rather than a taste one:
//! the plugin is a new npm package, a new crate, an extra capability in the
//! ACL and the `rfd` tree behind it, all to open the one dialog this product
//! opens. `Win32_UI_Shell` is already an enabled feature of the `windows` crate
//! that is already in the tree, so this adds no crates at all — which is the
//! bar `Cargo.toml` records for `image` and applies here unchanged.
//!
//! COM only, so the whole module is Windows-only. `Ok(None)` is the user
//! cancelling and `Err` is the dialog failing — two different things, told
//! apart by the one HRESULT Windows uses to say "cancelled", so a picker that
//! could not be shown at all is reported rather than read as a shrug.

use std::path::PathBuf;

use windows::core::PCWSTR;
use windows::Win32::Foundation::{ERROR_CANCELLED, HWND};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED,
};
use windows::Win32::UI::Shell::Common::COMDLG_FILTERSPEC;
use windows::Win32::UI::Shell::{
    FileOpenDialog, FileSaveDialog, IFileOpenDialog, IFileSaveDialog, FILEOPENDIALOGOPTIONS,
    FOS_FILEMUSTEXIST, FOS_FORCEFILESYSTEM, FOS_PATHMUSTEXIST, SIGDN_FILESYSPATH,
};

/// A NUL-terminated UTF-16 buffer, kept alive for as long as the `PCWSTR` into
/// it is used — which is why these are bound to locals at the call site rather
/// than built inline.
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// The extension the dialog appends when the user types none.
///
/// A named function rather than a `trim_start_matches` inline, so the rule the
/// test asserts is the rule the dialog is given.
fn default_extension(filter_pattern: &str) -> &str {
    filter_pattern.trim_start_matches("*.")
}

/// Shows a save-file dialog and returns the path the user chose.
///
/// `Ok(None)` is the user cancelling. `Err` is the dialog failing, with the
/// HRESULT in it — including COM refusing to start, which used to be silently
/// indistinguishable from a cancel.
///
/// `owner` is the window handle the dialog is modal to. Without it Windows
/// parents the dialog to the desktop: it can fall behind Settings, and the
/// window it belongs to stays clickable underneath. An `isize` rather than an
/// `HWND` because Tauri hands out a handle from its own version of the
/// `windows` crate, and the two `HWND` types are not the same type.
///
/// `filter_label` and `filter_pattern` are one filter (`"Zip archive"`,
/// `"*.zip"`).
pub fn save_file(
    owner: Option<isize>,
    title: &str,
    default_name: &str,
    filter_label: &str,
    filter_pattern: &str,
) -> Result<Option<PathBuf>, String> {
    // Apartment-threaded, and initialised per call: this runs on Tauri's async
    // command pool, whose threads are shared and may never have been
    // initialised. `RPC_E_CHANGED_MODE` means somebody else already did it in
    // this thread's preferred mode, which is fine — the dialog works either
    // way — and is the one failure that must not abort the call.
    let init = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    let owned = init.is_ok();
    if !owned && init != windows::Win32::Foundation::RPC_E_CHANGED_MODE {
        tracing::warn!("flux: COM would not start for the save dialog: {init:?}");
        return Err(format!("the save dialog could not be started ({init:?})"));
    }

    let chosen = (|| -> windows::core::Result<Option<PathBuf>> {
        let dialog: IFileSaveDialog =
            unsafe { CoCreateInstance(&FileSaveDialog, None, CLSCTX_INPROC_SERVER)? };

        let title_w = wide(title);
        let name_w = wide(default_name);
        let label_w = wide(filter_label);
        let pattern_w = wide(filter_pattern);
        let ext_w = wide(default_extension(filter_pattern));
        let filters = [COMDLG_FILTERSPEC {
            pszName: PCWSTR(label_w.as_ptr()),
            pszSpec: PCWSTR(pattern_w.as_ptr()),
        }];

        unsafe {
            dialog.SetTitle(PCWSTR(title_w.as_ptr()))?;
            dialog.SetFileName(PCWSTR(name_w.as_ptr()))?;
            dialog.SetFileTypes(&filters)?;
            dialog.SetDefaultExtension(PCWSTR(ext_w.as_ptr()))?;
            // A cancelled dialog is `HRESULT_FROM_WIN32(ERROR_CANCELLED)`, not
            // a failure: it is the user answering the question. Every other
            // HRESULT is the dialog failing, and is carried out to the caller.
            let owner = owner.map(|h| HWND(h as *mut core::ffi::c_void));
            if let Err(e) = dialog.Show(owner) {
                if e.code() == ERROR_CANCELLED.to_hresult() {
                    return Ok(None);
                }
                return Err(e);
            }
            let item = dialog.GetResult()?;
            let path = item.GetDisplayName(SIGDN_FILESYSPATH)?;
            let chosen = path.to_string().map(PathBuf::from).ok();
            // `GetDisplayName` allocates with the shell allocator, and the
            // caller frees it. `PWSTR` does not do that for us.
            windows::Win32::System::Com::CoTaskMemFree(Some(path.0 as *const _));
            Ok(chosen)
        }
    })();

    if owned {
        unsafe { CoUninitialize() };
    }

    chosen.map_err(|e| {
        tracing::warn!("flux: the save dialog failed: {e}");
        format!("the save dialog failed ({})", e.code())
    })
}

/// The options an open dialog runs with: an existing, real file, never a
/// virtual shell item that has no path to read.
fn open_options(current: FILEOPENDIALOGOPTIONS) -> FILEOPENDIALOGOPTIONS {
    current | FOS_FILEMUSTEXIST | FOS_PATHMUSTEXIST | FOS_FORCEFILESYSTEM
}

/// Shows an open-file dialog and returns the file the user chose. The twin of
/// `save_file`, with the same contract: `Ok(None)` is a cancel, `Err` is the
/// dialog failing.
pub fn open_file(
    owner: Option<isize>,
    title: &str,
    ok_label: &str,
    filter_label: &str,
    filter_pattern: &str,
) -> Result<Option<PathBuf>, String> {
    let init = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    let owned = init.is_ok();
    if !owned && init != windows::Win32::Foundation::RPC_E_CHANGED_MODE {
        tracing::warn!("flux: COM would not start for the open dialog: {init:?}");
        return Err(format!("the open dialog could not be started ({init:?})"));
    }

    let chosen = (|| -> windows::core::Result<Option<PathBuf>> {
        let dialog: IFileOpenDialog =
            unsafe { CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)? };
        let title_w = wide(title);
        let ok_w = wide(ok_label);
        let label_w = wide(filter_label);
        let pattern_w = wide(filter_pattern);
        let filters = [COMDLG_FILTERSPEC {
            pszName: PCWSTR(label_w.as_ptr()),
            pszSpec: PCWSTR(pattern_w.as_ptr()),
        }];
        unsafe {
            dialog.SetOptions(open_options(dialog.GetOptions()?))?;
            dialog.SetTitle(PCWSTR(title_w.as_ptr()))?;
            dialog.SetOkButtonLabel(PCWSTR(ok_w.as_ptr()))?;
            dialog.SetFileTypes(&filters)?;
            let owner = owner.map(|h| HWND(h as *mut core::ffi::c_void));
            if let Err(e) = dialog.Show(owner) {
                if e.code() == ERROR_CANCELLED.to_hresult() {
                    return Ok(None);
                }
                return Err(e);
            }
            let item = dialog.GetResult()?;
            let path = item.GetDisplayName(SIGDN_FILESYSPATH)?;
            let chosen = path.to_string().map(PathBuf::from).ok();
            windows::Win32::System::Com::CoTaskMemFree(Some(path.0 as *const _));
            Ok(chosen)
        }
    })();

    if owned {
        unsafe { CoUninitialize() };
    }
    chosen.map_err(|e| {
        tracing::warn!("flux: the open dialog failed: {e}");
        format!("the open dialog failed ({})", e.code())
    })
}

/// The window handle a dialog is made modal to, or `None` when it cannot be
/// read — in which case Windows parents it to the desktop, which is worse but
/// still a dialog.
pub(crate) fn owner_of(window: &tauri::WebviewWindow) -> Option<isize> {
    match window.hwnd() {
        Ok(h) => Some(h.0 as isize),
        Err(e) => {
            tracing::warn!("flux: no window handle to own a file dialog: {e}");
            None
        }
    }
}

/// ST-12's export, first half: where should it go?
///
/// A picker and a Rust write, rather than the blob-URL download it was. That
/// version created an object URL, clicked a synthetic link and revoked the URL
/// in the same tick — the revoke races the browser's fetch of the blob, so the
/// file either arrived or silently did not depending on how the WebView2 build
/// scheduled the two. The picker is also the honest shape: the user chooses
/// where their snippets land, exactly as they do for a diagnostics bundle.
///
/// `Ok(None)` is a cancelled dialog, which is an answer and not a failure.
#[tauri::command(async)]
pub fn pick_snippets_export_path(window: tauri::WebviewWindow) -> Result<Option<String>, String> {
    Ok(save_file(
        owner_of(&window),
        "Export snippets",
        "flux-snippets.json",
        "JSON file",
        "*.json",
    )?
    .map(|p| p.to_string_lossy().to_string()))
}

/// ST-12's export, second half: write it.
///
/// The text comes from `snippets_export` here rather than from the frontend, so
/// what is written is the store's own serialisation and never a string that has
/// been through the bridge and back.
#[tauri::command(async)]
pub fn write_snippets_export(app: tauri::AppHandle, path: String) -> Result<String, String> {
    let json = crate::snippets::snippets_export(app)?;
    write_text(std::path::Path::new(&path), &json)?;
    Ok(path)
}

/// The write, split out so its failures have a test without a dialog.
///
/// Through `config::write_atomic` — temp file, then rename — because the user
/// picked this path, and picking one that already holds an export means the old
/// one is opened and truncated before the new bytes land. A failure in that
/// window used to leave an empty file where their previous export had been.
fn write_text(path: &std::path::Path, body: &str) -> Result<(), String> {
    crate::config::write_atomic(path, body.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// ST-12: the export writes the bytes it was given, and a write that cannot
    /// happen is reported with the path in it rather than swallowed.
    #[test]
    fn the_export_write_round_trips_and_names_what_failed() {
        let dir = std::env::temp_dir().join(format!("flux-snippets-export-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join("nested").join("flux-snippets.json");
        write_text(&path, "{\"version\":1,\"snippets\":[]}").expect("the export should be written");
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "{\"version\":1,\"snippets\":[]}"
        );

        // A directory where a file should be: the one failure a picker can
        // still hand back, and the message says which path could not be
        // written rather than reporting a bare OS error.
        let taken = dir.join("taken");
        std::fs::create_dir_all(&taken).unwrap();
        let refused = write_text(&taken, "x").expect_err("a directory is not a file");
        assert!(
            refused.contains("taken"),
            "the message names the path: {refused}"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// ST-12 end to end, on the half that touches the disk: the JSON
    /// `snippets_export` produces is what the picked path holds afterwards, an
    /// export written over an older one is replaced rather than truncated, and
    /// a write that cannot finish leaves the previous export exactly as it was.
    ///
    /// The command itself takes a concrete `AppHandle` — the store it reads is
    /// the running app's — so what is exercised here is everything from the
    /// serialised body down.
    #[test]
    fn an_export_replaces_the_previous_one_whole_or_not_at_all() {
        let dir = std::env::temp_dir().join(format!("flux-export-atomic-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("flux-snippets.json");

        let first = serde_json::to_string_pretty(&serde_json::json!({
            "version": 1,
            "snippets": [{ "id": "a", "trigger": ";sig", "body": "Best,\nJo" }],
        }))
        .unwrap();
        write_text(&path, &first).expect("the first export");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), first);

        // A shorter body over a longer one: with a truncating write the tail of
        // the old export would still be there.
        let second = "{\"version\":1,\"snippets\":[]}";
        write_text(&path, second).expect("the second export");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), second);

        // A write that cannot land. The bytes go to a temp file, so the export
        // the user already had is untouched and no half-written file is left
        // beside it.
        let mut perms = std::fs::metadata(&path).unwrap().permissions();
        perms.set_readonly(true);
        std::fs::set_permissions(&path, perms).unwrap();
        let refused = write_text(&path, "{\"version\":1,\"snippets\":[\"lost\"]}")
            .expect_err("a read-only file cannot be replaced");
        assert!(refused.contains("flux-snippets.json"), "{refused}");
        let mut perms = std::fs::metadata(&path).unwrap().permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        std::fs::set_permissions(&path, perms).unwrap();

        assert_eq!(std::fs::read_to_string(&path).unwrap(), second);
        let leftovers: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok().map(|e| e.file_name().to_string_lossy().to_string()))
            .filter(|name| name.ends_with(".tmp"))
            .collect();
        assert!(
            leftovers.is_empty(),
            "temp files left behind: {leftovers:?}"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The dialog itself needs a desktop and a user, so what is testable here
    /// is the buffer contract every argument depends on: NUL-terminated, and
    /// long enough to hold the terminator.
    #[test]
    fn a_wide_string_is_nul_terminated() {
        let w = wide("flux.zip");
        assert_eq!(w.len(), "flux.zip".len() + 1);
        assert_eq!(*w.last().unwrap(), 0);
    }

    #[test]
    fn the_open_dialog_options_require_an_existing_file_system_file() {
        use windows::Win32::UI::Shell::FOS_ALLOWMULTISELECT;
        let opts = open_options(FILEOPENDIALOGOPTIONS(0));
        assert!(opts.contains(FOS_FILEMUSTEXIST));
        assert!(opts.contains(FOS_FORCEFILESYSTEM));
        assert!(opts.contains(FOS_PATHMUSTEXIST));
        assert!(!opts.contains(FOS_ALLOWMULTISELECT));
    }

    #[test]
    fn the_default_extension_drops_the_wildcard() {
        assert_eq!(default_extension("*.zip"), "zip");
        // A pattern that is already an extension is left alone rather than
        // trimmed to nothing.
        assert_eq!(default_extension("zip"), "zip");
    }
}
