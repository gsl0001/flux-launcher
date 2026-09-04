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
use windows::Win32::UI::Shell::{FileSaveDialog, IFileSaveDialog, SIGDN_FILESYSPATH};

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

#[cfg(test)]
mod tests {
    use super::*;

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
    fn the_default_extension_drops_the_wildcard() {
        assert_eq!(default_extension("*.zip"), "zip");
        // A pattern that is already an extension is left alone rather than
        // trimmed to nothing.
        assert_eq!(default_extension("zip"), "zip");
    }
}
