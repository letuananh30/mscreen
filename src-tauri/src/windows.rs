use std::path::Path;
use std::thread;
use std::time::Duration;

use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use tauri::window::Color;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Theme, WebviewUrl, WebviewWindowBuilder, Window,
};

use crate::capture::Session;
use crate::record::Region;
use crate::state::{lock, AppState};
use crate::window_state;
use crate::settings::ThemePref;

pub const LIBRARY: &str = "library";
pub const EDITOR: &str = "editor";
pub const PLAYER: &str = "player";
pub const BOARD: &str = "board";
pub const RECORDER: &str = "recorder";
pub const REC_FRAME: &str = "rec-frame";
pub const COUNTDOWN: &str = "countdown";
const OVERLAY_PREFIX: &str = "overlay-";
/// Longest the editor, player or board stays hidden waiting for its page to draw.
const REVEAL_TIMEOUT: Duration = Duration::from_millis(1500);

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
        .background_color(page_background(app))
        .maximized(lock(&app.state::<AppState>().window_state).editor_maximized)
        .center()
        .focused(true)
        .visible(false)
        .build()?;
    reveal_later(app, EDITOR);
    Ok(())
}

/// Opens the single video window (play and trim), or switches the open one to another recording.
pub fn open_video(app: &AppHandle, video: &Path) -> tauri::Result<()> {
    let path = video.to_string_lossy().to_string();
    if let Some(w) = app.get_webview_window(PLAYER) {
        app.emit_to(PLAYER, "video-open", &path)?;
        w.unminimize()?;
        w.show()?;
        w.set_focus()?;
        return Ok(());
    }
    let url = format!("index.html#/video?path={}", utf8_percent_encode(&path, NON_ALPHANUMERIC));
    WebviewWindowBuilder::new(app, PLAYER, WebviewUrl::App(url.into()))
        .title("mscreen")
        .inner_size(1100.0, 760.0)
        .min_inner_size(640.0, 420.0)
        .theme(native_theme(app.state::<AppState>().settings().theme))
        .background_color(page_background(app))
        .center()
        .focused(true)
        .visible(false)
        .build()?;
    reveal_later(app, PLAYER);
    Ok(())
}

/// Opens the single board window, or asks the open one to switch boards (it saves first).
pub fn open_board(app: &AppHandle, board: &Path) -> tauri::Result<()> {
    let path = board.to_string_lossy().to_string();
    if let Some(w) = app.get_webview_window(BOARD) {
        app.emit_to(BOARD, "board-open", &path)?;
        w.unminimize()?;
        w.show()?;
        w.set_focus()?;
        return Ok(());
    }
    let url = format!("index.html#/board?path={}", utf8_percent_encode(&path, NON_ALPHANUMERIC));
    WebviewWindowBuilder::new(app, BOARD, WebviewUrl::App(url.into()))
        .title("mscreen")
        .inner_size(1280.0, 840.0)
        .min_inner_size(720.0, 480.0)
        .theme(native_theme(app.state::<AppState>().settings().theme))
        .background_color(page_background(app))
        .center()
        .focused(true)
        .visible(false)
        .build()?;
    reveal_later(app, BOARD);
    Ok(())
}

/// The pages' `--bg` (src/styles.css), so a window never shows a black or white frame before its page draws.
fn page_background(app: &AppHandle) -> Color {
    let light = match app.state::<AppState>().settings().theme {
        ThemePref::Light => true,
        ThemePref::Dark => false,
        ThemePref::System => app.get_webview_window(LIBRARY).and_then(|w| w.theme().ok()) == Some(Theme::Light),
    };
    if light {
        Color(0xf3, 0xf4, 0xf6, 0xff)
    } else {
        Color(0x15, 0x17, 0x1c, 0xff)
    }
}

/// Shows the editor, player or board, which open hidden: called by the page once it has drawn the image or the
/// first video frame, or by `reveal_later` if the page never says so. Does nothing once it is shown.
pub fn reveal(app: &AppHandle, label: &str) {
    if label != EDITOR && label != PLAYER && label != BOARD {
        return;
    }
    let Some(w) = app.get_webview_window(label) else { return };
    if w.is_visible().unwrap_or(true) {
        return;
    }
    let _ = w.show();
    if label == EDITOR && lock(&app.state::<AppState>().window_state).editor_maximized && !w.is_maximized().unwrap_or(true) {
        let _ = w.maximize();
    }
    let _ = w.set_focus();
}

fn reveal_later(app: &AppHandle, label: &'static str) {
    let app = app.clone();
    thread::spawn(move || {
        thread::sleep(REVEAL_TIMEOUT);
        let main = app.clone();
        let _ = app.run_on_main_thread(move || reveal(&main, label));
    });
}

/// Keeps a window out of screenshots and screen recordings (Windows 10 2004 and later).
fn exclude_from_capture(w: &tauri::WebviewWindow) {
    #[cfg(windows)]
    if let Ok(hwnd) = w.hwnd() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE};
        // SAFETY: the handle belongs to a live window of this process.
        unsafe {
            SetWindowDisplayAffinity(hwnd.0 as _, WDA_EXCLUDEFROMCAPTURE);
        }
    }
}

/// The stop/timer bar, placed above or below the recorded area when there is room, and a thin frame
/// around the area. Both are left out of the recording itself.
pub fn open_recorder(app: &AppHandle, region: Region, screen: Region, scale: f32) -> tauri::Result<()> {
    close_recorder(app);
    let px = |v: f64| (v * scale as f64).round() as i32;
    let (bar_w, bar_h, gap) = (px(400.0), px(44.0), px(8.0));
    let screen_right = screen.x + screen.width as i32;
    let screen_bottom = screen.y + screen.height as i32;
    let region_bottom = region.y + region.height as i32;
    let x = (region.x + region.width as i32 / 2 - bar_w / 2).clamp(screen.x, (screen_right - bar_w).max(screen.x));
    let y = if region.y - screen.y >= bar_h + 2 * gap {
        region.y - bar_h - gap
    } else if screen_bottom - region_bottom >= bar_h + 2 * gap {
        region_bottom + gap
    } else {
        region.y + gap
    };
    let bar = WebviewWindowBuilder::new(app, RECORDER, WebviewUrl::App("index.html#/recorder".into()))
        .title("mscreen recording")
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(true)
        .focused(false)
        .visible(false)
        .theme(native_theme(app.state::<AppState>().settings().theme))
        .build()?;
    bar.set_size(PhysicalSize::new(bar_w as u32, bar_h as u32))?;
    bar.set_position(PhysicalPosition::new(x, y))?;
    exclude_from_capture(&bar);
    bar.show()?;

    let pad = px(3.0).max(2);
    let frame = WebviewWindowBuilder::new(app, REC_FRAME, WebviewUrl::App("index.html#/rec-frame".into()))
        .title("mscreen recording area")
        .decorations(false)
        .transparent(true)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .focused(false)
        .visible(false)
        .build()?;
    frame.set_ignore_cursor_events(true)?;
    frame.set_size(PhysicalSize::new(region.width + 2 * pad as u32, region.height + 2 * pad as u32))?;
    frame.set_position(PhysicalPosition::new(region.x - pad, region.y - pad))?;
    exclude_from_capture(&frame);
    frame.show()?;
    Ok(())
}

/// A round "3, 2, 1" in the middle of the area about to be recorded. It takes the focus so Esc cancels,
/// and is kept out of captures like the recording bar.
/// It also says, before anything is recorded, whether the microphone and the computer sound will be,
/// and which ticket the recording goes to.
pub fn open_countdown(app: &AppHandle, region: Region, scale: f32, seconds: u32, what: &CountdownInfo) -> tauri::Result<()> {
    close_countdown(app);
    let size = (200.0 * scale as f64).round() as i32;
    let x = region.x + region.width as i32 / 2 - size / 2;
    let y = region.y + region.height as i32 / 2 - size / 2;
    let ticket = utf8_percent_encode(what.ticket.as_deref().unwrap_or_default(), NON_ALPHANUMERIC).to_string();
    let url = format!(
        "index.html#/countdown?s={seconds}&mic={}&sys={}&t={ticket}",
        u8::from(what.microphone),
        u8::from(what.system_audio)
    );
    let w = WebviewWindowBuilder::new(app, COUNTDOWN, WebviewUrl::App(url.into()))
        .title("mscreen countdown")
        .decorations(false)
        .transparent(true)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .visible(false)
        .build()?;
    w.set_size(PhysicalSize::new(size as u32, size as u32))?;
    w.set_position(PhysicalPosition::new(x, y))?;
    exclude_from_capture(&w);
    w.show()?;
    w.set_focus()?;
    Ok(())
}

/// What the countdown shows besides the seconds.
pub struct CountdownInfo {
    pub microphone: bool,
    pub system_audio: bool,
    pub ticket: Option<String>,
}

pub fn close_countdown(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(COUNTDOWN) {
        let _ = w.destroy();
    }
}

/// Hides the bar and frame at once; `close_recorder` destroys them once any call from the bar has returned.
pub fn hide_recorder(app: &AppHandle) {
    for label in [RECORDER, REC_FRAME] {
        if let Some(w) = app.get_webview_window(label) {
            let _ = w.hide();
        }
    }
}

pub fn close_recorder(app: &AppHandle) {
    for label in [RECORDER, REC_FRAME] {
        if let Some(w) = app.get_webview_window(label) {
            let _ = w.destroy();
        }
    }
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
