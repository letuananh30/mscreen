use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

use crate::flow::{self, Mode, Origin};
use crate::quick;
use crate::state::{lock, AppState};
use crate::windows;

pub fn ticket_label(ticket: Option<&str>) -> String {
    format!("Ticket: {}", ticket.unwrap_or("Inbox"))
}

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let state = app.state::<AppState>();
    let active = state.settings().active_ticket;

    let region = MenuItem::with_id(app, "capture-region", "Capture area", true, None::<&str>)?;
    let full = MenuItem::with_id(app, "capture-full", "Capture full screen", true, None::<&str>)?;
    let record = MenuItem::with_id(app, "record-area", "Record area", true, None::<&str>)?;
    let record_full = MenuItem::with_id(app, "record-full", "Record full screen", true, None::<&str>)?;
    let stop = MenuItem::with_id(app, "record-stop", "Stop recording", false, None::<&str>)?;
    let ticket = MenuItem::with_id(app, "ticket", ticket_label(active.as_deref()), true, None::<&str>)?;
    let library = MenuItem::with_id(app, "library", "Open library", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "Settings", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit mscreen", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &region,
            &full,
            &PredefinedMenuItem::separator(app)?,
            &record,
            &record_full,
            &stop,
            &PredefinedMenuItem::separator(app)?,
            &ticket,
            &library,
            &settings,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;

    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("mscreen")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "capture-region" => flow::begin_capture(app, Mode::Region, Origin::Tray),
            "capture-full" => flow::begin_capture(app, Mode::Fullscreen, Origin::Tray),
            "record-area" => flow::begin_capture(app, Mode::RecordRegion, Origin::Tray),
            "record-full" => flow::begin_capture(app, Mode::RecordFullscreen, Origin::Tray),
            "record-stop" => flow::stop_recording(app),
            "library" | "ticket" => windows::show_library(app),
            "settings" => {
                windows::show_library(app);
                let _ = app.emit_to(windows::LIBRARY, "open-settings", ());
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                let app = tray.app_handle();
                if app.state::<AppState>().settings().quick_panel {
                    quick::toggle(app);
                } else {
                    windows::show_library(app);
                }
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    *lock(&state.tray_ticket) = Some(ticket);
    *lock(&state.tray_stop) = Some(stop);
    Ok(())
}

/// Enables "Stop recording" and says so in the tooltip while a recording runs.
pub fn set_recording(app: &AppHandle, on: bool) {
    let state = app.state::<AppState>();
    if let Some(item) = lock(&state.tray_stop).as_ref() {
        let _ = item.set_enabled(on);
    }
    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_tooltip(Some(if on { "mscreen: recording" } else { "mscreen" }));
    }
}

pub fn update_ticket(app: &AppHandle, ticket: Option<&str>) {
    let state = app.state::<AppState>();
    if let Some(item) = lock(&state.tray_ticket).as_ref() {
        let _ = item.set_text(ticket_label(ticket));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tr_1_the_label_names_the_ticket_exactly_as_given() {
        assert_eq!(ticket_label(Some("AX-1234")), "Ticket: AX-1234");
        assert_eq!(ticket_label(Some("ax-Mixed_Case")), "Ticket: ax-Mixed_Case", "case is kept");
        let padded = ticket_label(Some(" AX-1 "));
        assert!(padded.starts_with("Ticket: ") && padded.ends_with(" AX-1 "), "{padded:?}: no trimming");
    }

    #[test]
    fn tr_2_with_no_active_ticket_the_label_says_inbox() {
        assert_eq!(ticket_label(None), "Ticket: Inbox");
    }

    #[test]
    fn tr_3_spaces_non_ascii_letters_and_long_names_are_shown_whole() {
        assert_eq!(ticket_label(Some("Lỗi đăng nhập")), "Ticket: Lỗi đăng nhập");
        assert_eq!(ticket_label(Some("two  words")), "Ticket: two  words");
        let long = "x".repeat(80);
        assert_eq!(ticket_label(Some(&long)), format!("Ticket: {long}"));
        assert_eq!(ticket_label(Some("100% & <b>")), "Ticket: 100% & <b>", "plain text, not escaped or formatted");
    }

    #[test]
    fn tr_4_every_label_is_one_line_starting_with_the_ticket_prefix() {
        let long = "x".repeat(80);
        for ticket in [None, Some("AX-1"), Some("Lỗi đăng nhập"), Some(long.as_str()), Some("a b")] {
            let label = ticket_label(ticket);
            assert!(label.starts_with("Ticket: "), "{label:?}");
            assert!(!label.contains('\n') && !label.contains('\r'), "{label:?}");
        }
    }
}
