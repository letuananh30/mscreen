//! The capture flow: grab the screen, let the user pick a region, save it, then open or copy it.

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use chrono::Local;
use image::RgbaImage;
use serde::Deserialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

use crate::capture::{self, RectF, Session};
use crate::library::{self, CaptureSource};
use crate::state::{lock, AppState};
use crate::windows;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Region,
    Fullscreen,
}

/// Where a capture was started from; menus and our own window need a moment to disappear.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Origin {
    Hotkey,
    Tray,
    Library,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayResult {
    pub monitor: usize,
    pub rect: RectF,
    pub kind: String,
    pub window_title: Option<String>,
}

pub fn begin_capture(app: &AppHandle, mode: Mode, origin: Origin) {
    let state = app.state::<AppState>();
    if windows::overlays_open(app) || state.capturing.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    thread::spawn(move || {
        let mut restore_library = false;
        let result = run_capture(&app, mode, origin, &mut restore_library);
        app.state::<AppState>().capturing.store(false, Ordering::SeqCst);
        if let Err(e) = result {
            if restore_library {
                windows::show_library(&app);
            }
            report_error(&app, &e);
        }
    });
}

fn run_capture(app: &AppHandle, mode: Mode, origin: Origin, restore_library: &mut bool) -> Result<(), String> {
    match origin {
        Origin::Library => {
            *restore_library = windows::hide_library(app);
            thread::sleep(Duration::from_millis(250));
        }
        Origin::Tray => thread::sleep(Duration::from_millis(200)),
        Origin::Hotkey => {}
    }
    let cursor = app.cursor_position().ok().map(|p| (p.x.round() as i32, p.y.round() as i32));
    match mode {
        Mode::Fullscreen => {
            let img = capture::grab_monitor_at(cursor)?;
            let source = CaptureSource { kind: "fullscreen".into(), window_title: None };
            save_capture(app, &img, source, *restore_library)
        }
        Mode::Region => {
            let (frames, focus) = capture::grab_all(cursor)?;
            let windows = capture::list_windows(std::process::id());
            let state = app.state::<AppState>();
            let id = state.next_session.fetch_add(1, Ordering::SeqCst);
            let session = Arc::new(Session::new(id, frames, windows, focus, *restore_library));
            *lock(&state.session) = Some(session.clone());
            windows::open_overlays(app, &session).map_err(|e| {
                windows::close_overlays(app);
                lock(&state.session).take();
                format!("Could not open the capture overlay: {e}")
            })
        }
    }
}

/// Called by the overlay with the chosen rectangle, or with None when the user pressed Esc.
/// Returns at once: the overlay page is waiting for this command's reply, so its window may only be
/// destroyed after that reply is delivered. Saving and opening the editor happen on another thread.
pub fn finish_overlay(app: &AppHandle, result: Option<OverlayResult>) {
    windows::hide_overlays(app);
    let app = app.clone();
    thread::spawn(move || {
        if let Err(e) = complete_overlay(&app, result) {
            report_error(&app, &e);
        }
        thread::sleep(Duration::from_millis(300));
        windows::close_overlays(&app);
    });
}

fn complete_overlay(app: &AppHandle, result: Option<OverlayResult>) -> Result<(), String> {
    let Some(session) = lock(&app.state::<AppState>().session).take() else {
        return Ok(());
    };
    let Some(r) = result else {
        if session.restore_library {
            windows::show_library(app);
        }
        return Ok(());
    };
    let frame = session.frames.get(r.monitor).ok_or("The selected monitor is no longer available")?;
    let rect = capture::clamp_rect(r.rect, frame.image.width(), frame.image.height()).ok_or("The selection is empty")?;
    let img = capture::crop(&frame.image, rect);
    let source = CaptureSource { kind: r.kind, window_title: r.window_title };
    save_capture(app, &img, source, session.restore_library)
}

fn save_capture(app: &AppHandle, img: &RgbaImage, source: CaptureSource, restore_library: bool) -> Result<(), String> {
    let s = app.state::<AppState>().settings();
    let path = library::create_capture(&s.root(), s.active_ticket.as_deref(), img, source, Local::now())?;
    let _ = app.emit("library-changed", ());
    if s.copy_after_capture {
        copy_rgba(app, img)?;
    }
    if s.open_editor_after_capture {
        windows::open_editor(app, &path).map_err(|e| format!("Could not open the editor: {e}"))?;
    } else if restore_library {
        windows::show_library(app);
    }
    Ok(())
}

pub fn copy_rgba(app: &AppHandle, img: &RgbaImage) -> Result<(), String> {
    let image = tauri::image::Image::new(img.as_raw(), img.width(), img.height());
    app.clipboard()
        .write_image(&image)
        .map_err(|e| format!("Could not copy to the clipboard: {e}"))
}

pub fn report_error(app: &AppHandle, message: &str) {
    eprintln!("mscreen: {message}");
    app.dialog()
        .message(message)
        .title("mscreen")
        .kind(MessageDialogKind::Error)
        .show(|_| {});
}
