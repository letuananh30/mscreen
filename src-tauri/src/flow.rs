//! The capture flow: grab the screen, let the user pick a region, save it, then open or copy it.
//! Screen recordings start the same way (the area is picked on the frozen frame), then run until stopped.

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use image::RgbaImage;
use serde::Deserialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::clock::{self, Moment};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

use crate::capture::{self, RectF, Session};
use crate::convert;
use crate::snip_key;
use crate::{scroll, stitch};
use crate::library::{self, CaptureSource};
use crate::quick;
use crate::record::{self, Recording, Region};
use crate::tray;
use crate::state::{lock, AppState};
use crate::windows;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Region,
    /// An area straight to the clipboard: saved in the library too, but no editor.
    RegionCopy,
    Fullscreen,
    RecordRegion,
    RecordFullscreen,
}

impl Mode {
    fn records(self) -> bool {
        matches!(self, Self::RecordRegion | Self::RecordFullscreen)
    }
}

/// A screen recording in progress.
pub struct ActiveRecording {
    recording: Recording,
    ticket: Option<String>,
    title: Option<String>,
    app_name: Option<String>,
    started_at: Moment,
    started_ms: u64,
    microphone: bool,
    system_audio: bool,
    restore_library: bool,
    /// Rewritten into the work folder at each resume, so a recovery knows the pauses too.
    note: RecordingNote,
    /// Rings where the mouse is pressed; stops when dropped.
    clicks: Option<crate::clicks::ClickWatch>,
}

impl ActiveRecording {
    pub fn paused(&self) -> bool {
        self.recording.paused()
    }
}

/// Written next to a recording in progress, so a recording cut short by a crash can be saved later.
#[derive(Debug, Clone, serde::Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecordingNote {
    ticket: Option<String>,
    title: Option<String>,
    app_name: Option<String>,
    started_at: String,
    /// How long each pause between the segments lasted, in ms; rewritten at every resume.
    #[serde(default)]
    pauses_ms: Vec<u64>,
}

const RECORDING_NOTE: &str = "recording.json";

#[derive(Debug, Clone, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingStatus {
    pub active: bool,
    /// When the recording started, in milliseconds since 1970, for the timer.
    pub started_ms: u64,
    pub microphone: bool,
    pub system_audio: bool,
    pub warnings: Vec<String>,
    /// Where the recording will be saved; None is the Inbox.
    pub ticket: Option<String>,
    /// Video written so far, in bytes; the bar turns it into the number the user acts on.
    pub bytes: u64,
    /// The tracker's attachment limit from settings, so the bar can warn; 0 is off.
    pub limit_mb: u32,
    /// Paused: nothing is being grabbed until it resumes.
    pub paused: bool,
    /// When the current pause began, in ms since 1970; the bar's timer stands still from there.
    pub paused_since_ms: Option<u64>,
    /// The pauses that have ended, together, in ms: left out of the timer.
    pub paused_total_ms: u64,
    /// A pause or resume is under way: the button waits for it.
    pub busy: bool,
}

/// Where a capture was started from; menus and our own window need a moment to disappear.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Origin {
    Hotkey,
    Tray,
    Library,
    /// A button on the quick panel, which is left out of captures and needs no time to disappear.
    Quick,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayResult {
    pub monitor: usize,
    /// On the virtual desktop, in physical pixels, inside `monitor`.
    pub rect: RectF,
    pub kind: String,
    pub window_title: Option<String>,
    #[serde(default)]
    pub app_name: Option<String>,
}

pub fn begin_capture(app: &AppHandle, mode: Mode, origin: Origin) {
    let state = app.state::<AppState>();
    // The record hotkey toggles: pressed again while recording, it stops.
    if mode.records() && lock(&state.recording).is_some() {
        stop_recording(app);
        return;
    }
    // Pressed again during the countdown, it starts the recording now rather than waiting.
    if mode.records() && state.countdown_active.load(Ordering::SeqCst) {
        state.countdown_skipped.store(true, Ordering::SeqCst);
        return;
    }
    // The hotkey pressed again with the overlay up cancels it: a way out when another app holds Esc.
    if windows::overlay_shown(app) {
        cancel_overlay(app);
        return;
    }
    if state.capturing.swap(true, Ordering::SeqCst) {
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
        Origin::Hotkey | Origin::Quick => {}
    }
    let cursor = app.cursor_position().ok().map(|p| (p.x.round() as i32, p.y.round() as i32));
    match mode {
        Mode::Fullscreen => {
            let img = capture::grab_monitor_at(cursor)?;
            let source = CaptureSource { kind: "fullscreen".into(), window_title: None, app_name: None };
            save_capture(app, &img, source, *restore_library, false)
        }
        Mode::RecordFullscreen => {
            let (x, y, width, height, scale) = capture::monitor_at(cursor)?;
            let screen = Region { x, y, width, height };
            start_recording(app, screen, screen, scale, None, None, *restore_library)
        }
        Mode::Region | Mode::RegionCopy | Mode::RecordRegion => {
            let state = app.state::<AppState>();
            let screens = capture::screens()?;
            let focus = capture::focus_screen(&screens, cursor);
            let monitors: Vec<_> =
                screens.iter().map(|s| OverlayRect { x: s.x, y: s.y, width: s.width, height: s.height }).collect();
            let record = mode == Mode::RecordRegion;
            let mut overlay = OverlaySession {
                id: state.next_session.fetch_add(1, Ordering::SeqCst),
                bounds: OverlayRect::around(&monitors),
                monitors,
                focus_monitor: focus,
                windows: Vec::new(),
                ready: false,
                frozen: !record,
                scrolling: None,
                record,
                copy_only: mode == Mode::RegionCopy,
                ticket: state.settings().active_ticket,
            };
            state.overlay_cancelled.store(false, Ordering::SeqCst);
            publish_overlay(app, Some(&overlay));
            // Shown before the screens are grabbed: the overlay is left out of captures, so the screen dims
            // and the crosshair is there at once. The frozen screens fill in once grabbed. A recording's
            // area is picked on the live screen: nothing to freeze, and nothing jumps when the overlay goes.
            let b = overlay.bounds;
            if let Err(e) = windows::show_overlay(app, b.x, b.y, b.width, b.height) {
                publish_overlay(app, None);
                return Err(format!("Could not open the capture overlay: {e}"));
            }
            snip_key::hold_escape(app, true);
            let grabbed = if record { Ok(capture::outline(screens)) } else { capture::grab(screens) };
            let frames = grabbed.inspect_err(|_| {
                windows::hide_overlay(app);
                snip_key::hold_escape(app, false);
                publish_overlay(app, None);
            })?;
            overlay.windows = capture::list_windows(std::process::id());
            let session = Session::new(frames, *restore_library, overlay.record, overlay.copy_only);
            *lock(&state.session) = Some(Arc::new(session));
            // Esc pressed before the screens were grabbed: nothing to pick from, so drop them.
            if state.overlay_cancelled.swap(false, Ordering::SeqCst) {
                lock(&state.session).take();
                if *restore_library {
                    windows::show_library(app);
                }
                return Ok(());
            }
            overlay.ready = true;
            publish_overlay(app, Some(&overlay));
            Ok(())
        }
    }
}

/// A rectangle on the virtual desktop, in physical pixels.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
pub struct OverlayRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl OverlayRect {
    /// The smallest rectangle holding every monitor: where the single overlay window goes.
    pub fn around(rects: &[OverlayRect]) -> OverlayRect {
        let left = rects.iter().map(|r| r.x).min().unwrap_or(0);
        let top = rects.iter().map(|r| r.y).min().unwrap_or(0);
        let right = rects.iter().map(|r| r.x + r.width as i32).max().unwrap_or(0);
        let bottom = rects.iter().map(|r| r.y + r.height as i32).max().unwrap_or(0);
        OverlayRect { x: left, y: top, width: (right - left).max(0) as u32, height: (bottom - top).max(0) as u32 }
    }
}

/// What the overlay page draws: the monitors, then, once `ready`, their frozen screens and the windows
/// that can be picked with a click. All in physical pixels on the virtual desktop.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlaySession {
    pub id: u64,
    pub bounds: OverlayRect,
    pub monitors: Vec<OverlayRect>,
    /// The monitor under the mouse: the hint goes there.
    pub focus_monitor: usize,
    pub windows: Vec<capture::WinRect>,
    pub ready: bool,
    /// The screens are frozen and drawn under the dim; false when picking an area to record, and while
    /// a scrolling capture runs (the page then scrolls on the live screen).
    pub frozen: bool,
    /// The area a scrolling capture is scrolling, once found.
    pub scrolling: Option<OverlayRect>,
    /// Picking an area to record rather than to capture.
    pub record: bool,
    /// The area goes straight to the clipboard.
    pub copy_only: bool,
    /// Where the capture will be saved; None is the Inbox.
    pub ticket: Option<String>,
}

/// Hands the overlay page what to draw; None when no capture is in progress.
fn publish_overlay(app: &AppHandle, overlay: Option<&OverlaySession>) {
    *lock(&app.state::<AppState>().overlay) = overlay.cloned();
    let _ = app.emit_to(windows::OVERLAY, "overlay-session", overlay);
}

pub fn overlay_session(app: &AppHandle) -> Option<OverlaySession> {
    lock(&app.state::<AppState>().overlay).clone()
}

/// Called by the overlay with the chosen rectangle, or with None when the user pressed Esc. The overlay is
/// hidden, not closed: the next capture reuses it. Saving and opening the editor happen on another thread.
pub fn finish_overlay(app: &AppHandle, result: Option<OverlayResult>) {
    windows::hide_overlay(app);
    snip_key::hold_escape(app, false);
    publish_overlay(app, None);
    let app = app.clone();
    thread::spawn(move || {
        if let Err(e) = complete_overlay(&app, result) {
            report_error(&app, &e);
        }
    });
}

/// Esc, caught by the held hotkey: the page is told to draw nothing first, so the next capture does not
/// flash this one's screens, then the overlay hides.
pub fn cancel_overlay(app: &AppHandle) {
    if !windows::overlay_shown(app) {
        return;
    }
    // Esc during a scrolling capture ends it early and keeps what it has.
    let state = app.state::<AppState>();
    if state.scrolling.load(Ordering::SeqCst) {
        state.scroll_stop.store(true, Ordering::SeqCst);
        return;
    }
    publish_overlay(app, None);
    let app = app.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(50));
        finish_overlay(&app, None);
    });
}

/// What the overlay asks for when the user picks scrolling capture on a window.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScrollRequest {
    /// The window under the mouse and the point, on the virtual desktop.
    pub window: u32,
    pub x: i32,
    pub y: i32,
    pub horizontal: bool,
    pub window_title: Option<String>,
    pub app_name: Option<String>,
}

#[derive(Debug, Clone, Copy, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ScrollProgress {
    frames: usize,
    length: usize,
}

/// Scrolls the area under the point from end to end, grabbing it as it goes, then saves the joined
/// image like any capture. The overlay stays up meanwhile, showing the live screen and the area.
pub fn start_scroll_capture(app: &AppHandle, request: ScrollRequest) {
    let state = app.state::<AppState>();
    if !windows::overlay_shown(app) || state.scrolling.swap(true, Ordering::SeqCst) {
        return;
    }
    state.scroll_stop.store(false, Ordering::SeqCst);
    let Some(mut overlay) = overlay_session(app) else {
        state.scrolling.store(false, Ordering::SeqCst);
        return;
    };
    overlay.frozen = false;
    publish_overlay(app, Some(&overlay));
    let app = app.clone();
    thread::spawn(move || {
        let state = app.state::<AppState>();
        let axis = if request.horizontal { stitch::Axis::Horizontal } else { stitch::Axis::Vertical };
        let result = scroll::capture(
            request.window as isize,
            request.x,
            request.y,
            axis,
            &state.scroll_stop,
            |area| {
                // The wheel goes to the window under the pointer: the overlay must let it through.
                if area.wheel {
                    windows::overlay_click_through(&app, true);
                }
                overlay.scrolling = Some(OverlayRect { x: area.x, y: area.y, width: area.width, height: area.height });
                publish_overlay(&app, Some(&overlay));
            },
            |frames, length| {
                let _ = app.emit_to(windows::OVERLAY, "scroll-progress", ScrollProgress { frames, length });
            },
        );
        windows::hide_overlay(&app);
        windows::overlay_click_through(&app, false);
        snip_key::hold_escape(&app, false);
        publish_overlay(&app, None);
        let session = lock(&state.session).take();
        state.scrolling.store(false, Ordering::SeqCst);
        let (restore, copy_only) = session.map(|s| (s.restore_library, s.copy_only)).unwrap_or((false, false));
        let saved = result.and_then(|img| {
            let source = CaptureSource { kind: "scroll".into(), window_title: request.window_title, app_name: request.app_name };
            save_capture(&app, &img, source, restore, copy_only)
        });
        if let Err(e) = saved {
            if restore {
                windows::show_library(&app);
            }
            report_error(&app, &e);
        }
    });
}

fn complete_overlay(app: &AppHandle, result: Option<OverlayResult>) -> Result<(), String> {
    let state = app.state::<AppState>();
    let Some(session) = lock(&state.session).take() else {
        // Cancelled while the screens were still being grabbed: `run_capture` drops them when done.
        state.overlay_cancelled.store(true, Ordering::SeqCst);
        return Ok(());
    };
    let Some(r) = result else {
        if session.restore_library {
            windows::show_library(app);
        }
        return Ok(());
    };
    let frame = session.frames.get(r.monitor).ok_or("The selected monitor is no longer available")?;
    // The page works on the whole desktop; the crop is in this monitor's image.
    let (width, height) = frame.size();
    let local = capture::to_image(r.rect, (frame.x, frame.y, frame.width, frame.height), (width, height));
    let rect = capture::clamp_rect(local, width, height).ok_or("The selection is empty")?;
    if session.record {
        if rect.width < 16 || rect.height < 16 {
            if session.restore_library {
                windows::show_library(app);
            }
            return Err("The area is too small to record".into());
        }
        let region = Region { x: frame.x + rect.x as i32, y: frame.y + rect.y as i32, width: rect.width, height: rect.height };
        let screen = Region { x: frame.x, y: frame.y, width: frame.width, height: frame.height };
        return start_recording(app, region, screen, frame.scale_factor, r.window_title, r.app_name, session.restore_library);
    }
    let image = frame.image.as_ref().ok_or("The screen was not captured")?;
    let img = capture::crop(image, rect);
    let source = CaptureSource { kind: r.kind, window_title: r.window_title, app_name: r.app_name };
    save_capture(app, &img, source, session.restore_library, session.copy_only)
}

fn save_capture(
    app: &AppHandle,
    img: &RgbaImage,
    source: CaptureSource,
    restore_library: bool,
    copy_only: bool,
) -> Result<(), String> {
    let s = app.state::<AppState>().settings();
    let path = library::create_capture(&s.root(), s.active_ticket.as_deref(), img, source, clock::now())?;
    let _ = app.emit("library-changed", ());
    // The library picks it, as the quick panel does: it is what the user works on next.
    let _ = app.emit("capture-created", path.to_string_lossy());
    if s.copy_after_capture || copy_only {
        copy_rgba(app, img)?;
    }
    let copied = s.copy_after_capture || copy_only;
    // With the quick panel on, a capture lands in the panel, never in the editor: its Edit button opens it.
    if s.open_editor_after_capture && !s.quick_panel && !copy_only {
        if restore_library {
            // The library was hidden for this capture: it comes back when the editor closes.
            app.state::<AppState>().library_after_viewer.store(true, Ordering::SeqCst);
        }
        windows::open_editor(app, &path).map_err(|e| {
            if restore_library {
                windows::show_library(app);
            }
            format!("Could not open the editor: {e}")
        })?;
    } else if restore_library {
        windows::show_library(app);
    } else {
        quick::after_capture(app, &path, copied);
    }
    Ok(())
}

fn epoch_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Starts FFmpeg and the audio, then shows the recording bar. Blocks until the first frame is grabbed.
#[allow(clippy::too_many_arguments)]
fn start_recording(
    app: &AppHandle,
    region: Region,
    screen: Region,
    scale: f32,
    title: Option<String>,
    app_name: Option<String>,
    restore_library: bool,
) -> Result<(), String> {
    // The panel would sit on top of what is being recorded; it comes back with the recording.
    quick::hide(app);
    let state = app.state::<AppState>();
    let s = state.settings();
    let what = windows::CountdownInfo {
        microphone: s.record_microphone,
        system_audio: s.record_system_audio,
        ticket: s.active_ticket.clone(),
    };
    if s.record_countdown > 0 && !count_down(app, region, scale, s.record_countdown, &what) {
        if restore_library {
            windows::show_library(app);
        }
        return Ok(());
    }
    let start = || -> Result<Recording, String> {
        let ffmpeg = convert::locate_ffmpeg()?;
        let n = state.next_session.fetch_add(1, Ordering::SeqCst);
        // Inside the library rather than the temp folder: a recording cut short is recovered at the next start.
        let work = recordings_dir(&s.root()).join(format!("rec-{}-{n}", epoch_ms()));
        let options = record::Options {
            region,
            fps: s.record_fps,
            microphone: s.record_microphone,
            microphone_name: s.microphone_name.clone(),
            system_audio: s.record_system_audio,
        };
        Recording::start(&ffmpeg, &options, work)
    };
    let recording = start().inspect_err(|_| {
        if restore_library {
            windows::show_library(app);
        }
    })?;
    let started_at = clock::now();
    let note = RecordingNote {
        ticket: s.active_ticket.clone(),
        title: title.clone(),
        app_name: app_name.clone(),
        started_at: clock::rfc3339(started_at),
        pauses_ms: Vec::new(),
    };
    if let Err(e) = crate::settings::write_json(&recording.work.join(RECORDING_NOTE), &note) {
        eprintln!("mscreen: could not write the recording note: {e}");
    }
    let failed = |prefix: &str| recording.warnings.iter().any(|w| w.starts_with(prefix));
    let (microphone, system_audio) =
        (s.record_microphone && !failed("The microphone"), s.record_system_audio && !failed("Computer sound"));
    let active = ActiveRecording {
        microphone,
        system_audio,
        recording,
        ticket: s.active_ticket.clone(),
        title,
        app_name,
        started_at,
        started_ms: epoch_ms(),
        restore_library,
        note,
        clicks: s.record_show_clicks.then(|| crate::clicks::watch(app.clone(), region.even(), scale, recording_paused)),
    };
    *lock(&state.recording) = Some(active);
    refresh_hotkeys(app);
    if let Err(e) = windows::open_recorder(app, region.even(), screen, scale, s.record_show_clicks) {
        eprintln!("mscreen: could not show the recording bar: {e}");
    }
    tray::set_recording(app, true);
    let _ = app.emit("recording-changed", true);
    Ok(())
}

/// Shows the countdown and waits it out. False when the user pressed Esc.
fn count_down(app: &AppHandle, region: Region, scale: f32, seconds: u32, what: &windows::CountdownInfo) -> bool {
    let state = app.state::<AppState>();
    state.countdown_cancelled.store(false, Ordering::SeqCst);
    state.countdown_skipped.store(false, Ordering::SeqCst);
    if let Err(e) = windows::open_countdown(app, region, scale, seconds, what) {
        eprintln!("mscreen: could not show the countdown: {e}");
        return true;
    }
    state.countdown_active.store(true, Ordering::SeqCst);
    let end = std::time::Instant::now() + Duration::from_secs(seconds as u64);
    let mut cancelled = false;
    while std::time::Instant::now() < end {
        if state.countdown_cancelled.load(Ordering::SeqCst) {
            cancelled = true;
            break;
        }
        if state.countdown_skipped.load(Ordering::SeqCst) {
            break;
        }
        thread::sleep(Duration::from_millis(30));
    }
    state.countdown_active.store(false, Ordering::SeqCst);
    windows::close_countdown(app);
    // Let the window disappear before the first frame is grabbed.
    thread::sleep(Duration::from_millis(120));
    !cancelled
}

pub fn recording_status(app: &AppHandle) -> RecordingStatus {
    let state = app.state::<AppState>();
    let guard = lock(&state.recording);
    match guard.as_ref() {
        Some(a) => RecordingStatus {
            active: true,
            started_ms: a.started_ms,
            microphone: a.microphone,
            system_audio: a.system_audio,
            warnings: a.recording.warnings.clone(),
            ticket: a.ticket.clone(),
            bytes: a.recording.video_bytes(),
            limit_mb: state.settings().attachment_limit_mb,
            paused: a.recording.paused(),
            paused_since_ms: a.recording.paused_since_ms(),
            paused_total_ms: a.recording.paused_total_ms(),
            busy: state.recording_busy.load(Ordering::SeqCst),
        },
        None => RecordingStatus::default(),
    }
}

/// Registers the hotkeys again, on the main thread: the pause hotkey is held only while recording.
fn refresh_hotkeys(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || crate::hotkeys::apply(&handle));
}

/// Paused, or no recording at all: no click is shown then.
fn recording_paused(app: &AppHandle) -> bool {
    lock(&app.state::<AppState>().recording).as_ref().is_none_or(|a| a.recording.paused())
}

fn end_recording_ui(app: &AppHandle) -> Option<ActiveRecording> {
    let mut active = lock(&app.state::<AppState>().recording).take();
    if let Some(a) = active.as_mut() {
        // No more rings once Stop is pressed.
        a.clicks = None;
    }
    if active.is_some() {
        // The Stop button's own window is waiting for this call to return: hide it now, destroy it after.
        windows::hide_recorder(app);
        let later = app.clone();
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(300));
            if lock(&later.state::<AppState>().recording).is_none() {
                windows::close_recorder(&later);
            }
        });
        tray::set_recording(app, false);
        let _ = app.emit("recording-changed", false);
        refresh_hotkeys(app);
    }
    active
}

/// Stops, puts the video and sound together and saves the recording into the library.
/// Pauses the recording: FFmpeg and the audio stop, so nothing is grabbed until `resume_recording`.
pub fn pause_recording(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.recording_busy.swap(true, Ordering::SeqCst) {
        return;
    }
    let segment = lock(&state.recording).as_mut().and_then(|a| a.recording.pause());
    let Some(segment) = segment else {
        state.recording_busy.store(false, Ordering::SeqCst);
        return;
    };
    let _ = app.emit("recording-paused", true);
    let app = app.clone();
    // Finishing the file takes a moment: away from the lock the bar's status reads.
    thread::spawn(move || {
        let finished = segment.finish();
        let state = app.state::<AppState>();
        if let Some(a) = lock(&state.recording).as_mut() {
            a.recording.add_done(finished);
        }
        state.recording_busy.store(false, Ordering::SeqCst);
    });
}

/// Turns the microphone or computer sound on or off during a recording. Off closes the device, so
/// Windows no longer shows it in use; the time it was off is silent in the video.
pub fn set_recording_source(app: &AppHandle, source: crate::audio::Source, on: bool) -> Result<(), String> {
    let state = app.state::<AppState>();
    if state.recording_busy.swap(true, Ordering::SeqCst) {
        return Err("The recording is pausing or resuming: try again in a moment".into());
    }
    // Opening a device takes a moment; the bar's status waits for it rather than show a state not yet true.
    let result = match lock(&state.recording).as_mut() {
        Some(a) => a.recording.set_source(source, on).map(|()| match source {
            crate::audio::Source::Microphone => a.microphone = on,
            crate::audio::Source::System => a.system_audio = on,
        }),
        None => Ok(()),
    };
    state.recording_busy.store(false, Ordering::SeqCst);
    result
}

/// Goes on recording after `pause_recording`, into a new segment.
pub fn resume_recording(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.recording_busy.swap(true, Ordering::SeqCst) {
        return;
    }
    let next = lock(&state.recording).as_ref().and_then(|a| a.recording.next_segment());
    let Some(next) = next else {
        state.recording_busy.store(false, Ordering::SeqCst);
        return;
    };
    let app = app.clone();
    thread::spawn(move || {
        let started = next.start();
        let state = app.state::<AppState>();
        let result = match lock(&state.recording).as_mut() {
            Some(a) => {
                let r = a.recording.resume(started);
                if r.is_ok() {
                    a.note.pauses_ms = a.recording.pauses_ms.clone();
                    if let Err(e) = crate::settings::write_json(&a.recording.work.join(RECORDING_NOTE), &a.note) {
                        eprintln!("mscreen: could not write the recording note: {e}");
                    }
                }
                r
            }
            None => Ok(()),
        };
        state.recording_busy.store(false, Ordering::SeqCst);
        match result {
            Ok(()) => {
                let _ = app.emit("recording-paused", false);
            }
            // Still paused: what was recorded is kept, and Stop saves it.
            Err(e) => report_error(&app, &e),
        }
    });
}

pub fn stop_recording(app: &AppHandle) {
    // A pause or resume under way finishes first, so its segment is in the saved video.
    if app.state::<AppState>().recording_busy.load(Ordering::SeqCst) {
        let app = app.clone();
        thread::spawn(move || {
            let state = app.state::<AppState>();
            let begun = std::time::Instant::now();
            while state.recording_busy.load(Ordering::SeqCst) && begun.elapsed() < Duration::from_secs(30) {
                thread::sleep(Duration::from_millis(50));
            }
            state.recording_busy.store(false, Ordering::SeqCst);
            stop_recording(&app);
        });
        return;
    }
    let Some(active) = end_recording_ui(app) else { return };
    let restore = active.restore_library;
    if !restore {
        quick::saving(app);
    }
    let app = app.clone();
    thread::spawn(move || {
        match save_recording(&app, active) {
            Ok(path) => {
                let _ = app.emit("library-changed", ());
                let _ = app.emit("capture-created", path.to_string_lossy());
                let s = app.state::<AppState>().settings();
                // Like a screenshot, but as the file: the recording is saved either way, so a failure only says so.
                let copied = s.copy_recording_after_save
                    && copy_file_list(&[path.to_string_lossy().to_string()])
                        .map_err(|e| notify(&app, &format!("The recording was saved, but not copied: {e}")))
                        .is_ok();
                if s.open_editor_after_capture && !s.quick_panel {
                    if restore {
                        app.state::<AppState>().library_after_viewer.store(true, Ordering::SeqCst);
                    }
                    if let Err(e) = windows::open_video(&app, &path) {
                        if restore {
                            windows::show_library(&app);
                        }
                        notify(&app, &format!("The recording was saved, but could not be opened: {e}"));
                    }
                } else if restore {
                    windows::show_library(&app);
                }
                quick::saved(&app, &path, copied);
            }
            Err(e) => {
                if restore {
                    windows::show_library(&app);
                }
                quick::save_failed(&app);
                report_error(&app, &e);
            }
        }
    });
}

fn save_recording(app: &AppHandle, active: ActiveRecording) -> Result<std::path::PathBuf, String> {
    let ffmpeg = convert::locate_ffmpeg()?;
    let finished = active.recording.stop()?;
    let out = finished.work.join("recording.mp4");
    let metadata = video_metadata(active.ticket.as_deref(), active.title.as_deref(), active.app_name.as_deref(), active.started_at);
    if let Err(e) = record::assemble(&ffmpeg, &finished, &metadata, &out, true) {
        if finished.segments.iter().all(|s| s.tracks.is_empty()) {
            return Err(e);
        }
        // Keep the picture even if the sound cannot be added.
        record::assemble(&ffmpeg, &finished, &metadata, &out, false)?;
        notify(app, &format!("The recording was saved without sound: {e}"));
    }
    if !finished.warnings.is_empty() {
        notify(app, &format!("The recording was saved, but: {}", finished.warnings.join("; ")));
    }
    let duration = convert::probe_duration_ms(&ffmpeg, &out).unwrap_or(0);
    let root = app.state::<AppState>().root();
    let source = CaptureSource { kind: "video".into(), window_title: active.title, app_name: active.app_name };
    let path = library::create_video(&root, active.ticket.as_deref(), &out, source, active.started_at, duration)?;
    let _ = std::fs::remove_dir_all(&finished.work);
    Ok(path)
}

pub fn copy_rgba(app: &AppHandle, img: &RgbaImage) -> Result<(), String> {
    let image = tauri::image::Image::new(img.as_raw(), img.width(), img.height());
    app.clipboard()
        .write_image(&image)
        .map_err(|e| format!("Could not copy to the clipboard: {e}"))
}

/// Puts files on the clipboard as Ctrl+C in Explorer does: they paste into a folder, an upload box or a chat.
/// A recording goes on it this way, as no app takes a video pasted as anything else.
pub fn copy_file_list(files: &[String]) -> Result<(), String> {
    #[cfg(windows)]
    {
        use clipboard_win::{options::DoClear, raw, Clipboard};
        let _open = Clipboard::new_attempts(10).map_err(|e| format!("The clipboard is busy: {e}"))?;
        raw::set_file_list_with(files, DoClear).map_err(|e| format!("Could not copy the files: {e}"))
    }
    #[cfg(not(windows))]
    {
        let _ = files;
        Err("Copying files is only supported on Windows".into())
    }
}

/// MP4 tags for a recording: the ticket as its title, where it was recorded as its comment.
fn video_metadata(ticket: Option<&str>, window: Option<&str>, app_name: Option<&str>, at: Moment) -> Vec<(&'static str, String)> {
    let source = [window.map(|w| format!("Window: {w}")), app_name.map(|a| format!("App: {a}"))]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join("; ");
    vec![
        ("title", ticket.unwrap_or_default().to_string()),
        ("comment", source),
        ("creation_time", clock::rfc3339(at)),
        ("encoder", "mscreen".into()),
    ]
}

pub fn recordings_dir(root: &std::path::Path) -> std::path::PathBuf {
    root.join(library::META_DIR).join(library::RECORDINGS_DIR)
}

/// Saves recordings that a crash or a power cut left unfinished, picture only: the sound is kept as
/// raw samples whose timing is lost with the process. Runs once at startup.
pub fn recover_recordings(app: &AppHandle) {
    let root = app.state::<AppState>().root();
    let Ok(entries) = std::fs::read_dir(recordings_dir(&root)) else { return };
    let Ok(ffmpeg) = convert::locate_ffmpeg() else { return };
    let mut saved = 0;
    let mut empty = 0;
    for work in entries.flatten().map(|e| e.path()).filter(|p| p.is_dir()) {
        let video = work.join("video.mkv");
        if !std::fs::metadata(&video).is_ok_and(|m| m.len() > 0) {
            empty += 1;
        } else {
            match recover_one(&ffmpeg, &root, &work, &video) {
                Ok(()) => saved += 1,
                Err(e) => {
                    notify(app, &format!("A recording cut short could not be recovered: {e}. Its files are in {}", work.display()));
                    continue;
                }
            }
        }
        let _ = std::fs::remove_dir_all(&work);
    }
    if empty > 0 {
        notify(app, "A recording cut short when mscreen last closed had no picture saved yet, so there was nothing to recover");
    }
    if saved > 0 {
        let _ = app.emit("library-changed", ());
        let what = if saved == 1 { "1 recording".to_string() } else { format!("{saved} recordings") };
        notify(app, &format!("Recovered {what} cut short when mscreen last closed, without sound"));
    }
}

fn recover_one(ffmpeg: &std::path::Path, root: &std::path::Path, work: &std::path::Path, video: &std::path::Path) -> Result<(), String> {
    let note: Option<RecordingNote> =
        std::fs::read(work.join(RECORDING_NOTE)).ok().and_then(|b| serde_json::from_slice(&b).ok());
    let started_at = note
        .as_ref()
        .and_then(|n| clock::parse_rfc3339(&n.started_at))
        .or_else(|| std::fs::metadata(video).and_then(|m| m.created()).ok().map(clock::local))
        .unwrap_or_else(clock::now);
    let (ticket, title, app_name, pauses_ms) =
        note.map(|n| (n.ticket, n.title, n.app_name, n.pauses_ms)).unwrap_or_default();
    let out = work.join("recovered.mp4");
    let metadata = video_metadata(ticket.as_deref(), title.as_deref(), app_name.as_deref(), started_at);
    // Every segment with a picture, joined as at a normal stop, without the sound.
    let segments = record::segment_videos(work)
        .into_iter()
        .filter(|v| std::fs::metadata(v).is_ok_and(|m| m.len() > 0))
        .map(|video| record::SegmentDone { video, video_start: 0.0, tracks: Vec::new() })
        .collect();
    let finished = record::Finished { work: work.to_path_buf(), segments, pauses_ms, warnings: Vec::new() };
    record::assemble(ffmpeg, &finished, &metadata, &out, false)?;
    let duration = convert::probe_duration_ms(ffmpeg, &out).unwrap_or(0);
    if let Some(t) = &ticket {
        library::create_ticket(root, t)?;
    }
    let source = CaptureSource { kind: "video".into(), window_title: title, app_name };
    library::create_video(root, ticket.as_deref(), &out, source, started_at, duration)?;
    Ok(())
}

/// A message that needs no answer: the next visible window shows it as a toast.
pub fn notify(app: &AppHandle, message: &str) {
    eprintln!("mscreen: {message}");
    lock(&app.state::<AppState>().notices).push(message.to_string());
    let _ = app.emit("notice", ());
}

/// Only for failures where nothing was saved: a blocking dialog the user has to dismiss.
pub fn report_error(app: &AppHandle, message: &str) {
    eprintln!("mscreen: {message}");
    app.dialog()
        .message(message)
        .title("mscreen")
        .kind(MessageDialogKind::Error)
        .show(|_| {});
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: i32, y: i32, width: u32, height: u32) -> OverlayRect {
        OverlayRect { x, y, width, height }
    }

    fn when() -> Moment {
        time::Date::from_calendar_date(2026, time::Month::December, 8)
            .unwrap()
            .with_hms(14, 30, 5)
            .unwrap()
            .assume_offset(time::UtcOffset::from_hms(7, 0, 0).unwrap())
    }

    fn tag<'a>(tags: &'a [(&'static str, String)], key: &str) -> Option<&'a str> {
        tags.iter().find(|(k, _)| *k == key).map(|(_, v)| v.as_str())
    }

    #[test]
    fn fl_1_the_overlay_is_the_smallest_rectangle_holding_every_monitor() {
        // Right edge: max(0 + 1920, 1920 + 1080, 3000 + 640) = 3640. Bottom: max(1080, -200 + 1920, 0 + 480) = 1720.
        let monitors = [rect(0, 0, 1920, 1080), rect(1920, -200, 1080, 1920), rect(3000, 0, 640, 480)];
        let overlay = OverlayRect::around(&monitors);
        // Left edge 0, top edge -200 (the second monitor): width 3640 - 0, height 1720 - (-200).
        assert_eq!(overlay, rect(0, -200, 3640, 1920));
        for m in monitors {
            assert!(overlay.x <= m.x && overlay.y <= m.y, "{m:?} starts inside");
            assert!(overlay.x + overlay.width as i32 >= m.x + m.width as i32, "{m:?} ends inside horizontally");
            assert!(overlay.y + overlay.height as i32 >= m.y + m.height as i32, "{m:?} ends inside vertically");
        }
    }

    #[test]
    fn fl_1_two_side_by_side_monitors_span_both_without_extra_rows_or_columns() {
        // Widths 1920 + 1280 = 3200; heights 1080 and 1024, so the taller one decides: 1080.
        assert_eq!(OverlayRect::around(&[rect(0, 0, 1920, 1080), rect(1920, 0, 1280, 1024)]), rect(0, 0, 3200, 1080));
    }

    #[test]
    fn fl_2_a_monitor_left_of_the_primary_starts_the_rectangle_at_a_negative_x() {
        // Left monitor at -1920, primary at 0 with 2560 width: right edge 2560, so width 2560 - (-1920) = 4480.
        assert_eq!(OverlayRect::around(&[rect(-1920, 0, 1920, 1080), rect(0, 0, 2560, 1440)]), rect(-1920, 0, 4480, 1440));
    }

    #[test]
    fn fl_2_a_monitor_above_the_primary_starts_the_rectangle_at_a_negative_y() {
        // Top monitor at -1080, primary at 0 with 1080 height: bottom edge 1080, so height 1080 - (-1080) = 2160.
        assert_eq!(OverlayRect::around(&[rect(0, -1080, 1920, 1080), rect(0, 0, 1920, 1080)]), rect(0, -1080, 1920, 2160));
    }

    #[test]
    fn fl_2_a_monitor_up_and_to_the_left_extends_both_axes() {
        // Left edge -1280, top edge -200. Right edge max(0, 1920) = 1920: width 3200. Bottom max(-200 + 1024, 1080) = 1080: height 1280.
        assert_eq!(OverlayRect::around(&[rect(-1280, -200, 1280, 1024), rect(0, 0, 1920, 1080)]), rect(-1280, -200, 3200, 1280));
    }

    #[test]
    fn fl_3_one_monitor_gives_exactly_that_monitor() {
        assert_eq!(OverlayRect::around(&[rect(0, 0, 1920, 1080)]), rect(0, 0, 1920, 1080));
        assert_eq!(OverlayRect::around(&[rect(-2560, 300, 2560, 1440)]), rect(-2560, 300, 2560, 1440));
    }

    #[test]
    fn fl_3_gaps_between_monitors_are_part_of_the_bounding_area() {
        // Right edge 300 + 100 = 400; bottom edge 400 + 100 = 500; the empty space between the two is inside.
        assert_eq!(OverlayRect::around(&[rect(0, 0, 100, 100), rect(300, 400, 100, 100)]), rect(0, 0, 400, 500));
    }

    #[test]
    fn fl_4_no_monitors_give_an_empty_rectangle() {
        let overlay = OverlayRect::around(&[]);
        assert_eq!((overlay.width, overlay.height), (0, 0));
    }

    #[test]
    fn fl_5_the_recording_title_tag_is_the_ticket() {
        let tags = video_metadata(Some("AX-1234"), Some("Chrome"), Some("chrome.exe"), when());
        assert_eq!(tag(&tags, "title"), Some("AX-1234"));
    }

    #[test]
    fn fl_5_with_no_ticket_the_title_is_empty_not_a_placeholder() {
        let tags = video_metadata(None, Some("Chrome"), Some("chrome.exe"), when());
        assert_eq!(tag(&tags, "title").unwrap_or(""), "");
    }

    #[test]
    fn fl_6_the_comment_tag_names_the_window_and_the_app_in_one_line() {
        let tags = video_metadata(Some("AX-1"), Some("Checkout - Chrome"), Some("chrome.exe"), when());
        let comment = tag(&tags, "comment").expect("a comment tag");
        assert!(comment.contains("Checkout - Chrome") && comment.contains("chrome.exe"), "{comment}");
        assert!(!comment.contains('\n'), "one line: {comment:?}");
        // Each part is labelled, so the comment is longer than the two facts put together.
        assert!(comment.len() > "Checkout - Chrome".len() + "chrome.exe".len(), "{comment}");
    }

    #[test]
    fn fl_6_a_missing_part_is_left_out_of_the_comment() {
        let only_window = video_metadata(None, Some("Checkout - Chrome"), None, when());
        let comment = tag(&only_window, "comment").expect("a comment tag");
        assert!(comment.contains("Checkout - Chrome"), "{comment}");
        let only_app = video_metadata(None, None, Some("chrome.exe"), when());
        let comment = tag(&only_app, "comment").expect("a comment tag");
        assert!(comment.contains("chrome.exe"), "{comment}");
        assert!(!comment.contains("Checkout"), "{comment}");
    }

    #[test]
    fn fl_6_with_neither_window_nor_app_the_comment_is_empty() {
        let tags = video_metadata(Some("AX-1"), None, None, when());
        assert_eq!(tag(&tags, "comment").unwrap_or(""), "");
    }

    #[test]
    fn fl_7_the_creation_time_tag_is_the_start_moment_in_rfc_3339() {
        let tags = video_metadata(Some("AX-1"), None, None, when());
        let created = tag(&tags, "creation_time").expect("a creation time tag");
        assert_eq!(created, clock::rfc3339(when()));
        // 14:30:05 on 2026-12-08 at +07:00.
        assert!(created.starts_with("2026-12-08T14:30:05") && created.ends_with("+07:00"), "{created}");
    }

    #[test]
    fn fl_8_every_recording_is_tagged_as_made_by_mscreen() {
        for tags in [
            video_metadata(Some("AX-1"), Some("Chrome"), Some("chrome.exe"), when()),
            video_metadata(None, None, None, when()),
        ] {
            let encoder = tag(&tags, "encoder").expect("an encoder tag");
            assert!(encoder.to_lowercase().contains("mscreen"), "{encoder}");
        }
    }

    #[test]
    fn fl_9_only_the_two_record_modes_count_as_recording() {
        assert!(Mode::RecordRegion.records());
        assert!(Mode::RecordFullscreen.records());
        assert!(!Mode::Region.records());
        assert!(!Mode::RegionCopy.records());
        assert!(!Mode::Fullscreen.records());
    }
}
