use std::path::Path;
use std::thread;
use std::time::Duration;

use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use tauri::window::Color;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Theme, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, Window,
};

use crate::record::Region;
use crate::state::{lock, AppState};
use crate::window_state;
use crate::settings::ThemePref;

pub const LIBRARY: &str = "library";
pub const EDITOR: &str = "editor";
pub const PLAYER: &str = "player";
pub const RECORDER: &str = "recorder";
pub const REC_FRAME: &str = "rec-frame";
/// Rings where the mouse is pressed, over the recorded area; recorded with it (crate::clicks).
pub const REC_CLICKS: &str = "rec-clicks";
pub const COUNTDOWN: &str = "countdown";
pub const OVERLAY: &str = "overlay";
/// Every window the app opens, for the test that checks the capability covers them all.
#[cfg(test)]
const ALL_LABELS: &[&str] = &[LIBRARY, EDITOR, PLAYER, RECORDER, REC_FRAME, REC_CLICKS, COUNTDOWN, OVERLAY, crate::quick::QUICK];
/// Longest the editor or player stays hidden waiting for its page to draw.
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

pub(crate) fn native_theme(pref: ThemePref) -> Option<Theme> {
    match pref {
        ThemePref::System => None,
        ThemePref::Light | ThemePref::Twice => Some(Theme::Light),
        ThemePref::Dark | ThemePref::PinkDark => Some(Theme::Dark),
    }
}

/// Sets the title bar and the pages' prefers-color-scheme of the library and editor; the overlay has no chrome.
pub fn apply_theme(app: &AppHandle, pref: ThemePref) {
    for (label, w) in app.webview_windows() {
        if label != OVERLAY {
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

/// The pages' `--bg` (src/styles.css), so a window never shows a black or white frame before its page draws.
pub(crate) fn page_background(app: &AppHandle) -> Color {
    let light = match app.state::<AppState>().settings().theme {
        ThemePref::Twice => return Color(0xff, 0xf0, 0xf6, 0xff),
        ThemePref::PinkDark => return Color(0x12, 0x10, 0x14, 0xff),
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

/// Shows the editor or player, which open hidden: called by the page once it has drawn the image or the
/// first video frame, or by `reveal_later` if the page never says so. Does nothing once it is shown.
pub fn reveal(app: &AppHandle, label: &str) {
    if label != EDITOR && label != PLAYER && label != RECORDER {
        return;
    }
    let Some(w) = app.get_webview_window(label) else { return };
    if w.is_visible().unwrap_or(true) {
        return;
    }
    // The recording bar must not take the keyboard from the app being recorded.
    if label == RECORDER {
        return show_in_place(&w);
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
pub(crate) fn exclude_from_capture(w: &tauri::WebviewWindow) {
    #[cfg(windows)]
    if let Ok(hwnd) = w.hwnd() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE};
        // SAFETY: the handle belongs to a live window of this process.
        unsafe {
            SetWindowDisplayAffinity(hwnd.0 as _, WDA_EXCLUDEFROMCAPTURE);
        }
    }
}

/// Turns off the fade Windows plays when a window appears or disappears: the overlay and the quick panel
/// have to be there the moment they are shown.
pub(crate) fn disable_transitions(w: &WebviewWindow) {
    #[cfg(windows)]
    if let Ok(hwnd) = w.hwnd() {
        use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_TRANSITIONS_FORCEDISABLED};
        let on: i32 = 1;
        // SAFETY: the handle belongs to a live window of this process; the value is a BOOL, as documented.
        unsafe {
            DwmSetWindowAttribute(
                hwnd.0 as _,
                DWMWA_TRANSITIONS_FORCEDISABLED as u32,
                &on as *const i32 as *const _,
                std::mem::size_of::<i32>() as u32,
            );
        }
    }
}

/// Shows a window at a physical rectangle, on top, without taking the keyboard from the app in front:
/// Tauri's `show()` activates the window. Twice, because moving onto a monitor with another scale makes
/// Windows resize the window after the first move.
pub(crate) fn show_no_activate(w: &WebviewWindow, x: i32, y: i32, width: u32, height: u32) {
    #[cfg(windows)]
    if let Ok(hwnd) = w.hwnd() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_SHOWWINDOW};
        for _ in 0..2 {
            // SAFETY: the handle belongs to a live window of this process.
            unsafe {
                SetWindowPos(hwnd.0 as _, HWND_TOPMOST, x, y, width as i32, height as i32, SWP_NOACTIVATE | SWP_SHOWWINDOW);
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = w.set_position(PhysicalPosition::new(x, y));
        let _ = w.set_size(PhysicalSize::new(width, height));
        let _ = w.show();
    }
}

/// Shows a window where it already is, without taking the keyboard from the app in front.
pub(crate) fn show_in_place(w: &WebviewWindow) {
    #[cfg(windows)]
    if let Ok(hwnd) = w.hwnd() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_SHOWNOACTIVATE};
        // SAFETY: the handle belongs to a live window of this process.
        unsafe {
            ShowWindow(hwnd.0 as _, SW_SHOWNOACTIVATE);
        }
    }
    #[cfg(not(windows))]
    let _ = w.show();
}

/// Hides a window shown with `show_no_activate`; Tauri's `hide()` would not, since it never saw it shown.
pub(crate) fn hide_shown(w: &WebviewWindow) {
    #[cfg(windows)]
    if let Ok(hwnd) = w.hwnd() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_HIDE};
        // SAFETY: the handle belongs to a live window of this process.
        unsafe {
            ShowWindow(hwnd.0 as _, SW_HIDE);
        }
    }
    #[cfg(not(windows))]
    let _ = w.hide();
}

/// The stop/timer bar, placed above or below the recorded area when there is room, and a thin frame
/// around the area. Both are left out of the recording itself.
pub fn open_recorder(app: &AppHandle, region: Region, screen: Region, scale: f32, show_clicks: bool) -> tauri::Result<()> {
    close_recorder(app);
    let px = |v: f64| (v * scale as f64).round() as i32;
    // Wide enough for Pause beside Stop.
    let (bar_w, bar_h, gap) = (px(550.0), px(44.0), px(8.0));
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
        // The bar shows before its page has drawn: the page's colour, not a white flash, until it has.
        .background_color(page_background(app))
        .build()?;
    bar.set_size(PhysicalSize::new(bar_w as u32, bar_h as u32))?;
    bar.set_position(PhysicalPosition::new(x, y))?;
    exclude_from_capture(&bar);
    disable_transitions(&bar);
    // Shown once its page has drawn (`reveal`), so it never appears as an empty box.
    reveal_later(app, RECORDER);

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
    disable_transitions(&frame);
    // See-through from its first paint (index.html), so it can show at once.
    show_in_place(&frame);

    if show_clicks {
        // Exactly over the area and left in the capture: the rings it draws are part of the video.
        let clicks = WebviewWindowBuilder::new(app, REC_CLICKS, WebviewUrl::App("index.html#/rec-clicks".into()))
            .title("mscreen clicks")
            .decorations(false)
            .transparent(true)
            .resizable(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .shadow(false)
            .focused(false)
            .visible(false)
            .build()?;
        clicks.set_ignore_cursor_events(true)?;
        clicks.set_size(PhysicalSize::new(region.width, region.height))?;
        clicks.set_position(PhysicalPosition::new(region.x, region.y))?;
        disable_transitions(&clicks);
        show_in_place(&clicks);
    }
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
    disable_transitions(&w);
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
    for label in [RECORDER, REC_FRAME, REC_CLICKS] {
        if let Some(w) = app.get_webview_window(label) {
            // Shown through Win32 (`show_in_place`), which Tauri's `hide()` does not know about.
            hide_shown(&w);
        }
    }
}

pub fn close_recorder(app: &AppHandle) {
    for label in [RECORDER, REC_FRAME, REC_CLICKS] {
        if let Some(w) = app.get_webview_window(label) {
            let _ = w.destroy();
        }
    }
}

/// The capture overlay: one borderless, transparent, topmost window over every monitor. It is built once,
/// at startup, and reused, so a capture shows at once instead of waiting for a new WebView2 to start. It
/// is left out of captures, so it can be shown before the screens are grabbed.
pub fn prepare_overlay(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    if let Some(w) = app.get_webview_window(OVERLAY) {
        return Ok(w);
    }
    app.state::<AppState>().overlay_page_ready.store(false, std::sync::atomic::Ordering::SeqCst);
    let w = WebviewWindowBuilder::new(app, OVERLAY, WebviewUrl::App("index.html#/overlay".into()))
        .title("mscreen capture")
        .decorations(false)
        .transparent(true)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .focused(false)
        // Never takes the keyboard, not even on a click: the app the user captures keeps it, so a menu open
        // there stays open and typing goes on there afterwards. Esc reaches the overlay as a held hotkey.
        .focusable(false)
        .visible(false)
        .build()?;
    exclude_from_capture(&w);
    disable_transitions(&w);
    Ok(w)
}

/// Shows the overlay over the given part of the virtual desktop (physical pixels) without taking focus.
pub fn show_overlay(app: &AppHandle, x: i32, y: i32, width: u32, height: u32) -> tauri::Result<()> {
    let w = ensure_overlay(app)?;
    show_no_activate(&w, x, y, width, height);
    Ok(())
}

/// Off every screen: where the overlay waits for its page to load.
const PARKED: (i32, i32) = (-32000, -32000);

/// The overlay with its page loaded. WebView2 often leaves the page of this window blank while the window
/// is hidden, so it is shown off every screen until the page has loaded (`overlay_page_loaded` hides it).
/// A page that still does not load is given a new window.
pub fn ensure_overlay(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let ready = || app.state::<AppState>().overlay_page_ready.load(std::sync::atomic::Ordering::SeqCst);
    if let Some(w) = app.get_webview_window(OVERLAY) {
        if ready() {
            return Ok(w);
        }
        show_no_activate(&w, PARKED.0, PARKED.1, 64, 64);
        for _ in 0..150 {
            if ready() {
                return Ok(w);
            }
            thread::sleep(Duration::from_millis(10));
        }
        eprintln!("mscreen: the capture overlay's page did not load; building it again");
        let _ = w.destroy();
        for _ in 0..50 {
            if app.get_webview_window(OVERLAY).is_none() {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
    }
    let w = prepare_overlay(app)?;
    show_no_activate(&w, PARKED.0, PARKED.1, 64, 64);
    Ok(w)
}

/// The overlay's page has loaded: hidden again, unless a capture is already waiting for it.
pub fn overlay_page_loaded(app: &AppHandle) {
    app.state::<AppState>().overlay_page_ready.store(true, std::sync::atomic::Ordering::SeqCst);
    if lock(&app.state::<AppState>().overlay).is_none() {
        hide_overlay(app);
    }
}

/// Lets the mouse through the overlay to the window under it, for a page scrolled with the wheel.
pub fn overlay_click_through(app: &AppHandle, on: bool) {
    if let Some(w) = app.get_webview_window(OVERLAY) {
        let _ = w.set_ignore_cursor_events(on);
    }
}

pub fn hide_overlay(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(OVERLAY) {
        hide_shown(&w);
    }
}

/// A capture is on screen. (While its page loads the overlay is shown too, but off every screen.)
pub fn overlay_shown(app: &AppHandle) -> bool {
    lock(&app.state::<AppState>().overlay).is_some()
        && app.get_webview_window(OVERLAY).is_some_and(|w| w.is_visible().unwrap_or(false))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A window missing from the capability gets no events and no commands: its page stays blank, and an
    /// overlay left on screen that way cannot even be closed with Esc.
    #[test]
    fn every_window_label_is_in_the_capability() {
        let capability: serde_json::Value = serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        let listed: Vec<&str> = capability["windows"].as_array().unwrap().iter().filter_map(|v| v.as_str()).collect();
        for &label in ALL_LABELS {
            let covered = listed.iter().any(|p| match p.strip_suffix('*') {
                Some(prefix) => label.starts_with(prefix),
                None => *p == label,
            });
            assert!(covered, "window \"{label}\" is missing from capabilities/default.json");
        }
    }
}
