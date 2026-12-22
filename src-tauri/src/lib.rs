mod audio;
mod clicks;
mod autostart;
mod capture;
mod clock;
mod combine;
mod commands;
mod convert;
mod dragout;
mod flow;
mod hotkeys;
mod snip_key;
mod soundtrack;
mod stitch;
mod jobs;
mod library;
mod pngtext;
mod protocol;
mod quick;
mod record;
mod scroll;
mod settings;
mod state;
mod tray;
mod window_state;
mod windows;

use tauri::{Manager, RunEvent, WindowEvent};
use tauri_plugin_autostart::MacosLauncher;

use crate::state::AppState;

/// Passed by the autostart entry so the app starts in the tray without opening the library.
pub(crate) const MINIMIZED_ARG: &str = "--minimized";
/// Thumbnails not shown for this long are deleted at startup.
const THUMBNAIL_MAX_AGE: std::time::Duration = std::time::Duration::from_secs(30 * 24 * 60 * 60);

pub fn run() {
    if std::env::args().nth(1).as_deref() == Some(snip_key::KEY_HOOK_ARG) {
        snip_key::helper();
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| windows::show_library(app)))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec![MINIMIZED_ARG])))
        .plugin(tauri_plugin_global_shortcut::Builder::new().with_handler(hotkeys::on_shortcut).build())
        .register_asynchronous_uri_scheme_protocol("mscreen", protocol::handle)
        .setup(|app| {
            let handle = app.handle().clone();
            let paths = app.path();
            let default_root = paths.picture_dir()?.join("mscreen");
            let settings_path = paths.app_config_dir()?.join("settings.json");
            let window_state_path = paths.app_config_dir()?.join("window-state.json");
            let thumbs_dir = paths.app_local_data_dir()?.join("thumbs");

            let settings = settings::load(&settings_path, &default_root);
            std::fs::create_dir_all(settings.root())?;
            if !settings_path.exists() {
                settings::save(&settings_path, &settings)?;
            }
            let cache = thumbs_dir.clone();
            std::thread::spawn(move || {
                library::prune_thumbnails(&cache, THUMBNAIL_MAX_AGE, std::time::SystemTime::now());
                soundtrack::remove_stale();
            });
            // Originals used to sit inside the ticket folders, where sharing a folder handed them out.
            let moved = library::migrate_originals(&settings.root());
            if moved > 0 {
                eprintln!("mscreen: moved {moved} originals out of the ticket folders");
            }
            let theme = settings.theme;
            let launch_at_startup = settings.launch_at_startup;
            let take_over_win_shift_s = settings.take_over_win_shift_s;
            let show_capture_hint = !settings.seen_capture_hint;
            let strip_window_tags = !settings.window_tags_stripped;
            let capture_key = settings.hotkey_region.replace("PrintScreen", "PrtScn");
            app.manage(AppState::new(settings, settings_path, default_root, thumbs_dir, window_state_path));
            windows::apply_theme(&handle, theme);
            autostart::sync(&handle, launch_at_startup);

            tray::create(&handle)?;
            // Built and loaded now, so the first capture does not wait for a WebView2 to start.
            let overlay = handle.clone();
            std::thread::spawn(move || {
                if let Err(e) = windows::ensure_overlay(&overlay) {
                    eprintln!("mscreen: could not prepare the capture overlay: {e}");
                }
            });
            hotkeys::apply(&handle);
            snip_key::set(&handle, take_over_win_shift_s);
            let recover = handle.clone();
            std::thread::spawn(move || flow::recover_recordings(&recover));
            // The first launch says how to start; after that the hint never comes back.
            if show_capture_hint {
                flow::notify(&handle, &format!("Press {capture_key} to capture an area · Right-click the tray icon for settings"));
                let state = handle.state::<AppState>();
                let mut next = state.settings();
                next.seen_capture_hint = true;
                if settings::save(&state.settings_path, &next).is_ok() {
                    *state::lock(&state.settings) = next;
                }
            }
            // Older versions wrote the source window title into every PNG; scrub them once.
            if strip_window_tags {
                let h = handle.clone();
                std::thread::spawn(move || {
                    let state = h.state::<AppState>();
                    let n = library::strip_window_tags(&state.root());
                    if n > 0 {
                        eprintln!("mscreen: removed source-window names from {n} PNGs");
                    }
                    let mut next = state.settings();
                    next.window_tags_stripped = true;
                    if settings::save(&state.settings_path, &next).is_ok() {
                        *state::lock(&state.settings) = next;
                    }
                });
            }
            if !std::env::args().any(|a| a == MINIMIZED_ARG) {
                windows::show_library(&handle);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::Resized(_) = event {
                windows::remember_maximized(window);
            }
            // A capture started from the library hid it; closing the editor or player it opened brings it back.
            let label = window.label();
            if (label == windows::EDITOR || label == windows::PLAYER) && matches!(event, WindowEvent::Destroyed) {
                let app = window.app_handle();
                let other = if label == windows::EDITOR { windows::PLAYER } else { windows::EDITOR };
                let state = app.state::<AppState>();
                if app.get_webview_window(other).is_none() {
                    if state.library_after_viewer.swap(false, std::sync::atomic::Ordering::SeqCst) {
                        windows::show_library(app);
                    }
                    quick::viewer_closed(app);
                }
            }
            // Alt+F4 on the capture overlay cancels the capture; the window stays for the next one.
            if window.label() == windows::OVERLAY {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    flow::finish_overlay(window.app_handle(), None);
                }
            }
            // Alt+F4 on the quick panel hides it; the next capture opens it again at once.
            if window.label() == quick::QUICK {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    quick::hide(window.app_handle());
                }
            }
            // Closing the library keeps mscreen running in the tray; Quit is in the tray menu.
            if window.label() == windows::LIBRARY {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::load_capture,
            commands::save_doc,
            commands::save_png,
            commands::copy_png,
            commands::copy_file_image,
            commands::copy_files,
            commands::list_library,
            commands::create_ticket,
            commands::move_item,
            commands::delete_item,
            commands::rename_item,
            commands::delete_ticket,
            commands::get_settings,
            commands::hotkey_status,
            commands::save_settings,
            commands::set_hotkeys_paused,
            commands::set_active_ticket,
            commands::set_confirm_delete,
            commands::start_capture,
            commands::open_editor,
            commands::show_library,
            commands::window_ready,
            commands::export_images,
            commands::list_exports,
            commands::stop_recording,
            commands::quick_ready,
            commands::pause_recording,
            commands::resume_recording,
            commands::set_recording_source,
            commands::video_pauses,
            commands::cancel_countdown,
            commands::skip_countdown,
            commands::recording_status,
            commands::list_microphones,
            commands::cut_video,
            commands::video_has_sound,
            commands::start_voiceover,
            commands::stop_voiceover,
            commands::pick_music,
            commands::compress_images,
            commands::image_sizes,
            commands::combine_images,
            commands::cancel_job,
            commands::overlay_session,
            commands::scroll_target,
            commands::start_scroll_capture,
            commands::overlay_finish,
            commands::take_notices,
            commands::start_drag,
            commands::quick_state,
            commands::hide_quick,
            commands::set_quick_wide,
        ])
        .build(tauri::generate_context!())
        .expect("error while building mscreen")
        .run(|_app, event| {
            if let RunEvent::ExitRequested { api, code: None, .. } = event {
                api.prevent_exit();
            }
        });
}
