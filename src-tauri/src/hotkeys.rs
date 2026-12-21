use serde::Serialize;
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutEvent, ShortcutState};

use crate::flow::{self, Mode, Origin};
use crate::snip_key;
use crate::state::{lock, AppState};

#[derive(Debug, Default)]
pub struct Registered {
    pub region: Option<Shortcut>,
    pub region_copy: Option<Shortcut>,
    pub fullscreen: Option<Shortcut>,
    pub record: Option<Shortcut>,
    pub record_fullscreen: Option<Shortcut>,
    pub pause: Option<Shortcut>,
}

/// Why a hotkey is not active, per action; shown in the library and in Settings.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyStatus {
    pub region: Option<String>,
    pub region_copy: Option<String>,
    pub fullscreen: Option<String>,
    pub record: Option<String>,
    pub record_fullscreen: Option<String>,
    pub pause: Option<String>,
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
    // PrtScn hotkeys go to the keyboard hook, which sees the key before Snipping Tool does.
    let mut print: Vec<(Shortcut, Mode, String, String)> = Vec::new();
    let failed = |text: &str, what: &str, e| format!("{what} hotkey “{text}” could not be registered; another app may be using it ({e})");
    let mut register = |text: &str, what: &str, mode: Mode| -> Result<Shortcut, String> {
        let shortcut = parse(text)?;
        if snip_key::is_print_screen(&shortcut) {
            print.push((shortcut, mode, what.to_string(), text.to_string()));
            return Ok(shortcut);
        }
        gs.register(shortcut).map_err(|e| failed(text, what, e))?;
        Ok(shortcut)
    };

    match register(&settings.hotkey_region, "The Capture area", Mode::Region) {
        Ok(s) => registered.region = Some(s),
        Err(e) => status.region = Some(e),
    }
    if settings.hotkey_fullscreen.eq_ignore_ascii_case(&settings.hotkey_region) {
        status.fullscreen = Some("The Capture screen hotkey is the same as the Capture area hotkey".into());
    } else {
        match register(&settings.hotkey_fullscreen, "The Capture screen", Mode::Fullscreen) {
            Ok(s) => registered.fullscreen = Some(s),
            Err(e) => status.fullscreen = Some(e),
        }
    }
    let record = &settings.hotkey_record;
    if record.eq_ignore_ascii_case(&settings.hotkey_region) || record.eq_ignore_ascii_case(&settings.hotkey_fullscreen) {
        status.record = Some("The Record area hotkey is the same as the Capture area or Capture screen hotkey".into());
    } else {
        match register(record, "The Record area", Mode::RecordRegion) {
            Ok(s) => registered.record = Some(s),
            Err(e) => status.record = Some(e),
        }
    }
    let copy = &settings.hotkey_region_copy;
    if [&settings.hotkey_region, &settings.hotkey_fullscreen, record].iter().any(|h| copy.eq_ignore_ascii_case(h)) {
        status.region_copy = Some("The Capture area to clipboard hotkey is the same as another hotkey".into());
    } else {
        match register(copy, "The Capture area to clipboard", Mode::RegionCopy) {
            Ok(s) => registered.region_copy = Some(s),
            Err(e) => status.region_copy = Some(e),
        }
    }
    let record_screen = &settings.hotkey_record_fullscreen;
    if [&settings.hotkey_region, &settings.hotkey_fullscreen, record, copy].iter().any(|h| record_screen.eq_ignore_ascii_case(h)) {
        status.record_fullscreen = Some("The Record screen hotkey is the same as another hotkey".into());
    } else {
        match register(record_screen, "The Record screen", Mode::RecordFullscreen) {
            Ok(s) => registered.record_fullscreen = Some(s),
            Err(e) => status.record_fullscreen = Some(e),
        }
    }
    // Pause is held only while recording: the rest of the time the key is left to other apps.
    let pause = &settings.hotkey_pause;
    let others = [&settings.hotkey_region, &settings.hotkey_fullscreen, record, copy, record_screen];
    if others.iter().any(|h| pause.eq_ignore_ascii_case(h)) {
        status.pause = Some("The Pause recording hotkey is the same as another hotkey".into());
    } else if lock(&state.recording).is_some() {
        match parse(pause).and_then(|s| gs.register(s).map(|()| s).map_err(|e| failed(pause, "The Pause recording", e))) {
            Ok(s) => registered.pause = Some(s),
            Err(e) => status.pause = Some(e),
        }
    }
    let keys: Vec<(Shortcut, Mode)> = print.iter().map(|(s, mode, ..)| (*s, *mode)).collect();
    if !snip_key::take_print_screen(app, &keys) {
        // No hook: register them as hotkeys, which work while Windows leaves PrtScn alone.
        for (shortcut, mode, what, text) in print {
            if let Err(e) = gs.register(shortcut) {
                let message = failed(&text, &what, e);
                let slot = match mode {
                    Mode::Region => &mut status.region,
                    Mode::Fullscreen => &mut status.fullscreen,
                    Mode::RecordRegion => &mut status.record,
                    Mode::RecordFullscreen => &mut status.record_fullscreen,
                    _ => &mut status.region_copy,
                };
                *slot = Some(message);
            }
        }
    }
    *lock(&state.hotkeys) = registered;
    *lock(&state.hotkey_status) = status;
}

/// Releases the hotkeys so the Settings recorder can capture keys such as PrtScn. `apply` restores them.
pub fn pause(app: &AppHandle) {
    let _ = app.global_shortcut().unregister_all();
    snip_key::take_print_screen(app, &[]);
    *lock(&app.state::<AppState>().hotkeys) = Registered::default();
}

pub fn on_shortcut(app: &AppHandle, shortcut: &Shortcut, event: ShortcutEvent) {
    if event.state() != ShortcutState::Pressed {
        return;
    }
    let state = app.state::<AppState>();
    if lock(&state.hotkeys).pause.as_ref() == Some(shortcut) {
        let paused = lock(&state.recording).as_ref().is_some_and(|a| a.paused());
        if paused {
            flow::resume_recording(app);
        } else {
            flow::pause_recording(app);
        }
        return;
    }
    let mode = {
        let reg = lock(&state.hotkeys);
        if reg.region.as_ref() == Some(shortcut) {
            Mode::Region
        } else if reg.fullscreen.as_ref() == Some(shortcut) {
            Mode::Fullscreen
        } else if reg.region_copy.as_ref() == Some(shortcut) {
            Mode::RegionCopy
        } else if reg.record.as_ref() == Some(shortcut) {
            Mode::RecordRegion
        } else if reg.record_fullscreen.as_ref() == Some(shortcut) {
            Mode::RecordFullscreen
        } else {
            return;
        }
    };
    flow::begin_capture(app, mode, Origin::Hotkey);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::snip_key::is_print_screen;

    #[test]
    fn hk_1_every_default_hotkey_is_accepted() {
        for text in ["PrintScreen", "Ctrl+PrintScreen", "Shift+PrintScreen", "Ctrl+Shift+PrintScreen"] {
            assert!(parse(text).is_ok(), "{text} should parse: {:?}", parse(text));
        }
    }

    #[test]
    fn hk_2_every_combination_the_settings_ui_can_produce_is_accepted() {
        for text in [
            "Ctrl+Alt+KeyA",
            "Ctrl+Shift+F9",
            "F12",
            "F1",
            "F24",
            "Alt+Digit1",
            "Ctrl+Space",
            "Ctrl+Alt+Shift+Super+KeyZ",
        ] {
            assert!(parse(text).is_ok(), "{text} should parse: {:?}", parse(text));
        }
    }

    #[test]
    fn hk_3_text_that_is_not_a_key_combination_is_rejected() {
        for text in ["", "garbage", "nonsense words", "Ctrl", "Ctrl+Shift", "A+B"] {
            assert!(parse(text).is_err(), "{text:?} should be rejected");
        }
    }

    #[test]
    fn hk_4_the_error_quotes_the_text_and_says_it_is_not_a_valid_key_combination() {
        let err = parse("nonsense").unwrap_err();
        assert!(err.contains("“nonsense” is not a valid key combination"), "{err}");
        let err = parse("A+B").unwrap_err();
        assert!(err.contains("“A+B” is not a valid key combination"), "{err}");
    }

    #[test]
    fn hk_5_modifier_order_does_not_matter_and_parsing_is_repeatable() {
        assert_eq!(parse("Ctrl+Shift+PrintScreen").unwrap(), parse("Shift+Ctrl+PrintScreen").unwrap());
        assert_eq!(parse("Ctrl+Alt+Shift+KeyA").unwrap(), parse("Shift+Alt+Ctrl+KeyA").unwrap());
        assert_eq!(parse("Ctrl+Shift+PrintScreen").unwrap(), parse("Ctrl+Shift+PrintScreen").unwrap());
        // A chord is its set of modifiers plus one key: changing either makes another shortcut.
        assert_ne!(parse("Ctrl+KeyA").unwrap(), parse("Ctrl+KeyB").unwrap());
        assert_ne!(parse("Ctrl+KeyA").unwrap(), parse("Alt+KeyA").unwrap());
    }

    #[test]
    fn hk_6_letter_case_does_not_change_the_meaning() {
        assert_eq!(parse("ctrl+printscreen").unwrap(), parse("Ctrl+PrintScreen").unwrap());
        assert_eq!(parse("CTRL+SHIFT+F9").unwrap(), parse("Ctrl+Shift+F9").unwrap());
        assert_eq!(parse("ctrl+shift+printscreen").unwrap(), parse("Ctrl+Shift+PrintScreen").unwrap());
    }

    #[test]
    fn hk_7_print_screen_is_recognised_with_any_modifiers_and_other_keys_are_not() {
        for text in ["PrintScreen", "Ctrl+PrintScreen", "Shift+PrintScreen", "Ctrl+Shift+PrintScreen", "Ctrl+Alt+Shift+PrintScreen"] {
            assert!(is_print_screen(&parse(text).unwrap()), "{text} is PrintScreen");
        }
        for text in ["F9", "Ctrl+F9", "Ctrl+KeyA", "Ctrl+Shift+Space"] {
            assert!(!is_print_screen(&parse(text).unwrap()), "{text} is not PrintScreen");
        }
    }
}
