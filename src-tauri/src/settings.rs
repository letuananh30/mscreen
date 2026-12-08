use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::library::sanitize_ticket;

/// Colour theme of the app's windows; System follows the Windows light/dark setting.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ThemePref {
    System,
    Light,
    #[default]
    Dark,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub library_root: String,
    pub active_ticket: Option<String>,
    pub hotkey_region: String,
    pub hotkey_fullscreen: String,
    pub open_editor_after_capture: bool,
    pub copy_after_capture: bool,
    pub launch_at_startup: bool,
    #[serde(deserialize_with = "lenient_theme")]
    pub theme: ThemePref,
}

/// An unknown theme in a hand-edited file resets only the theme, not every other setting.
fn lenient_theme<'de, D: serde::Deserializer<'de>>(d: D) -> Result<ThemePref, D::Error> {
    let value = serde_json::Value::deserialize(d)?;
    Ok(serde_json::from_value(value).unwrap_or_default())
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            library_root: String::new(),
            active_ticket: None,
            hotkey_region: "PrintScreen".into(),
            hotkey_fullscreen: "Ctrl+PrintScreen".into(),
            open_editor_after_capture: true,
            copy_after_capture: false,
            launch_at_startup: false,
            theme: ThemePref::Dark,
        }
    }
}

impl Settings {
    /// Fills blanks with defaults and cleans values coming from the UI or a hand-edited file.
    pub fn normalized(mut self, default_root: &Path) -> Self {
        let defaults = Settings::default();
        self.library_root = self.library_root.trim().to_string();
        if self.library_root.is_empty() {
            self.library_root = default_root.to_string_lossy().to_string();
        }
        self.active_ticket = self.active_ticket.map(|t| sanitize_ticket(&t)).filter(|t| !t.is_empty());
        self.hotkey_region = self.hotkey_region.trim().to_string();
        if self.hotkey_region.is_empty() {
            self.hotkey_region = defaults.hotkey_region;
        }
        self.hotkey_fullscreen = self.hotkey_fullscreen.trim().to_string();
        if self.hotkey_fullscreen.is_empty() {
            self.hotkey_fullscreen = defaults.hotkey_fullscreen;
        }
        self
    }

    pub fn root(&self) -> PathBuf {
        PathBuf::from(&self.library_root)
    }
}

/// A missing or corrupt file falls back to defaults instead of stopping the app.
pub fn load(path: &Path, default_root: &Path) -> Settings {
    fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Settings>(&bytes).ok())
        .unwrap_or_default()
        .normalized(default_root)
}

pub fn save(path: &Path, settings: &Settings) -> Result<(), String> {
    write_json(path, settings)
}

/// Writes through a temporary file so a crash mid-write never leaves a half-written file.
pub fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    }
    let json = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json).map_err(|e| format!("Could not write {}: {e}", path.display()))?;
    fs::rename(&tmp, path).map_err(|e| format!("Could not save {}: {e}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_or_corrupt_file_gives_defaults_with_root() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("lib");
        let s = load(&tmp.path().join("none.json"), &root);
        assert_eq!(s.library_root, root.to_string_lossy());
        assert_eq!(s.hotkey_region, "PrintScreen");
        let bad = tmp.path().join("bad.json");
        fs::write(&bad, b"{not json").unwrap();
        assert_eq!(load(&bad, &root), s);
    }

    #[test]
    fn partial_file_keeps_its_values_and_fills_the_rest() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("s.json");
        fs::write(&p, br#"{"activeTicket":" AX/12 ","hotkeyRegion":"F9","copyAfterCapture":true}"#).unwrap();
        let s = load(&p, Path::new("D:/lib"));
        assert_eq!(s.active_ticket.as_deref(), Some("AX-12"));
        assert_eq!(s.hotkey_region, "F9");
        assert_eq!(s.hotkey_fullscreen, "Ctrl+PrintScreen");
        assert!(s.copy_after_capture && s.open_editor_after_capture);
        assert_eq!(s.theme, ThemePref::Dark);
    }

    #[test]
    fn theme_is_read_and_an_unknown_value_resets_only_the_theme() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("s.json");
        fs::write(&p, br#"{"theme":"light"}"#).unwrap();
        assert_eq!(load(&p, Path::new("D:/lib")).theme, ThemePref::Light);
        fs::write(&p, br#"{"theme":"purple","hotkeyRegion":"F9"}"#).unwrap();
        let s = load(&p, Path::new("D:/lib"));
        assert_eq!(s.theme, ThemePref::Dark);
        assert_eq!(s.hotkey_region, "F9");
    }

    #[test]
    fn save_then_load_round_trips() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("cfg").join("settings.json");
        let s = Settings { library_root: "D:/shots".into(), active_ticket: Some("AX-1".into()), ..Settings::default() };
        save(&p, &s).unwrap();
        assert_eq!(load(&p, Path::new("C:/other")), s);
    }
}
