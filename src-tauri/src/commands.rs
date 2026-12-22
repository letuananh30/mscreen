//! Commands called from the UI through `invoke`. Every path the UI sends is checked against the library root.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::Arc;

use percent_encoding::percent_decode_str;
use serde::{Deserialize, Serialize};
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::combine;
use crate::soundtrack::{self, Music, MusicChoice, VoiceClip, VoicePiece};
use crate::convert::{self, CompressReport, ExportFormat, ExportReport};
use crate::flow::{self, Mode, Origin, OverlayResult, RecordingStatus};
use crate::hotkeys::{self, HotkeyStatus};
use crate::library::{self, CaptureDoc, Listing};
use crate::quick::{self, QuickState};
use crate::settings::{self, Settings};
use crate::state::{lock, AppState};
use crate::{tray, windows};

type CmdResult<T> = Result<T, String>;

fn checked(state: &AppState, path: &str) -> CmdResult<PathBuf> {
    let path = PathBuf::from(path);
    library::ensure_within(&state.root(), &path)?;
    Ok(path)
}

/// A fresh cancellation flag for this job kind; it replaces the previous job's flag.
fn fresh_cancel(state: &AppState, kind: &str) -> Arc<AtomicBool> {
    let flag = Arc::new(AtomicBool::new(false));
    lock(&state.cancels).insert(kind.to_string(), flag.clone());
    flag
}

/// Asks the running job of this kind ("export", "compress" or "cut") to stop. Work already written
/// stays; the step underway is thrown away.
#[tauri::command]
pub fn cancel_job(state: State<'_, AppState>, kind: String) {
    if let Some(flag) = lock(&state.cancels).get(&kind) {
        flag.store(true, Ordering::SeqCst);
    }
}

/// The target of a raw-body upload, sent percent-encoded in the `x-path` header.
fn header_path(request: &Request<'_>) -> CmdResult<String> {
    let header = request
        .headers()
        .get("x-path")
        .and_then(|v| v.to_str().ok())
        .ok_or("Missing x-path header")?;
    Ok(percent_decode_str(header).decode_utf8().map_err(|e| e.to_string())?.to_string())
}

fn changed(app: &AppHandle) {
    let _ = app.emit("library-changed", ());
}

fn raw_body<'a>(request: &'a Request<'_>) -> CmdResult<&'a [u8]> {
    match request.body() {
        InvokeBody::Raw(bytes) => Ok(bytes),
        InvokeBody::Json(_) => Err("Expected image bytes".into()),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedCaptureDto {
    path: String,
    original_path: String,
    width: u32,
    height: u32,
    ticket: Option<String>,
    doc: CaptureDoc,
    modified_ms: u64,
}

#[tauri::command(async)]
pub fn load_capture(state: State<'_, AppState>, path: String) -> CmdResult<LoadedCaptureDto> {
    let image = checked(&state, &path)?;
    let loaded = library::load(&image)?;
    Ok(LoadedCaptureDto {
        path,
        original_path: loaded.files.original.to_string_lossy().to_string(),
        width: loaded.width,
        height: loaded.height,
        ticket: library::ticket_of(&image),
        doc: loaded.doc,
        modified_ms: loaded.modified_ms,
    })
}

#[tauri::command(async)]
pub fn save_doc(state: State<'_, AppState>, path: String, doc: CaptureDoc) -> CmdResult<()> {
    library::save_doc(&checked(&state, &path)?, &doc)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CaptureSaved {
    path: String,
    modified_ms: u64,
}

/// The editor sends the flattened PNG as the raw request body; the target path is in `x-path`.
/// Emits `capture-saved` so the library updates one card instead of rescanning the disk.
#[tauri::command(async)]
pub fn save_png(app: AppHandle, state: State<'_, AppState>, request: Request<'_>) -> CmdResult<()> {
    let path = header_path(&request)?;
    let image = checked(&state, &path)?;
    library::save_png(&image, raw_body(&request)?)?;
    let modified_ms = fs::metadata(&image)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or_default();
    let _ = app.emit("capture-saved", CaptureSaved { path, modified_ms });
    Ok(())
}

#[tauri::command]
pub fn copy_png(app: AppHandle, request: Request<'_>) -> CmdResult<()> {
    let img = image::load_from_memory_with_format(raw_body(&request)?, image::ImageFormat::Png)
        .map_err(|e| format!("Unreadable image: {e}"))?
        .to_rgba8();
    flow::copy_rgba(&app, &img)
}

#[tauri::command(async)]
pub fn copy_file_image(app: AppHandle, state: State<'_, AppState>, path: String) -> CmdResult<()> {
    let img = image::open(checked(&state, &path)?)
        .map_err(|e| format!("Unreadable image: {e}"))?
        .to_rgba8();
    flow::copy_rgba(&app, &img)
}

/// Several captures cannot share the clipboard as one image, so they go on it as files,
/// like Ctrl+C in Explorer: they paste into a folder, an upload box or a chat.
#[tauri::command(async)]
pub fn copy_files(state: State<'_, AppState>, paths: Vec<String>) -> CmdResult<()> {
    let files = paths
        .iter()
        .map(|p| checked(&state, p).map(|p| p.to_string_lossy().to_string()))
        .collect::<CmdResult<Vec<_>>>()?;
    flow::copy_file_list(&files)
}

#[tauri::command(async)]
pub fn list_library(state: State<'_, AppState>) -> CmdResult<Listing> {
    library::list(&state.root())
}

#[tauri::command(async)]
pub fn create_ticket(app: AppHandle, state: State<'_, AppState>, name: String) -> CmdResult<String> {
    let name = library::create_ticket(&state.root(), &name)?;
    changed(&app);
    Ok(name)
}

#[tauri::command(async)]
pub fn move_item(app: AppHandle, state: State<'_, AppState>, path: String, ticket: Option<String>) -> CmdResult<String> {
    let root = state.root();
    let ticket = ticket.map(|t| library::sanitize_ticket(&t)).filter(|t| !t.is_empty());
    let moved = library::move_item(&root, &checked(&state, &path)?, ticket.as_deref())?;
    changed(&app);
    Ok(moved.to_string_lossy().to_string())
}

#[tauri::command(async)]
pub fn delete_item(app: AppHandle, state: State<'_, AppState>, path: String) -> CmdResult<()> {
    library::delete_item(&checked(&state, &path)?)?;
    changed(&app);
    Ok(())
}

/// Sends a whole ticket folder to the Recycle Bin. New captures fall back to the Inbox if it was the active one.
#[tauri::command(async)]
pub fn delete_ticket(app: AppHandle, state: State<'_, AppState>, name: String) -> CmdResult<()> {
    library::delete_ticket(&state.root(), &name)?;
    let mut next = state.settings();
    if next.active_ticket.as_deref() == Some(name.as_str()) {
        next.active_ticket = None;
        commit_settings(&app, &state, next)?;
    }
    changed(&app);
    Ok(())
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Settings {
    state.settings()
}

#[tauri::command]
pub fn hotkey_status(state: State<'_, AppState>) -> HotkeyStatus {
    lock(&state.hotkey_status).clone()
}

fn commit_settings(app: &AppHandle, state: &AppState, next: Settings) -> CmdResult<Settings> {
    settings::save(&state.settings_path, &next)?;
    *lock(&state.settings) = next.clone();
    tray::update_ticket(app, next.active_ticket.as_deref());
    windows::apply_theme(app, next.theme);
    let _ = app.emit("settings-changed", &next);
    Ok(next)
}

/// Runs on the main thread (sync command), which hotkey registration requires.
#[tauri::command]
pub fn save_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: Settings,
    move_existing: Option<bool>,
) -> CmdResult<Settings> {
    let next = settings.normalized(&state.default_root);
    let prev = state.settings();
    if next.library_root != prev.library_root {
        // The editor holds a path in the old folder and would keep saving there.
        if app.get_webview_window(windows::EDITOR).is_some() {
            return Err("Close the editor before changing the library folder.".into());
        }
        fs::create_dir_all(next.root()).map_err(|e| format!("Could not create the library folder: {e}"))?;
        if move_existing.unwrap_or(false) {
            library::move_library(&prev.root(), &next.root())?;
        }
    }
    if next.launch_at_startup != prev.launch_at_startup {
        crate::autostart::set(&app, next.launch_at_startup)
            .map_err(|e| format!("Could not change the startup setting: {e}"))?;
    }
    let hotkeys_changed = next.hotkey_region != prev.hotkey_region
        || next.hotkey_fullscreen != prev.hotkey_fullscreen
        || next.hotkey_record != prev.hotkey_record
        || next.hotkey_region_copy != prev.hotkey_region_copy
        || next.hotkey_record_fullscreen != prev.hotkey_record_fullscreen
        || next.hotkey_pause != prev.hotkey_pause;
    let saved = commit_settings(&app, &state, next)?;
    if hotkeys_changed {
        hotkeys::apply(&app);
    }
    if saved.take_over_win_shift_s != prev.take_over_win_shift_s {
        crate::snip_key::set(&app, saved.take_over_win_shift_s);
    }
    if saved.library_root != prev.library_root {
        changed(&app);
    }
    if !saved.quick_panel {
        quick::hide(&app);
    }
    Ok(saved)
}

/// Sync, so it runs on the main thread like every other hotkey registration.
#[tauri::command]
pub fn set_hotkeys_paused(app: AppHandle, paused: bool) {
    if paused {
        hotkeys::pause(&app);
    } else {
        hotkeys::apply(&app);
    }
}

#[tauri::command]
pub fn set_active_ticket(app: AppHandle, state: State<'_, AppState>, ticket: Option<String>) -> CmdResult<()> {
    let ticket = ticket.map(|t| library::sanitize_ticket(&t)).filter(|t| !t.is_empty());
    if let Some(t) = &ticket {
        library::create_ticket(&state.root(), t)?;
    }
    let mut next = state.settings();
    next.active_ticket = ticket;
    commit_settings(&app, &state, next)?;
    Ok(())
}

/// "Don't ask again" in the delete confirmation, and its switch in Settings.
#[tauri::command]
pub fn set_confirm_delete(app: AppHandle, state: State<'_, AppState>, on: bool) -> CmdResult<()> {
    let mut next = state.settings();
    next.confirm_delete = on;
    commit_settings(&app, &state, next)?;
    Ok(())
}

#[tauri::command]
pub fn start_capture(app: AppHandle, kind: String, from: Option<String>) -> CmdResult<()> {
    let mode = match kind.as_str() {
        "region" => Mode::Region,
        "region-copy" => Mode::RegionCopy,
        "fullscreen" => Mode::Fullscreen,
        "record-region" => Mode::RecordRegion,
        "record-fullscreen" => Mode::RecordFullscreen,
        other => return Err(format!("Unknown capture kind {other}")),
    };
    // The quick panel stays where it is: it is kept out of captures, and the overlay covers it.
    let origin = if from.as_deref() == Some("quick") { Origin::Quick } else { Origin::Library };
    flow::begin_capture(&app, mode, origin);
    Ok(())
}

/// Writes copies of the captures in another format into the library's exports folder, by ticket.
#[tauri::command(async)]
pub fn export_images(app: AppHandle, state: State<'_, AppState>, paths: Vec<String>, format: String) -> CmdResult<ExportReport> {
    let format = ExportFormat::parse(&format)?;
    let images = paths.iter().map(|p| checked(&state, p)).collect::<CmdResult<Vec<_>>>()?;
    let root = state.root();
    let quality = state.settings().export_quality;
    // "export-progress" carries the whole percent done, sent each time it goes up.
    let sent = AtomicU8::new(0);
    let cancel = fresh_cancel(&state, "export");
    let report = convert::export_with_progress(
        &convert::locate_ffmpeg()?,
        &images,
        format,
        quality,
        |image| library::export_dir_for(&root, image),
        |share| {
            let percent = (share * 100.0).floor().clamp(0.0, 100.0) as u8;
            if sent.fetch_max(percent, Ordering::SeqCst) < percent {
                let _ = app.emit("export-progress", percent);
            }
        },
        &cancel,
    );
    changed(&app);
    Ok(report)
}

#[derive(Clone, Serialize)]
struct Renamed {
    from: String,
    to: String,
}

/// Renames a capture (with its original and JSON) or a file of the exports folder. Returns the new path.
/// "capture-renamed" lets an editor or player showing the file follow it to its new name.
#[tauri::command(async)]
pub fn rename_item(app: AppHandle, state: State<'_, AppState>, path: String, name: String) -> CmdResult<String> {
    let file = checked(&state, &path)?;
    let exports = state.root().join(library::EXPORTS_DIR);
    let renamed = if library::ensure_within(&exports, &file).is_ok() {
        library::rename_export(&file, &name)?
    } else {
        library::rename_capture(&file, &name)?
    };
    let to = renamed.to_string_lossy().to_string();
    if to != path {
        let _ = app.emit("capture-renamed", Renamed { from: path, to: to.clone() });
        changed(&app);
    }
    Ok(to)
}

#[tauri::command(async)]
pub fn list_exports(state: State<'_, AppState>) -> Vec<library::ExportItem> {
    library::list_exports(&state.root())
}

/// Shrinks the captures in place without changing a single pixel.
#[tauri::command(async)]
pub fn compress_images(state: State<'_, AppState>, paths: Vec<String>) -> CmdResult<CompressReport> {
    let images = paths.iter().map(|p| checked(&state, p)).collect::<CmdResult<Vec<_>>>()?;
    let cancel = fresh_cancel(&state, "compress");
    Ok(convert::compress(&convert::locate_ffmpeg()?, &images, &cancel))
}

#[tauri::command]
pub fn show_library(app: AppHandle) {
    windows::show_library(&app);
}

/// The editor or player page has drawn its content: show its window (they open hidden to avoid a blank flash).
#[tauri::command]
pub fn window_ready(window: tauri::WebviewWindow) {
    windows::reveal(window.app_handle(), window.label());
}

/// Async so the new window is not created on the main thread while it waits for this command.
#[tauri::command]
pub async fn open_editor(app: AppHandle, path: String) -> CmdResult<()> {
    let file = checked(&app.state::<AppState>(), &path)?;
    if library::is_video(&file) {
        windows::open_video(&app, &file).map_err(|e| e.to_string())?;
    } else {
        windows::open_editor(&app, Path::new(&file)).map_err(|e| e.to_string())?;
    }
    quick::viewer_opened(&app);
    Ok(())
}

#[tauri::command]
pub fn quick_state(app: AppHandle) -> QuickState {
    quick::state(&app)
}

#[tauri::command]
pub fn hide_quick(app: AppHandle) {
    quick::hide(&app);
}

/// The quick panel's Combine dialog opened (`true`) or closed: the panel grows to make room, then shrinks back.
#[tauri::command]
pub fn set_quick_wide(app: AppHandle, wide: bool) {
    quick::set_wide(&app, wide);
}

#[tauri::command]
pub fn stop_recording(app: AppHandle) {
    flow::stop_recording(&app);
}

/// The quick panel's page has drawn showing `seq`; a hidden panel waits for this before it shows.
#[tauri::command]
pub fn quick_ready(seq: u64) {
    crate::quick::ready(seq);
}

#[tauri::command]
pub fn pause_recording(app: AppHandle) {
    flow::pause_recording(&app);
}

#[tauri::command]
pub fn resume_recording(app: AppHandle) {
    flow::resume_recording(&app);
}

/// `source` is "microphone" or "system".
#[tauri::command(async)]
pub fn set_recording_source(app: AppHandle, source: String, on: bool) -> CmdResult<()> {
    let source = match source.as_str() {
        "microphone" => crate::audio::Source::Microphone,
        "system" => crate::audio::Source::System,
        other => return Err(format!("Unknown sound source “{other}”")),
    };
    flow::set_recording_source(&app, source, on)
}

/// Where a recording was paused: (where in the video, how long), in ms, from its description tag.
#[tauri::command(async)]
pub fn video_pauses(state: State<'_, AppState>, path: String) -> CmdResult<Vec<(u64, u64)>> {
    let video = checked(&state, &path)?;
    let ffmpeg = convert::locate_ffmpeg()?;
    Ok(convert::probe_tag(&ffmpeg, &video, "description").map(|d| crate::record::parse_pause_note(&d)).unwrap_or_default())
}

#[tauri::command]
pub fn cancel_countdown(state: State<'_, AppState>) {
    state.countdown_cancelled.store(true, std::sync::atomic::Ordering::SeqCst);
}

#[tauri::command]
pub fn skip_countdown(state: State<'_, AppState>) {
    state.countdown_skipped.store(true, std::sync::atomic::Ordering::SeqCst);
}

#[tauri::command]
pub fn recording_status(app: AppHandle) -> RecordingStatus {
    flow::recording_status(&app)
}

#[tauri::command(async)]
pub fn list_microphones() -> Vec<String> {
    crate::audio::microphones()
}

/// Saves the kept parts of a recording, joined, as a new video next to it; the original is kept.
/// `keep` holds [start, end) pairs in milliseconds; `sound` false leaves the sound out of the copy.
/// "cut-progress" carries the whole percent done.
#[tauri::command(async)]
pub fn cut_video(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    keep: Vec<(u64, u64)>,
    sound: Option<bool>,
    voices: Option<Vec<VoicePiece>>,
    music: Option<MusicChoice>,
) -> CmdResult<String> {
    let video = checked(&state, &path)?;
    if !library::is_video(&video) {
        return Err("Only recordings can be cut".into());
    }
    // The page names the voice-overs and the music by id; only files registered here are mixed in.
    let added = {
        let sounds = lock(&state.sounds);
        let voices = voices
            .unwrap_or_default()
            .into_iter()
            .map(|p| sounds.voice(p.id).map(|f| (f.to_path_buf(), p)).ok_or("A voice-over is no longer there; record it again"))
            .collect::<Result<Vec<_>, _>>()?;
        let music = match music {
            Some(m) => Some((
                sounds.music(m.id).ok_or("The music file is no longer there; add it again")?.to_path_buf(),
                m.volume.clamp(0.0, 2.0),
            )),
            None => None,
        };
        convert::AddedSound { voices, music }
    };
    let ffmpeg = convert::locate_ffmpeg()?;
    let n = state.next_session.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let tmp = std::env::temp_dir().join(format!("mscreen-trim-{}-{n}.mp4", std::process::id()));
    let cancel = fresh_cancel(&state, "cut");
    let sent = AtomicU8::new(0);
    let on_share = |share: f64| {
        let percent = (share * 100.0).floor().clamp(0.0, 100.0) as u8;
        if sent.fetch_max(percent, Ordering::SeqCst) < percent {
            let _ = app.emit("cut-progress", percent);
        }
    };
    convert::keep_segments(&ffmpeg, &video, &keep, sound.unwrap_or(true), &added, &tmp, &on_share, &cancel)?;
    let kept: u64 = convert::normalize_segments(&keep).iter().map(|(a, b)| b - a).sum();
    let duration = convert::probe_duration_ms(&ffmpeg, &tmp).unwrap_or(kept);
    let saved = library::add_video_variant(&video, &tmp, "edit", duration);
    let _ = fs::remove_file(&tmp);
    let saved = saved?;
    changed(&app);
    Ok(saved.to_string_lossy().to_string())
}

/// Starts recording a voice-over from the microphone chosen in Settings; returns its id once listening.
#[tauri::command(async)]
pub fn start_voiceover(state: State<'_, AppState>) -> CmdResult<u64> {
    let microphone = state.settings().microphone_name;
    lock(&state.sounds).start_voice(microphone)
}

/// Stops the voice-over `id` and keeps it for the player to play and mix in.
#[tauri::command(async)]
pub fn stop_voiceover(state: State<'_, AppState>, id: u64) -> CmdResult<VoiceClip> {
    let recorder = lock(&state.sounds).take_recording(id).ok_or("This voice-over is not being recorded")?;
    let (wav, clip) = soundtrack::finish_voice(&convert::locate_ffmpeg()?, id, recorder)?;
    lock(&state.sounds).add_voice(id, wav);
    Ok(clip)
}

/// Asks for a music file; None when the user closed the dialog.
#[tauri::command(async)]
pub fn pick_music(app: AppHandle, state: State<'_, AppState>) -> CmdResult<Option<Music>> {
    use tauri_plugin_dialog::DialogExt;
    let picked = app
        .dialog()
        .file()
        .set_title("Add music to the recording")
        .add_filter("Music", &["mp3", "m4a", "aac", "wav", "ogg", "opus", "flac", "wma"])
        .blocking_pick_file();
    let Some(path) = picked.and_then(|p| p.into_path().ok()) else { return Ok(None) };
    let ffmpeg = convert::locate_ffmpeg()?;
    if !convert::has_audio(&ffmpeg, &path) {
        return Err(format!("{} has no sound mscreen can read", path.display()));
    }
    let duration_ms = convert::probe_duration_ms(&ffmpeg, &path)?;
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let id = lock(&state.sounds).add_music(path);
    Ok(Some(Music { id, name, duration_ms }))
}

/// Whether a recording has sound, so the player offers to leave it out of the saved copy.
#[tauri::command(async)]
pub fn video_has_sound(state: State<'_, AppState>, path: String) -> CmdResult<bool> {
    let video = checked(&state, &path)?;
    Ok(convert::has_audio(&convert::locate_ffmpeg()?, &video))
}

/// What the overlay draws, read by its page when it loads; later changes come as `overlay-session` events.
#[tauri::command]
pub fn overlay_session(app: AppHandle, window: tauri::WebviewWindow) -> Option<flow::OverlaySession> {
    if window.label() == windows::OVERLAY {
        windows::overlay_page_loaded(&app);
    }
    flow::overlay_session(&app)
}

/// The scrollable area of a window under a point, for the overlay to offer scrolling capture.
/// UI Automation can take a moment on a big page: off the main thread.
#[tauri::command(async)]
pub fn scroll_target(window: u32, x: i32, y: i32) -> Option<crate::scroll::Target> {
    crate::scroll::target_at(window as isize, x, y)
}

#[tauri::command]
pub fn start_scroll_capture(app: AppHandle, request: flow::ScrollRequest) {
    flow::start_scroll_capture(&app, request);
}

#[tauri::command]
pub async fn overlay_finish(app: AppHandle, result: Option<OverlayResult>) {
    flow::finish_overlay(&app, result);
}

/// The messages waiting for a window to show them; they are handed out once.
#[tauri::command]
pub fn take_notices(state: State<'_, AppState>) -> Vec<String> {
    std::mem::take(&mut *lock(&state.notices))
}

/// Drags captures or exported files out of the app, as Explorer does, into a browser's upload box,
/// a chat or a folder. Called from the page's dragstart, while the mouse button is still down.
#[tauri::command]
pub fn start_drag(app: AppHandle, state: State<'_, AppState>, window: tauri::WebviewWindow, paths: Vec<String>) -> CmdResult<()> {
    let files = paths.iter().map(|p| checked(&state, p)).collect::<CmdResult<Vec<_>>>()?;
    if files.is_empty() {
        return Ok(());
    }
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    let label = window.label().to_string();
    let done = app.clone();
    app.run_on_main_thread(move || {
        if let Err(e) = crate::dragout::drag_files(hwnd, &files) {
            eprintln!("mscreen: drag failed: {e}");
        }
        // The drag blocks until the drop: the quick panel holds its timer until then.
        let _ = done.emit_to(label.as_str(), "drag-ended", ());
    })
    .map_err(|e| e.to_string())
}

/// Width and height of each picture, read from its header only, for laying out a combination.
#[tauri::command(async)]
pub fn image_sizes(state: State<'_, AppState>, paths: Vec<String>) -> CmdResult<Vec<(u32, u32)>> {
    paths
        .iter()
        .map(|p| {
            let file = checked(&state, p)?;
            image::image_dimensions(&file).map_err(|e| format!("Could not read {}: {e}", file.display()))
        })
        .collect()
}

/// Screenshots to put together, and where: the library works out the layout, so the picture is exactly the preview.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CombineRequest {
    paths: Vec<String>,
    /// Top-left corner of each screenshot, in the order of `paths`.
    positions: Vec<(u32, u32)>,
    /// Width and height each screenshot is drawn at: its own, or larger when the user asked them to fit.
    sizes: Vec<(u32, u32)>,
    width: u32,
    height: u32,
    /// RGBA of the space around and between the screenshots.
    background: [u8; 4],
    /// The ticket folder the new screenshot goes into; `None` for the Inbox.
    ticket: Option<String>,
    /// What its card says until it is renamed.
    title: Option<String>,
}

/// Puts screenshots together into a new one, saved in `request.ticket`; the screenshots used are left as they were.
#[tauri::command(async)]
pub fn combine_images(app: AppHandle, state: State<'_, AppState>, request: CombineRequest) -> CmdResult<String> {
    let files = request.paths.iter().map(|p| checked(&state, p)).collect::<CmdResult<Vec<_>>>()?;
    if files.iter().any(|f| library::is_video(f)) {
        return Err("Only screenshots can be combined, not recordings".into());
    }
    let images = files
        .iter()
        .map(|f| image::open(f).map(|i| i.to_rgba8()).map_err(|e| format!("Could not read {}: {e}", f.display())))
        .collect::<CmdResult<Vec<_>>>()?;
    let picture =
        combine::compose(&images, &request.positions, &request.sizes, request.width, request.height, request.background)?;
    let ticket = request.ticket.map(|t| library::sanitize_ticket(&t)).filter(|t| !t.is_empty());
    let sources: Vec<String> =
        files.iter().map(|f| f.file_stem().unwrap_or_default().to_string_lossy().to_string()).collect();
    let path = library::create_combined(&state.root(), ticket.as_deref(), &picture, request.title, &sources, crate::clock::now())?;
    changed(&app);
    Ok(path.to_string_lossy().to_string())
}
