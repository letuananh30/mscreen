use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::{Arc, Mutex, MutexGuard};

use tauri::menu::MenuItem;
use tauri::Wry;

use crate::capture::Session;
use crate::flow::{ActiveRecording, OverlaySession};
use crate::hotkeys::{HotkeyStatus, Registered};
use crate::quick::QuickState;
use crate::settings::Settings;
use crate::window_state::WindowState;

/// A poisoned lock only means another thread panicked mid-update; the data is still usable here.
pub fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

pub struct AppState {
    pub settings: Mutex<Settings>,
    pub settings_path: PathBuf,
    pub default_root: PathBuf,
    pub thumbs_dir: PathBuf,
    pub window_state: Mutex<WindowState>,
    pub window_state_path: PathBuf,
    pub session: Mutex<Option<Arc<Session>>>,
    pub hotkeys: Mutex<Registered>,
    pub hotkey_status: Mutex<HotkeyStatus>,
    pub tray_ticket: Mutex<Option<MenuItem<Wry>>>,
    pub tray_stop: Mutex<Option<MenuItem<Wry>>>,
    pub recording: Mutex<Option<ActiveRecording>>,
    pub capturing: AtomicBool,
    /// Set by Esc on the countdown before a recording.
    pub countdown_cancelled: AtomicBool,
    /// Set by Start now on the countdown, or the record hotkey pressed during it: recording starts at once.
    pub countdown_skipped: AtomicBool,
    /// The countdown is on screen.
    pub countdown_active: AtomicBool,
    /// A pause or a resume of the recording is under way; Stop waits for it, so no segment is lost.
    pub recording_busy: AtomicBool,
    pub next_session: AtomicU64,
    /// Messages for the user that need no answer (a recording saved without sound, one recovered after
    /// a crash). The next visible window shows them as toasts instead of a blocking dialog.
    pub notices: Mutex<Vec<String>>,
    /// The library was hidden for a capture that then opened the editor or the player: closing that
    /// window brings the library back, as if the capture had happened on top of it.
    pub library_after_viewer: AtomicBool,
    /// One cancellation flag per long job kind ("export", "compress", "cut"); a new job replaces it.
    pub cancels: Mutex<std::collections::HashMap<String, Arc<AtomicBool>>>,
    /// What the quick panel shows.
    pub quick: Mutex<QuickState>,
    /// What the capture overlay draws; None when no capture is in progress.
    pub overlay: Mutex<Option<OverlaySession>>,
    /// Esc was pressed on the overlay before the screens were grabbed.
    pub overlay_cancelled: AtomicBool,
    /// The overlay's page has loaded and asked for its session; until then the window is not usable.
    pub overlay_page_ready: AtomicBool,
    /// A scrolling capture is under way, and whether the user asked it to stop (keeping what it has).
    pub scrolling: AtomicBool,
    pub scroll_stop: AtomicBool,
    /// Voice-overs and music picked in the player, for its edited copies.
    pub sounds: Mutex<crate::soundtrack::Sounds>,
}

impl AppState {
    pub fn new(
        settings: Settings,
        settings_path: PathBuf,
        default_root: PathBuf,
        thumbs_dir: PathBuf,
        window_state_path: PathBuf,
    ) -> Self {
        Self {
            settings: Mutex::new(settings),
            settings_path,
            default_root,
            thumbs_dir,
            window_state: Mutex::new(crate::window_state::load(&window_state_path)),
            window_state_path,
            session: Mutex::new(None),
            hotkeys: Mutex::new(Registered::default()),
            hotkey_status: Mutex::new(HotkeyStatus::default()),
            tray_ticket: Mutex::new(None),
            tray_stop: Mutex::new(None),
            recording: Mutex::new(None),
            capturing: AtomicBool::new(false),
            countdown_cancelled: AtomicBool::new(false),
            countdown_skipped: AtomicBool::new(false),
            countdown_active: AtomicBool::new(false),
            recording_busy: AtomicBool::new(false),
            next_session: AtomicU64::new(1),
            notices: Mutex::new(Vec::new()),
            library_after_viewer: AtomicBool::new(false),
            cancels: Mutex::new(std::collections::HashMap::new()),
            quick: Mutex::new(QuickState::default()),
            overlay: Mutex::new(None),
            overlay_cancelled: AtomicBool::new(false),
            overlay_page_ready: AtomicBool::new(false),
            scrolling: AtomicBool::new(false),
            scroll_stop: AtomicBool::new(false),
            sounds: Mutex::new(crate::soundtrack::Sounds::default()),
        }
    }

    pub fn settings(&self) -> Settings {
        lock(&self.settings).clone()
    }

    pub fn root(&self) -> PathBuf {
        lock(&self.settings).root()
    }
}
