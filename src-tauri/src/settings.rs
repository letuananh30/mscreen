use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::library::sanitize_ticket;

/// Colour theme of the app's windows; System follows the Windows light/dark setting. Twice is pink on light
/// (shown as "Pink, light"; the stored name stays for old settings), PinkDark pink on near-black.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ThemePref {
    System,
    #[default]
    Light,
    Dark,
    Twice,
    PinkDark,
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
    /// A recording, once saved, goes on the clipboard as the file. Off: a video replacing what was copied surprises.
    pub copy_recording_after_save: bool,
    pub launch_at_startup: bool,
    #[serde(deserialize_with = "lenient_theme")]
    pub theme: ThemePref,
    pub hotkey_record: String,
    pub record_microphone: bool,
    /// None: the Windows default microphone.
    pub microphone_name: Option<String>,
    pub record_system_audio: bool,
    pub record_fps: u32,
    /// Seconds counted down on screen before a recording starts; 0 starts at once.
    pub record_countdown: u32,
    /// Rings where the mouse is pressed, recorded with the video.
    pub record_show_clicks: bool,
    /// Percent kept by lossy exports (JPEG, WebP, AVIF, WebM; MP4, MKV and MOV below 100).
    pub export_quality: u8,
    /// Ask before sending captures or exported files to the Recycle Bin.
    pub confirm_delete: bool,
    /// Captures an area and puts it on the clipboard, without opening the editor.
    pub hotkey_region_copy: String,
    /// Records the whole screen the mouse is on, with the countdown; pressed again, it stops.
    pub hotkey_record_fullscreen: String,
    /// Pauses or resumes the recording; held only while one is running, so other apps keep it otherwise.
    pub hotkey_pause: String,
    /// The largest attachment the ticket tracker takes, in MB; larger files are flagged. 0 turns it off.
    pub attachment_limit_mb: u32,
    /// Win+Shift+S opens mscreen's area capture instead of Snipping Tool.
    pub take_over_win_shift_s: bool,
    /// After a capture, a small panel in the corner of the screen holds it, ready to drag into a chat or
    /// a ticket; a left click on the tray icon opens that panel instead of the library.
    pub quick_panel: bool,
    /// Seconds the quick panel stays after a capture (counted once the editor closes); 0 keeps it open.
    pub quick_panel_seconds: u32,
    /// The first-run hint ("press X to capture") was shown; it never comes back.
    pub seen_capture_hint: bool,
    /// Older versions wrote the source window into every PNG; the one-time cleanup ran.
    pub window_tags_stripped: bool,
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
            copy_recording_after_save: false,
            launch_at_startup: false,
            theme: ThemePref::Light,
            hotkey_record: "Shift+PrintScreen".into(),
            record_microphone: false,
            microphone_name: None,
            record_system_audio: true,
            record_fps: 30,
            record_countdown: 3,
            record_show_clicks: true,
            export_quality: 80,
            confirm_delete: true,
            hotkey_region_copy: "Ctrl+Shift+PrintScreen".into(),
            hotkey_record_fullscreen: "Ctrl+Alt+PrintScreen".into(),
            hotkey_pause: "Ctrl+Alt+KeyP".into(),
            attachment_limit_mb: 10,
            take_over_win_shift_s: false,
            quick_panel: false,
            quick_panel_seconds: 5,
            seen_capture_hint: false,
            window_tags_stripped: false,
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
        self.hotkey_record = self.hotkey_record.trim().to_string();
        if self.hotkey_record.is_empty() {
            self.hotkey_record = defaults.hotkey_record;
        }
        self.hotkey_region_copy = self.hotkey_region_copy.trim().to_string();
        if self.hotkey_region_copy.is_empty() {
            self.hotkey_region_copy = defaults.hotkey_region_copy;
        }
        self.attachment_limit_mb = self.attachment_limit_mb.min(4096);
        self.microphone_name = self.microphone_name.map(|n| n.trim().to_string()).filter(|n| !n.is_empty());
        self.record_fps = self.record_fps.clamp(5, 60);
        self.export_quality = self.export_quality.clamp(10, 100);
        self.record_countdown = self.record_countdown.min(10);
        self.quick_panel_seconds = self.quick_panel_seconds.min(60);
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
        assert!(!s.copy_recording_after_save, "copying screenshots does not copy recordings too");
        assert_eq!(s.theme, ThemePref::Light);
        assert_eq!((s.hotkey_record.as_str(), s.record_system_audio, s.record_microphone), ("Shift+PrintScreen", true, false));
        assert_eq!((s.record_fps, s.export_quality, s.record_countdown), (30, 80, 3));
        assert!(s.confirm_delete, "files from before the setting existed keep asking");
        assert!(!s.quick_panel, "the quick panel is off until the user turns it on");
        assert_eq!(s.quick_panel_seconds, 5);
    }

    #[test]
    fn theme_is_read_and_an_unknown_value_resets_only_the_theme() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("s.json");
        fs::write(&p, br#"{"theme":"dark"}"#).unwrap();
        assert_eq!(load(&p, Path::new("D:/lib")).theme, ThemePref::Dark);
        fs::write(&p, br#"{"theme":"twice"}"#).unwrap();
        assert_eq!(load(&p, Path::new("D:/lib")).theme, ThemePref::Twice);
        fs::write(&p, br#"{"theme":"pinkdark"}"#).unwrap();
        assert_eq!(load(&p, Path::new("D:/lib")).theme, ThemePref::PinkDark);
        fs::write(&p, br#"{"theme":"purple","hotkeyRegion":"F9"}"#).unwrap();
        let s = load(&p, Path::new("D:/lib"));
        assert_eq!(s.theme, ThemePref::Light);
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
