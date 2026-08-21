use windows::core::{HSTRING, PWSTR};
use windows::Win32::System::Com::{
    CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_MULTITHREADED,
};
use windows::Win32::UI::Shell::{
    BHID_EnumItems, IEnumShellItems, IShellItem, SHCreateItemFromParsingName, SIGDN,
    SIGDN_NORMALDISPLAY, SIGDN_PARENTRELATIVEPARSING,
};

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
struct ComGuard(bool);

impl ComGuard {
    fn new() -> Self {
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
}

/// Every packaged app the shell knows about.
///
/// `shell:AppsFolder` is the "all applications" list, so it includes Win32
/// programs as well; those are dropped here because the Start Menu `.lnk` scan
/// already found them, with real icons and real target paths.
///
/// Errors are swallowed into an empty list by the caller: a shell that will not
/// enumerate should cost the user their Store apps, not their search.
pub fn list() -> Result<Vec<PackagedApp>, String> {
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
            out.push(PackagedApp { name, aumid });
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

/// True for a packaged (Store/UWP) app's AppUserModelID.
///
/// A packaged AUMID is `PackageFamilyName!ApplicationId` — the `!` is what
/// separates it from a Win32 entry, which `shell:AppsFolder` gives as a file
/// system path or a shell GUID path. Path separators rule out the shapes that
/// happen to contain a `!` in a folder name.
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
        let apps = list().expect("enumeration failed");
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
