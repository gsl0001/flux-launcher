//! What every window obeys about the theme, beyond the config: safe mode, and a
//! theme the runtime check or the watchdog turned off. In memory only; a
//! restart forgets both, and the config is never touched.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

/// Must match `THEME_STATUS_EVENT` in `themeStatus.ts`.
pub const THEME_STATUS_EVENT: &str = "flux:theme-status";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct DisabledTheme {
    pub id: String,
    /// The content hash the window computed; a saved edit changes it.
    pub hash: String,
    /// `search-hidden` or `slow`.
    pub reason: String,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct ThemeStatus {
    pub safe_mode: bool,
    pub disabled: Option<DisabledTheme>,
}

static STATUS: Mutex<ThemeStatus> = Mutex::new(ThemeStatus {
    safe_mode: false,
    disabled: None,
});

/// Records the turned-off theme; false when it was already the one recorded.
fn apply_disable(status: &mut ThemeStatus, theme: DisabledTheme) -> bool {
    let changed = status.disabled.as_ref() != Some(&theme);
    status.disabled = Some(theme);
    changed
}

/// Forgets the turned-off theme; false when none was recorded.
fn apply_clear(status: &mut ThemeStatus) -> bool {
    status.disabled.take().is_some()
}

/// Sets safe mode; false when it already had that value.
fn apply_safe(status: &mut ThemeStatus, on: bool) -> bool {
    std::mem::replace(&mut status.safe_mode, on) != on
}

fn update(app: &AppHandle, f: impl FnOnce(&mut ThemeStatus) -> bool) {
    let snapshot = {
        let mut s = STATUS.lock().unwrap_or_else(|e| e.into_inner());
        if !f(&mut s) {
            return;
        }
        s.clone()
    };
    if let Err(e) = app.emit(THEME_STATUS_EVENT, snapshot) {
        tracing::warn!("flux: could not announce the theme status: {e}");
    }
}

#[tauri::command]
pub fn theme_status() -> ThemeStatus {
    STATUS.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

#[tauri::command]
pub fn disable_theme(app: AppHandle, theme: DisabledTheme) {
    tracing::warn!("flux: theme {} turned off: {}", theme.id, theme.reason);
    update(&app, |s| apply_disable(s, theme));
}

/// Picking another theme forgets the turned-off one, so picking it again
/// later gives it a fresh check rather than leaving it off until a restart.
#[tauri::command]
pub fn clear_disabled_theme(app: AppHandle) {
    update(&app, apply_clear);
}

pub fn set_safe(app: &AppHandle, on: bool) {
    update(app, |s| apply_safe(s, on));
}

#[tauri::command]
pub fn set_safe_mode(app: AppHandle, on: bool) {
    set_safe(&app, on);
}

/// True when a launch (or a second launch handing over) asked for safe mode.
pub fn wants_safe_mode(args: &[String]) -> bool {
    args.iter().any(|a| a == "--safe-mode")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn theme(hash: &str) -> DisabledTheme {
        DisabledTheme {
            id: "user:neon".into(),
            hash: hash.into(),
            reason: "search-hidden".into(),
        }
    }

    #[test]
    fn only_the_exact_flag_asks_for_safe_mode() {
        let args = |v: &[&str]| v.iter().map(|a| a.to_string()).collect::<Vec<_>>();
        assert!(wants_safe_mode(&args(&["flux.exe", "--safe-mode"])));
        assert!(!wants_safe_mode(&args(&["flux.exe"])));
        assert!(!wants_safe_mode(&args(&[
            "flux.exe",
            "--safe-mode=1",
            "safe-mode"
        ])));
    }

    #[test]
    fn clearing_forgets_the_turned_off_theme_once() {
        let mut s = ThemeStatus::default();
        assert!(!apply_clear(&mut s));
        apply_disable(&mut s, theme("a"));
        assert!(apply_clear(&mut s));
        assert_eq!(s.disabled, None);
        assert!(!apply_clear(&mut s));
    }

    #[test]
    fn disabling_the_same_theme_twice_reports_no_change() {
        let mut s = ThemeStatus::default();
        assert!(apply_disable(&mut s, theme("a")));
        assert!(!apply_disable(&mut s, theme("a")));
        assert_eq!(s.disabled, Some(theme("a")));
    }

    #[test]
    fn an_edited_theme_replaces_the_disabled_one() {
        let mut s = ThemeStatus::default();
        apply_disable(&mut s, theme("a"));
        assert!(apply_disable(&mut s, theme("b")));
        assert_eq!(s.disabled, Some(theme("b")));
    }

    #[test]
    fn safe_mode_reports_a_change_only_when_the_value_flips() {
        let mut s = ThemeStatus::default();
        assert!(!apply_safe(&mut s, false));
        assert!(apply_safe(&mut s, true));
        assert!(!apply_safe(&mut s, true));
        assert!(s.safe_mode);
        assert!(apply_safe(&mut s, false));
    }

    #[test]
    fn safe_mode_leaves_the_disabled_theme_alone() {
        let mut s = ThemeStatus::default();
        apply_disable(&mut s, theme("a"));
        apply_safe(&mut s, true);
        assert_eq!(s.disabled, Some(theme("a")));
    }
}
