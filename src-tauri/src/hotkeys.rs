use serde::Serialize;
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutEvent, ShortcutState};

use crate::flow::{self, Mode, Origin};
use crate::state::{lock, AppState};

#[derive(Debug, Default)]
pub struct Registered {
    pub region: Option<Shortcut>,
    pub region_copy: Option<Shortcut>,
    pub fullscreen: Option<Shortcut>,
    pub record: Option<Shortcut>,
}

/// Why a hotkey is not active, per action; shown in the library and in Settings.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyStatus {
    pub region: Option<String>,
    pub region_copy: Option<String>,
    pub fullscreen: Option<String>,
    pub record: Option<String>,
}

fn parse(text: &str) -> Result<Shortcut, String> {
    text.parse::<Shortcut>().map_err(|e| format!("“{text}” is not a valid key combination ({e})"))
}

/// Re-registers every hotkey from the current settings. Must run on the main thread.
pub fn apply(app: &AppHandle) {
    let state = app.state::<AppState>();
    let settings = state.settings();
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();

    let mut registered = Registered::default();
    let mut status = HotkeyStatus::default();
    let register = |text: &str, what: &str| -> Result<Shortcut, String> {
        let shortcut = parse(text)?;
        gs.register(shortcut)
            .map_err(|e| format!("{what} hotkey “{text}” could not be registered; another app may be using it ({e})"))?;
        Ok(shortcut)
    };

    match register(&settings.hotkey_region, "The Capture area") {
        Ok(s) => registered.region = Some(s),
        Err(e) => status.region = Some(e),
    }
    if settings.hotkey_fullscreen.eq_ignore_ascii_case(&settings.hotkey_region) {
        status.fullscreen = Some("The Capture screen hotkey is the same as the Capture area hotkey".into());
    } else {
        match register(&settings.hotkey_fullscreen, "The Capture screen") {
            Ok(s) => registered.fullscreen = Some(s),
            Err(e) => status.fullscreen = Some(e),
        }
    }
    let record = &settings.hotkey_record;
    if record.eq_ignore_ascii_case(&settings.hotkey_region) || record.eq_ignore_ascii_case(&settings.hotkey_fullscreen) {
        status.record = Some("The Record area hotkey is the same as the Capture area or Capture screen hotkey".into());
    } else {
        match register(record, "The Record area") {
            Ok(s) => registered.record = Some(s),
            Err(e) => status.record = Some(e),
        }
    }
    let copy = &settings.hotkey_region_copy;
    if [&settings.hotkey_region, &settings.hotkey_fullscreen, record].iter().any(|h| copy.eq_ignore_ascii_case(h)) {
        status.region_copy = Some("The Capture area to clipboard hotkey is the same as another hotkey".into());
    } else {
        match register(copy, "The Capture area to clipboard") {
            Ok(s) => registered.region_copy = Some(s),
            Err(e) => status.region_copy = Some(e),
        }
    }
    *lock(&state.hotkeys) = registered;
    *lock(&state.hotkey_status) = status;
}

/// Releases the hotkeys so the Settings recorder can capture keys such as PrtScn. `apply` restores them.
pub fn pause(app: &AppHandle) {
    let _ = app.global_shortcut().unregister_all();
    *lock(&app.state::<AppState>().hotkeys) = Registered::default();
}

pub fn on_shortcut(app: &AppHandle, shortcut: &Shortcut, event: ShortcutEvent) {
    if event.state() != ShortcutState::Pressed {
        return;
    }
    let mode = {
        let state = app.state::<AppState>();
        let reg = lock(&state.hotkeys);
        if reg.region.as_ref() == Some(shortcut) {
            Mode::Region
        } else if reg.fullscreen.as_ref() == Some(shortcut) {
            Mode::Fullscreen
        } else if reg.region_copy.as_ref() == Some(shortcut) {
            Mode::RegionCopy
        } else if reg.record.as_ref() == Some(shortcut) {
            Mode::RecordRegion
        } else {
            return;
        }
    };
    flow::begin_capture(app, mode, Origin::Hotkey);
}
