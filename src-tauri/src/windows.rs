use std::path::Path;

use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Theme, WebviewUrl, WebviewWindowBuilder, Window,
};

use crate::capture::Session;
use crate::state::{lock, AppState};
use crate::window_state;
use crate::settings::ThemePref;

pub const LIBRARY: &str = "library";
pub const EDITOR: &str = "editor";
const OVERLAY_PREFIX: &str = "overlay-";

pub fn show_library(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(LIBRARY) {
        let _ = w.unminimize();
        let _ = w.show();
        // Only true on the first show after a restart: afterwards the window keeps its own maximized state.
        let remembered = lock(&app.state::<AppState>().window_state).library_maximized;
        if remembered && !w.is_maximized().unwrap_or(false) {
            let _ = w.maximize();
        }
        let _ = w.set_focus();
    }
}

/// Called on every resize of the library or editor; saves only when the maximized state actually changed.
pub fn remember_maximized(window: &Window) {
    let label = window.label();
    if label != LIBRARY && label != EDITOR {
        return;
    }
    // A minimized or hidden window reports "not maximized" although it will come back maximized.
    if window.is_minimized().unwrap_or(true) || !window.is_visible().unwrap_or(false) {
        return;
    }
    let Ok(maximized) = window.is_maximized() else { return };
    let state = window.state::<AppState>();
    let mut remembered = lock(&state.window_state);
    if remembered.set_maximized(label, maximized) {
        if let Err(e) = window_state::save(&state.window_state_path, &remembered) {
            eprintln!("mscreen: {e}");
        }
    }
}

fn native_theme(pref: ThemePref) -> Option<Theme> {
    match pref {
        ThemePref::System => None,
        ThemePref::Light => Some(Theme::Light),
        ThemePref::Dark => Some(Theme::Dark),
    }
}

/// Sets the title bar and the pages' prefers-color-scheme of the library and editor; overlays have no chrome.
pub fn apply_theme(app: &AppHandle, pref: ThemePref) {
    for (label, w) in app.webview_windows() {
        if !label.starts_with(OVERLAY_PREFIX) {
            let _ = w.set_theme(native_theme(pref));
        }
    }
}

/// Hides the library so a capture started from its button does not include it. Returns whether it was shown.
pub fn hide_library(app: &AppHandle) -> bool {
    match app.get_webview_window(LIBRARY) {
        Some(w) if w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false) => w.hide().is_ok(),
        _ => false,
    }
}

/// Opens the single editor window, or asks the open one to switch images (it saves first).
pub fn open_editor(app: &AppHandle, image: &Path) -> tauri::Result<()> {
    let path = image.to_string_lossy().to_string();
    if let Some(w) = app.get_webview_window(EDITOR) {
        app.emit_to(EDITOR, "editor-open", &path)?;
        w.unminimize()?;
        w.show()?;
        w.set_focus()?;
        return Ok(());
    }
    let url = format!("index.html#/editor?path={}", utf8_percent_encode(&path, NON_ALPHANUMERIC));
    WebviewWindowBuilder::new(app, EDITOR, WebviewUrl::App(url.into()))
        .title("mscreen")
        .inner_size(1280.0, 840.0)
        .min_inner_size(720.0, 480.0)
        .theme(native_theme(app.state::<AppState>().settings().theme))
        .maximized(lock(&app.state::<AppState>().window_state).editor_maximized)
        .center()
        .focused(true)
        .build()?;
    Ok(())
}

pub fn overlays_open(app: &AppHandle) -> bool {
    app.webview_windows().keys().any(|label| label.starts_with(OVERLAY_PREFIX))
}

/// One borderless, topmost window per monitor. They stay hidden until the page has drawn the frozen frame.
pub fn open_overlays(app: &AppHandle, session: &Session) -> tauri::Result<()> {
    close_overlays(app);
    for (i, frame) in session.frames.iter().enumerate() {
        let url = format!("index.html#/overlay?m={i}");
        let w = WebviewWindowBuilder::new(app, format!("{OVERLAY_PREFIX}{i}"), WebviewUrl::App(url.into()))
            .title("mscreen capture")
            .decorations(false)
            .resizable(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .shadow(false)
            .focused(false)
            .visible(false)
            .build()?;
        // Physical units: logical ones would be scaled by whichever monitor the window starts on.
        w.set_position(PhysicalPosition::new(frame.x, frame.y))?;
        w.set_size(PhysicalSize::new(frame.width, frame.height))?;
    }
    Ok(())
}

pub fn hide_overlays(app: &AppHandle) {
    for (label, w) in app.webview_windows() {
        if label.starts_with(OVERLAY_PREFIX) {
            let _ = w.hide();
        }
    }
}

pub fn close_overlays(app: &AppHandle) {
    for (label, w) in app.webview_windows() {
        if label.starts_with(OVERLAY_PREFIX) {
            let _ = w.destroy();
        }
    }
}
