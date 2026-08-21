use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

const CONFIG_FILE: &str = "flux.config.json";

#[derive(Serialize, Deserialize, Clone)]
#[serde(default)]
pub struct FluxConfig {
    pub onboarded: bool,
    pub hotkey: String,
    pub accent: String,
    pub autostart: bool,
    pub opacity: f32,
    pub pins: Vec<String>,
    pub workspaces: Vec<Workspace>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Workspace {
    pub name: String,
    pub icon: String,
    pub apps: Vec<String>,
}

impl Default for FluxConfig {
    fn default() -> Self {
        Self {
            onboarded: false,
            hotkey: "Ctrl+Space".into(),
            accent: "orange".into(),
            autostart: false,
            opacity: 0.85,
            pins: Vec::new(),
            workspaces: Vec::new(),
        }
    }
}

/// Reads the config, falling back to defaults whenever the file is missing or
/// unreadable. A file that exists but does not parse is moved aside to
/// `<name>.bak` so the user can recover it rather than having it overwritten
/// by the next save.
pub fn load(path: &Path) -> FluxConfig {
    let Ok(bytes) = std::fs::read(path) else {
        return FluxConfig::default();
    };

    match serde_json::from_slice(&bytes) {
        Ok(cfg) => cfg,
        Err(_) => {
            let mut backup = path.as_os_str().to_owned();
            backup.push(".bak");
            let _ = std::fs::rename(path, PathBuf::from(backup));
            FluxConfig::default()
        }
    }
}

pub fn save(path: &Path, cfg: &FluxConfig) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    std::fs::write(path, json).map_err(|e| e.to_string())
}

fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join(CONFIG_FILE))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_config(app: AppHandle) -> Result<FluxConfig, String> {
    Ok(load(&config_path(&app)?))
}

#[tauri::command]
pub fn set_config(app: AppHandle, cfg: FluxConfig) -> Result<(), String> {
    save(&config_path(&app)?, &cfg)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// Each test gets its own temp dir so they can run in parallel without
    /// fighting over the same config file.
    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("flux-config-test-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn fixture() -> FluxConfig {
        FluxConfig {
            onboarded: true,
            hotkey: "Alt+Space".into(),
            accent: "purple".into(),
            autostart: true,
            opacity: 0.5,
            pins: vec!["C:\\a.exe".into(), "C:\\b.exe".into()],
            workspaces: vec![Workspace {
                name: "Dev".into(),
                icon: "code".into(),
                apps: vec!["C:\\code.exe".into()],
            }],
        }
    }

    #[test]
    fn load_missing_path_returns_defaults() {
        let dir = temp_dir("missing");
        let cfg = load(&dir.join("flux.config.json"));

        assert_eq!(cfg.hotkey, "Ctrl+Space");
        assert_eq!(cfg.accent, "orange");
        assert_eq!(cfg.opacity, 0.85);
        assert!(!cfg.onboarded);
        assert!(cfg.pins.is_empty());
        assert!(cfg.workspaces.is_empty());

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn save_then_load_round_trips() {
        let dir = temp_dir("roundtrip");
        // nested path proves save creates parent dirs
        let path = dir.join("nested").join("flux.config.json");
        let original = fixture();

        save(&path, &original).unwrap();
        let loaded = load(&path);

        assert_eq!(loaded.onboarded, original.onboarded);
        assert_eq!(loaded.hotkey, original.hotkey);
        assert_eq!(loaded.accent, original.accent);
        assert_eq!(loaded.autostart, original.autostart);
        assert_eq!(loaded.opacity, original.opacity);
        assert_eq!(loaded.pins, original.pins);
        assert_eq!(loaded.workspaces.len(), 1);
        assert_eq!(loaded.workspaces[0].name, "Dev");
        assert_eq!(loaded.workspaces[0].icon, "code");
        assert_eq!(loaded.workspaces[0].apps, vec!["C:\\code.exe".to_string()]);

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn load_corrupt_file_backs_it_up_and_returns_defaults() {
        let dir = temp_dir("corrupt");
        let path = dir.join("flux.config.json");
        let corrupt = b"{ this is not json";
        std::fs::write(&path, corrupt).unwrap();

        let cfg = load(&path);

        assert_eq!(cfg.hotkey, "Ctrl+Space");
        let backup = dir.join("flux.config.json.bak");
        assert!(backup.exists(), "corrupt file should be renamed to .bak");
        assert_eq!(std::fs::read(&backup).unwrap(), corrupt);
        assert!(!path.exists(), "corrupt file should have been moved, not copied");

        std::fs::remove_dir_all(&dir).unwrap();
    }
}
