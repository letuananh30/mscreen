//! The quick panel: a window in the corner of the screen with the latest captures in a 4×4 grid, newest
//! first, ready to be dragged into a chat or a ticket. With the setting on, every capture lands in it instead of the editor
//! (its Edit button opens one), and a left click on the tray icon opens it instead of the library.
//!
//! It is shown and hidden through Win32 directly: Tauri's `show()` activates the window, which would take
//! the keyboard away from the chat the user is typing in.

use std::path::Path;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::state::{lock, AppState};
use crate::windows;

pub const QUICK: &str = "quick";
/// Logical width of the panel, its tallest height and share of the screen, and its gap to the screen edge.
/// The page fills whatever height it gets; on a short screen its grid scrolls.
const WIDTH: f64 = 540.0;
const MAX_HEIGHT: f64 = 530.0;
const SCREEN_SHARE: f64 = 0.75;
const MARGIN: f64 = 12.0;

/// What the panel shows; the page reads it on load and on every `quick-changed`.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickState {
    /// Bumped on every show, so the page starts over: the new capture first, the timer from the start.
    pub seq: u64,
    /// The capture just saved, marked at the top of the list; None when opened from the tray.
    pub path: Option<String>,
    /// A recording is being put together; its file is not there yet.
    pub saving: bool,
    /// The capture was put on the clipboard too.
    pub copied: bool,
    /// The panel's Edit button opened the editor or player: the timer waits until it closes.
    pub waiting: bool,
    /// Hides itself after the seconds in settings; false when the user opened it from the tray.
    pub auto_hide: bool,
}

fn enabled(app: &AppHandle) -> bool {
    app.state::<AppState>().settings().quick_panel
}

pub fn state(app: &AppHandle) -> QuickState {
    lock(&app.state::<AppState>().quick).clone()
}

fn visible(app: &AppHandle) -> bool {
    app.get_webview_window(QUICK).is_some_and(|w| w.is_visible().unwrap_or(false))
}

/// Changes what the panel shows and tells the page.
fn update(app: &AppHandle, change: impl FnOnce(&mut QuickState)) {
    let next = {
        let state = app.state::<AppState>();
        let mut quick = lock(&state.quick);
        change(&mut quick);
        quick.clone()
    };
    let _ = app.emit_to(QUICK, "quick-changed", &next);
}

/// Shows a capture just saved, on top of the list. A panel the user opened from the tray stays until they
/// close it.
pub fn after_capture(app: &AppHandle, path: &Path, copied: bool) {
    if !enabled(app) {
        return;
    }
    let pinned = visible(app) && !state(app).auto_hide;
    update(app, |q| {
        *q = QuickState {
            seq: q.seq + 1,
            path: Some(path.to_string_lossy().to_string()),
            saving: false,
            copied,
            waiting: false,
            auto_hide: !pinned,
        }
    });
    show(app, false);
}

/// A recording was stopped: the panel says so at once, since putting it together takes a few seconds.
pub fn saving(app: &AppHandle) {
    if !enabled(app) {
        return;
    }
    update(app, |q| *q = QuickState { seq: q.seq + 1, saving: true, auto_hide: true, ..QuickState::default() });
    show(app, false);
}

/// The recording announced by `saving` is in the library.
pub fn saved(app: &AppHandle, path: &Path) {
    if state(app).saving {
        after_capture(app, path, false);
    }
}

/// The recording could not be saved; the error dialog says why.
pub fn save_failed(app: &AppHandle) {
    if state(app).saving {
        update(app, |q| q.saving = false);
        hide(app);
    }
}

/// The tray icon: opens the panel, or closes it when it is open. Opened this way it stays until closed.
pub fn toggle(app: &AppHandle) {
    if visible(app) {
        hide(app);
        return;
    }
    update(app, |q| *q = QuickState { seq: q.seq + 1, ..QuickState::default() });
    show(app, true);
}

/// The panel's Edit button opened the editor or player: the timer waits for it.
pub fn viewer_opened(app: &AppHandle) {
    if visible(app) {
        update(app, |q| q.waiting = true);
    }
}

/// The last editor or player window closed: the timer may start.
pub fn viewer_closed(app: &AppHandle) {
    if state(app).waiting {
        update(app, |q| q.waiting = false);
    }
}

pub fn hide(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(QUICK) {
        windows::hide_shown(&w);
    }
}

fn window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    if let Some(w) = app.get_webview_window(QUICK) {
        return Ok(w);
    }
    let w = WebviewWindowBuilder::new(app, QUICK, WebviewUrl::App("index.html#/quick".into()))
        .title("mscreen quick panel")
        .inner_size(WIDTH, MAX_HEIGHT)
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(true)
        .focused(false)
        .visible(false)
        .theme(windows::native_theme(app.state::<AppState>().settings().theme))
        .background_color(windows::page_background(app))
        .build()?;
    // Pressing the capture hotkey with the panel open must not put the panel in the picture.
    windows::exclude_from_capture(&w);
    windows::disable_transitions(&w);
    Ok(w)
}

/// Bottom-right corner of the main screen's work area (without the taskbar), in physical pixels. Always
/// the main screen, wherever the capture was: the panel stays where the user expects it.
fn placement(app: &AppHandle) -> Option<(PhysicalPosition<i32>, (i32, i32))> {
    let monitor = app.primary_monitor().ok().flatten()?;
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let px = |v: f64| (v * scale).round() as i32;
    let height = MAX_HEIGHT.min(area.size.height as f64 / scale * SCREEN_SHARE);
    let (w, h, gap) = (px(WIDTH), px(height), px(MARGIN));
    let x = area.position.x + area.size.width as i32 - w - gap;
    let y = area.position.y + area.size.height as i32 - h - gap;
    Some((PhysicalPosition::new(x, y), (w, h)))
}

/// Builds the window on another thread: creating one on the main thread while it waits can deadlock.
fn show(app: &AppHandle, activate: bool) {
    let app = app.clone();
    std::thread::spawn(move || {
        let w = match window(&app) {
            Ok(w) => w,
            Err(e) => return eprintln!("mscreen: could not open the quick panel: {e}"),
        };
        let Some((pos, (width, height))) = placement(&app) else { return };
        windows::show_no_activate(&w, pos.x, pos.y, width as u32, height as u32);
        if activate {
            let _ = w.set_focus();
        }
    });
}
