//! Starting at sign-in, for both ways Flux can be installed.
//!
//! The MSI build writes the HKCU `Run` key through `tauri-plugin-autostart`. An
//! MSIX package (the Microsoft Store build) cannot: its registry writes land in
//! the package's private hive, which Windows never reads at sign-in. There the
//! switch is the `windows.startupTask` its manifest declares, driven through
//! `StartupTask`.

use std::future::IntoFuture;

use tauri::AppHandle;
use tauri_plugin_autostart::ManagerExt;
use windows::core::HSTRING;
use windows::ApplicationModel::{StartupTask, StartupTaskState};
use windows::Win32::Foundation::APPMODEL_ERROR_NO_PACKAGE;
use windows::Win32::Storage::Packaging::Appx::GetCurrentPackageFullName;

/// The `TaskId` of the manifest's `uap5:StartupTask`.
const TASK_ID: &str = "FluxStartup";

/// True when this process runs from an MSIX package.
pub(crate) fn is_packaged() -> bool {
    let mut len = 0u32;
    // With no buffer this answers "too small" for a packaged process and
    // "no package" for everything else; only the second is a no.
    let status = unsafe { GetCurrentPackageFullName(&mut len, None) };
    status != APPMODEL_ERROR_NO_PACKAGE
}

/// The package family name, when this process runs from an MSIX package.
pub(crate) fn package_family_name() -> Option<String> {
    use windows::Win32::Storage::Packaging::Appx::GetCurrentPackageFamilyName;
    let mut len = 0u32;
    unsafe {
        let _ = GetCurrentPackageFamilyName(&mut len, None);
    }
    if len == 0 {
        return None;
    }
    let mut buf = vec![0u16; len as usize];
    let status = unsafe {
        GetCurrentPackageFamilyName(&mut len, Some(windows::core::PWSTR(buf.as_mut_ptr())))
    };
    if status.is_err() {
        return None;
    }
    Some(String::from_utf16_lossy(
        &buf[..len.saturating_sub(1) as usize],
    ))
}

fn task() -> Result<StartupTask, String> {
    let op = StartupTask::GetAsync(&HSTRING::from(TASK_ID)).map_err(|e| e.message())?;
    crate::media::wait(op.into_future()).map_err(|e| e.message())
}

fn is_on(state: StartupTaskState) -> bool {
    state == StartupTaskState::Enabled || state == StartupTaskState::EnabledByPolicy
}

#[tauri::command(async)]
pub fn autostart_is_enabled(app: AppHandle) -> Result<bool, String> {
    if !is_packaged() {
        return app.autolaunch().is_enabled().map_err(|e| e.to_string());
    }
    let _com = crate::packaged::ComGuard::new();
    Ok(is_on(task()?.State().map_err(|e| e.message())?))
}

#[tauri::command(async)]
pub fn autostart_enable(app: AppHandle) -> Result<(), String> {
    if !is_packaged() {
        return app.autolaunch().enable().map_err(|e| e.to_string());
    }
    let _com = crate::packaged::ComGuard::new();
    let op = task()?.RequestEnableAsync().map_err(|e| e.message())?;
    let state = crate::media::wait(op.into_future()).map_err(|e| e.message())?;
    // A user who turned Flux off in Task Manager's Startup apps has to turn it
    // back on there; Windows does not let the app override that choice.
    if is_on(state) {
        Ok(())
    } else {
        Err("Turned off in Task Manager › Startup apps. Turn Flux on there.".into())
    }
}

#[tauri::command(async)]
pub fn autostart_disable(app: AppHandle) -> Result<(), String> {
    if !is_packaged() {
        return app.autolaunch().disable().map_err(|e| e.to_string());
    }
    let _com = crate::packaged::ComGuard::new();
    task()?.Disable().map_err(|e| e.message())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_test_binary_is_not_packaged() {
        assert!(!is_packaged());
    }
}
