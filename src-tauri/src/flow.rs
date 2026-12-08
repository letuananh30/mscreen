//! The capture flow: grab the screen, let the user pick a region, save it, then open or copy it.
//! Screen recordings start the same way (the area is picked on the frozen frame), then run until stopped.

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use chrono::{DateTime, Local};
use image::RgbaImage;
use serde::Deserialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

use crate::capture::{self, RectF, Session};
use crate::convert;
use crate::library::{self, CaptureSource};
use crate::record::{self, Recording, Region};
use crate::tray;
use crate::state::{lock, AppState};
use crate::windows;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Region,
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
    started_at: DateTime<Local>,
    started_ms: u64,
    microphone: bool,
    system_audio: bool,
    restore_library: bool,
}

#[derive(Debug, Clone, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingStatus {
    pub active: bool,
    /// When the recording started, in milliseconds since 1970, for the timer.
    pub started_ms: u64,
    pub microphone: bool,
    pub system_audio: bool,
    pub warnings: Vec<String>,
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
    // The record hotkey toggles: pressed again while recording, it stops.
    if mode.records() && lock(&state.recording).is_some() {
        stop_recording(app);
        return;
    }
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
        Mode::RecordFullscreen => {
            let (x, y, width, height, scale) = capture::monitor_at(cursor)?;
            let screen = Region { x, y, width, height };
            start_recording(app, screen, screen, scale, None, *restore_library)
        }
        Mode::Region | Mode::RecordRegion => {
            let (frames, focus) = capture::grab_all(cursor)?;
            let windows = capture::list_windows(std::process::id());
            let state = app.state::<AppState>();
            let id = state.next_session.fetch_add(1, Ordering::SeqCst);
            let record = mode == Mode::RecordRegion;
            let session = Arc::new(Session::new(id, frames, windows, focus, *restore_library, record));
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
    if session.record {
        if rect.width < 16 || rect.height < 16 {
            if session.restore_library {
                windows::show_library(app);
            }
            return Err("The area is too small to record".into());
        }
        let region = Region { x: frame.x + rect.x as i32, y: frame.y + rect.y as i32, width: rect.width, height: rect.height };
        let screen = Region { x: frame.x, y: frame.y, width: frame.width, height: frame.height };
        return start_recording(app, region, screen, frame.scale_factor, r.window_title, session.restore_library);
    }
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

fn epoch_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Starts FFmpeg and the audio, then shows the recording bar. Blocks until the first frame is grabbed.
fn start_recording(
    app: &AppHandle,
    region: Region,
    screen: Region,
    scale: f32,
    title: Option<String>,
    restore_library: bool,
) -> Result<(), String> {
    let state = app.state::<AppState>();
    let s = state.settings();
    if s.record_countdown > 0 && !count_down(app, region, scale, s.record_countdown) {
        if restore_library {
            windows::show_library(app);
        }
        return Ok(());
    }
    let start = || -> Result<Recording, String> {
        let ffmpeg = convert::locate_ffmpeg()?;
        let n = state.next_session.fetch_add(1, Ordering::SeqCst);
        let work = std::env::temp_dir().join(format!("mscreen-rec-{}-{n}", std::process::id()));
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
    let failed = |prefix: &str| recording.warnings.iter().any(|w| w.starts_with(prefix));
    let (microphone, system_audio) =
        (s.record_microphone && !failed("The microphone"), s.record_system_audio && !failed("Computer sound"));
    let active = ActiveRecording {
        microphone,
        system_audio,
        recording,
        ticket: s.active_ticket.clone(),
        title,
        started_at: Local::now(),
        started_ms: epoch_ms(),
        restore_library,
    };
    *lock(&state.recording) = Some(active);
    if let Err(e) = windows::open_recorder(app, region.even(), screen, scale) {
        eprintln!("mscreen: could not show the recording bar: {e}");
    }
    tray::set_recording(app, true);
    let _ = app.emit("recording-changed", true);
    Ok(())
}

/// Shows the countdown and waits it out. False when the user pressed Esc.
fn count_down(app: &AppHandle, region: Region, scale: f32, seconds: u32) -> bool {
    let state = app.state::<AppState>();
    state.countdown_cancelled.store(false, Ordering::SeqCst);
    if let Err(e) = windows::open_countdown(app, region, scale, seconds) {
        eprintln!("mscreen: could not show the countdown: {e}");
        return true;
    }
    let end = std::time::Instant::now() + Duration::from_secs(seconds as u64);
    let mut cancelled = false;
    while std::time::Instant::now() < end {
        if state.countdown_cancelled.load(Ordering::SeqCst) {
            cancelled = true;
            break;
        }
        thread::sleep(Duration::from_millis(30));
    }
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
        },
        None => RecordingStatus::default(),
    }
}

fn end_recording_ui(app: &AppHandle) -> Option<ActiveRecording> {
    let active = lock(&app.state::<AppState>().recording).take();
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
    }
    active
}

/// Stops, puts the video and sound together and saves the recording into the library.
pub fn stop_recording(app: &AppHandle) {
    let Some(active) = end_recording_ui(app) else { return };
    let app = app.clone();
    thread::spawn(move || {
        let restore = active.restore_library;
        match save_recording(&app, active) {
            Ok(path) => {
                let _ = app.emit("library-changed", ());
                if app.state::<AppState>().settings().open_editor_after_capture {
                    if let Err(e) = windows::open_video(&app, &path) {
                        report_error(&app, &format!("Could not open the recording: {e}"));
                    }
                } else if restore {
                    windows::show_library(&app);
                }
            }
            Err(e) => {
                if restore {
                    windows::show_library(&app);
                }
                report_error(&app, &e);
            }
        }
    });
}

fn save_recording(app: &AppHandle, active: ActiveRecording) -> Result<std::path::PathBuf, String> {
    let ffmpeg = convert::locate_ffmpeg()?;
    let mut finished = active.recording.stop()?;
    let out = finished.work.join("recording.mp4");
    if let Err(e) = record::mux(&ffmpeg, &finished, &out) {
        if finished.tracks.is_empty() {
            return Err(e);
        }
        // Keep the picture even if the sound cannot be added.
        finished.tracks.clear();
        record::mux(&ffmpeg, &finished, &out)?;
        report_error(app, &format!("The recording was saved without sound: {e}"));
    }
    if !finished.warnings.is_empty() {
        report_error(app, &format!("The recording was saved, but: {}", finished.warnings.join("; ")));
    }
    let duration = convert::probe_duration_ms(&ffmpeg, &out).unwrap_or(0);
    let root = app.state::<AppState>().root();
    let source = CaptureSource { kind: "video".into(), window_title: active.title };
    let path = library::create_video(&root, active.ticket.as_deref(), &out, source, active.started_at, duration)?;
    let _ = std::fs::remove_dir_all(&finished.work);
    Ok(path)
}

/// Stops and throws the recording away.
pub fn cancel_recording(app: &AppHandle) {
    let Some(active) = end_recording_ui(app) else { return };
    let restore = active.restore_library;
    active.recording.cancel();
    if restore {
        windows::show_library(app);
    }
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
