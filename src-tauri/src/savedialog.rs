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
//! COM only, so the whole module is Windows-only and its one function returns
//! `None` everywhere the dialog cannot be shown — a cancelled dialog and an
//! unavailable one are the same answer to the caller: nothing was chosen.

use std::path::PathBuf;

use windows::core::PCWSTR;
use windows::Win32::Foundation::HWND;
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

/// Shows a save-file dialog and returns the path the user chose.
///
/// `None` means cancelled, refused or unavailable. `filter_label` and
/// `filter_pattern` are one filter (`"Zip archive"`, `"*.zip"`); the extension
/// is appended by the dialog when the user does not type one.
pub fn save_file(
    title: &str,
    default_name: &str,
    filter_label: &str,
    filter_pattern: &str,
) -> Option<PathBuf> {
    // Apartment-threaded, and initialised per call: this runs on Tauri's async
    // command pool, whose threads are shared and may never have been
    // initialised. `RPC_E_CHANGED_MODE` means somebody else already did it in
    // this thread's preferred mode, which is fine — the dialog works either
    // way — and is the one failure that must not abort the call.
    let init = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    let owned = init.is_ok();
    if !owned && init != windows::Win32::Foundation::RPC_E_CHANGED_MODE {
        tracing::warn!("flux: COM would not start for the save dialog: {init:?}");
        return None;
    }

    let chosen = (|| -> windows::core::Result<Option<PathBuf>> {
        let dialog: IFileSaveDialog =
            unsafe { CoCreateInstance(&FileSaveDialog, None, CLSCTX_INPROC_SERVER)? };

        let title_w = wide(title);
        let name_w = wide(default_name);
        let label_w = wide(filter_label);
        let pattern_w = wide(filter_pattern);
        let ext_w = wide(filter_pattern.trim_start_matches("*."));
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
            // a failure: it is the user answering the question.
            if dialog.Show(None::<HWND>).is_err() {
                return Ok(None);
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

    match chosen {
        Ok(path) => path,
        Err(e) => {
            tracing::warn!("flux: the save dialog failed: {e}");
            None
        }
    }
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
        assert_eq!("*.zip".trim_start_matches("*."), "zip");
    }
}
