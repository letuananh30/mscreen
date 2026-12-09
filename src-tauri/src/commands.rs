//! Commands called from the UI through `invoke`. Every path the UI sends is checked against the library root.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU8, Ordering};

use percent_encoding::percent_decode_str;
use serde::Serialize;
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_autostart::ManagerExt;

use crate::boards::{self, BoardItem};
use crate::capture::LocalWindow;
use crate::convert::{self, CompressReport, ExportFormat, ExportReport};
use crate::flow::{self, Mode, Origin, OverlayResult, RecordingStatus};
use crate::hotkeys::{self, HotkeyStatus};
use crate::library::{self, CaptureDoc, Listing};
use crate::settings::{self, Settings};
use crate::state::{lock, AppState};
use crate::{tray, windows};

type CmdResult<T> = Result<T, String>;

fn checked(state: &AppState, path: &str) -> CmdResult<PathBuf> {
    let path = PathBuf::from(path);
    library::ensure_within(&state.root(), &path)?;
    Ok(path)
}

/// A board the UI names: a `.excalidraw` file in the library's boards folder.
fn checked_board(state: &AppState, path: &str) -> CmdResult<PathBuf> {
    let board = checked(state, path)?;
    if !in_boards(state, &board) || !boards::is_board(&board) {
        return Err(format!("{} is not a board", board.display()));
    }
    Ok(board)
}

fn in_boards(state: &AppState, path: &Path) -> bool {
    library::ensure_within(&boards::dir(&state.root()), path).is_ok()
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
    #[cfg(windows)]
    {
        use clipboard_win::{options::DoClear, raw, Clipboard};
        let _open = Clipboard::new_attempts(10).map_err(|e| format!("The clipboard is busy: {e}"))?;
        raw::set_file_list_with(&files, DoClear).map_err(|e| format!("Could not copy the files: {e}"))
    }
    #[cfg(not(windows))]
    {
        let _ = files;
        Err("Copying several files is only supported on Windows".into())
    }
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
    let file = checked(&state, &path)?;
    if in_boards(&state, &file) {
        boards::delete(&file)?;
    } else {
        library::delete_item(&file)?;
    }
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
        let autolaunch = app.autolaunch();
        let result = if next.launch_at_startup { autolaunch.enable() } else { autolaunch.disable() };
        result.map_err(|e| format!("Could not change the startup setting: {e}"))?;
    }
    let hotkeys_changed = next.hotkey_region != prev.hotkey_region
        || next.hotkey_fullscreen != prev.hotkey_fullscreen
        || next.hotkey_record != prev.hotkey_record
        || next.hotkey_region_copy != prev.hotkey_region_copy;
    let saved = commit_settings(&app, &state, next)?;
    if hotkeys_changed {
        hotkeys::apply(&app);
    }
    if saved.library_root != prev.library_root {
        changed(&app);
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
pub fn start_capture(app: AppHandle, kind: String) -> CmdResult<()> {
    let mode = match kind.as_str() {
        "region" => Mode::Region,
        "region-copy" => Mode::RegionCopy,
        "fullscreen" => Mode::Fullscreen,
        "record-region" => Mode::RecordRegion,
        "record-fullscreen" => Mode::RecordFullscreen,
        other => return Err(format!("Unknown capture kind {other}")),
    };
    flow::begin_capture(&app, mode, Origin::Library);
    Ok(())
}

/// Writes copies of the captures in another format into the library's exports folder, by ticket.
#[tauri::command(async)]
pub fn export_images(app: AppHandle, state: State<'_, AppState>, paths: Vec<String>, format: String) -> CmdResult<ExportReport> {
    let mut format = ExportFormat::parse(&format)?;
    if let ExportFormat::Mp4Fit(_) = format {
        let mb = state.settings().attachment_limit_mb;
        if mb == 0 {
            return Err("Set the attachment limit in Settings first".into());
        }
        format = ExportFormat::Mp4Fit(u64::from(mb) * 1024 * 1024);
    }
    let images = paths.iter().map(|p| checked(&state, p)).collect::<CmdResult<Vec<_>>>()?;
    let root = state.root();
    let quality = state.settings().export_quality;
    // "export-progress" carries the whole percent done, sent each time it goes up.
    let sent = AtomicU8::new(0);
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
    } else if in_boards(&state, &file) {
        boards::rename(&file, &name)?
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

#[tauri::command(async)]
pub fn list_boards(state: State<'_, AppState>) -> Vec<BoardItem> {
    boards::list(&state.root())
}

/// Creates an empty board; a blank name gives "Untitled board". Returns its path.
#[tauri::command(async)]
pub fn create_board(app: AppHandle, state: State<'_, AppState>, name: String) -> CmdResult<String> {
    let board = boards::create(&state.root(), &name)?;
    changed(&app);
    Ok(board.to_string_lossy().to_string())
}

/// The board's scene as the JSON text stored on disk.
#[tauri::command(async)]
pub fn load_board(state: State<'_, AppState>, path: String) -> CmdResult<String> {
    boards::load(&checked_board(&state, &path)?)
}

/// The board window sends the scene JSON as the raw request body; the board's path is in `x-path`.
#[tauri::command(async)]
pub fn save_board(state: State<'_, AppState>, request: Request<'_>) -> CmdResult<()> {
    let board = checked_board(&state, &header_path(&request)?)?;
    boards::save(&board, raw_body(&request)?)
}

/// The picture of the board as a PNG body, or an empty body when nothing is drawn. Emits `board-saved`
/// so the library refreshes its board cards without rescanning the captures.
#[tauri::command(async)]
pub fn save_board_preview(app: AppHandle, state: State<'_, AppState>, request: Request<'_>) -> CmdResult<()> {
    let path = header_path(&request)?;
    let board = checked_board(&state, &path)?;
    let png = raw_body(&request)?;
    boards::save_preview(&board, (!png.is_empty()).then_some(png))?;
    let _ = app.emit("board-saved", path);
    Ok(())
}

/// Shrinks the captures in place without changing a single pixel.
#[tauri::command(async)]
pub fn compress_images(state: State<'_, AppState>, paths: Vec<String>) -> CmdResult<CompressReport> {
    let images = paths.iter().map(|p| checked(&state, p)).collect::<CmdResult<Vec<_>>>()?;
    Ok(convert::compress(&convert::locate_ffmpeg()?, &images))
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
        return windows::open_video(&app, &file).map_err(|e| e.to_string());
    }
    if boards::is_board(&file) {
        return windows::open_board(&app, &file).map_err(|e| e.to_string());
    }
    windows::open_editor(&app, Path::new(&file)).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn stop_recording(app: AppHandle) {
    flow::stop_recording(&app);
}

#[tauri::command]
pub fn cancel_countdown(state: State<'_, AppState>) {
    state.countdown_cancelled.store(true, std::sync::atomic::Ordering::SeqCst);
}

#[tauri::command]
pub fn cancel_recording(app: AppHandle) {
    flow::cancel_recording(&app);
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
/// `keep` holds [start, end) pairs in milliseconds.
#[tauri::command(async)]
pub fn cut_video(app: AppHandle, state: State<'_, AppState>, path: String, keep: Vec<(u64, u64)>) -> CmdResult<String> {
    let video = checked(&state, &path)?;
    if !library::is_video(&video) {
        return Err("Only recordings can be cut".into());
    }
    let ffmpeg = convert::locate_ffmpeg()?;
    let n = state.next_session.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let tmp = std::env::temp_dir().join(format!("mscreen-trim-{}-{n}.mp4", std::process::id()));
    convert::keep_segments(&ffmpeg, &video, &keep, &tmp)?;
    let kept: u64 = convert::normalize_segments(&keep).iter().map(|(a, b)| b - a).sum();
    let duration = convert::probe_duration_ms(&ffmpeg, &tmp).unwrap_or(kept);
    let saved = library::add_video_variant(&video, &tmp, "edit", duration);
    let _ = fs::remove_file(&tmp);
    let saved = saved?;
    changed(&app);
    Ok(saved.to_string_lossy().to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayInfoDto {
    monitor: usize,
    capture_id: u64,
    width: u32,
    height: u32,
    scale_factor: f32,
    focused: bool,
    windows: Vec<LocalWindow>,
    /// Picking an area to record rather than to capture.
    record: bool,
    /// The area goes straight to the clipboard.
    copy_only: bool,
    /// Where the capture will be saved; None is the Inbox.
    ticket: Option<String>,
}

#[tauri::command]
pub fn overlay_info(state: State<'_, AppState>, monitor: usize) -> CmdResult<OverlayInfoDto> {
    let session = lock(&state.session).clone().ok_or("No capture in progress")?;
    let frame = session.frames.get(monitor).ok_or("No such monitor")?;
    Ok(OverlayInfoDto {
        monitor,
        capture_id: session.id,
        width: frame.image.width(),
        height: frame.image.height(),
        scale_factor: frame.scale_factor,
        focused: monitor == session.focus_monitor,
        windows: session.local_windows(monitor),
        record: session.record,
        copy_only: session.copy_only,
        ticket: state.settings().active_ticket,
    })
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
    app.run_on_main_thread(move || {
        if let Err(e) = crate::dragout::drag_files(hwnd, &files) {
            eprintln!("mscreen: drag failed: {e}");
        }
    })
    .map_err(|e| e.to_string())
}
