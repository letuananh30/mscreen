//! The quick panel: a window in the corner of the screen with the latest captures in a grid, the newest
//! appended last, ready to be dragged into a chat or a ticket. With the setting on, every capture lands in it instead of the editor
//! (its Edit button opens one), and a left click on the tray icon opens it instead of the library.
//!
//! It is shown and hidden through Win32 directly: Tauri's `show()` activates the window, which would take
//! the keyboard away from the chat the user is typing in.

use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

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
/// Logical size of the panel while the Combine dialog is open in it, at most this share of the screen:
/// room for a preview that shows what the combined picture will look like.
const WIDE_WIDTH: f64 = 960.0;
const WIDE_HEIGHT: f64 = 720.0;
const WIDE_SHARE: f64 = 0.9;

/// The last showing (`QuickState::seq`) the page has drawn, ready to be seen: `quick_ready`.
static READY: AtomicU64 = AtomicU64::new(0);
/// How long a hidden panel waits for its page before it shows anyway: a page still loading, or one that
/// cannot answer, must not keep the panel away.
const READY_WAIT: Duration = Duration::from_millis(700);

/// The panel is wide: its page has the Combine dialog open.
static WIDE: AtomicBool = AtomicBool::new(false);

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
    /// The panel was already on screen: the page shows the change as it happens. Otherwise it gets the new
    /// state drawn out of sight and says so (`ready`) before the panel shows, so it never redraws in view.
    pub shown: bool,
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
    let shown = visible(app);
    let pinned = shown && !state(app).auto_hide;
    update(app, |q| {
        *q = QuickState {
            seq: q.seq + 1,
            path: Some(path.to_string_lossy().to_string()),
            saving: false,
            copied,
            waiting: false,
            auto_hide: !pinned,
            shown,
        }
    });
    show(app, false);
}

/// A recording was stopped: the panel says so at once, since putting it together takes a few seconds.
pub fn saving(app: &AppHandle) {
    if !enabled(app) {
        return;
    }
    let shown = visible(app);
    update(app, |q| *q = QuickState { seq: q.seq + 1, saving: true, auto_hide: true, shown, ..QuickState::default() });
    show(app, false);
}

/// The recording announced by `saving` is in the library.
pub fn saved(app: &AppHandle, path: &Path, copied: bool) {
    if state(app).saving {
        after_capture(app, path, copied);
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
        // Out of sight, the page changes without showing it (no glide, no fade) until it is shown again.
        let _ = app.emit_to(QUICK, "quick-hidden", ());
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
    let (screen_w, screen_h) = (area.size.width as f64 / scale, area.size.height as f64 / scale);
    let (width, height) = size(WIDE.load(Ordering::SeqCst), screen_w, screen_h);
    let (w, h, gap) = (px(width), px(height), px(MARGIN));
    let x = area.position.x + area.size.width as i32 - w - gap;
    let y = area.position.y + area.size.height as i32 - h - gap;
    Some((PhysicalPosition::new(x, y), (w, h)))
}

/// Logical size of the panel on a work area of `screen_w` by `screen_h`: wide never makes it smaller.
fn size(wide: bool, screen_w: f64, screen_h: f64) -> (f64, f64) {
    let narrow = (WIDTH, MAX_HEIGHT.min(screen_h * SCREEN_SHARE));
    if !wide {
        return narrow;
    }
    (WIDE_WIDTH.min(screen_w * WIDE_SHARE).max(narrow.0), WIDE_HEIGHT.min(screen_h * WIDE_SHARE).max(narrow.1))
}

/// Widens the panel for the Combine dialog, or brings it back, keeping its bottom-right corner in place.
/// The size holds until changed back, so a capture that shows the panel meanwhile keeps it.
pub fn set_wide(app: &AppHandle, wide: bool) {
    if WIDE.swap(wide, Ordering::SeqCst) == wide || !visible(app) {
        return;
    }
    let (Some(w), Some((pos, (width, height)))) = (app.get_webview_window(QUICK), placement(app)) else { return };
    windows::show_no_activate(&w, pos.x, pos.y, width as u32, height as u32);
}

/// The page has drawn showing `seq`: the panel may show now.
pub fn ready(seq: u64) {
    READY.fetch_max(seq, Ordering::SeqCst);
}

/// Builds the window on another thread: creating one on the main thread while it waits can deadlock. A
/// hidden panel shows once its page has drawn the current state (`ready`), not before, so it never appears
/// with the last captures and then redraws.
fn show(app: &AppHandle, activate: bool) {
    let app = app.clone();
    std::thread::spawn(move || {
        let w = match window(&app) {
            Ok(w) => w,
            Err(e) => return eprintln!("mscreen: could not open the quick panel: {e}"),
        };
        if !visible(&app) {
            let seq = state(&app).seq;
            let asked = Instant::now();
            while READY.load(Ordering::SeqCst) < seq && asked.elapsed() < READY_WAIT {
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        let Some((pos, (width, height))) = placement(&app) else { return };
        windows::show_no_activate(&w, pos.x, pos.y, width as u32, height as u32);
        if activate {
            let _ = w.set_focus();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wide_panel_fits_the_screen_and_never_shrinks() {
        assert_eq!(size(false, 1920.0, 1040.0), (WIDTH, MAX_HEIGHT));
        assert_eq!(size(true, 1920.0, 1040.0), (WIDE_WIDTH, WIDE_HEIGHT));
        // A 1366×728 work area: 90% of it.
        let (w, h) = size(true, 1366.0, 728.0);
        assert!((w - WIDE_WIDTH).abs() < 1e-9 && (h - 655.2).abs() < 1e-9);
        // So narrow that 90% is less than the narrow panel: it keeps the narrow width, and still grows taller.
        assert_eq!(size(true, 500.0, 400.0), (WIDTH, 360.0));
    }
}
