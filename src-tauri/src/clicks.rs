//! Rings where the mouse is pressed while recording, so a viewer sees what was clicked. A thread reads
//! the mouse buttons about a hundred times a second and tells the click window (`windows::REC_CLICKS`),
//! which lies over the recorded area and, unlike the bar and the frame, is recorded with it.
//!
//! Reading the buttons needs no hook: nothing is installed in other programs, and the watch ends with the
//! recording.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use tauri::{AppHandle, Emitter};

use crate::record::Region;
use crate::windows;

const POLL: Duration = Duration::from_millis(10);

/// A press inside the recorded area, in the click window's CSS pixels.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
pub struct ClickAt {
    pub x: f64,
    pub y: f64,
    /// The right button: drawn apart from the left.
    pub right: bool,
}

/// Where a press at `(px, py)` (physical pixels on the virtual desktop) lands in the click window, or
/// None outside the recorded area.
pub fn locate(region: Region, scale: f32, px: i32, py: i32, right: bool) -> Option<ClickAt> {
    let inside = px >= region.x
        && py >= region.y
        && px < region.x + region.width as i32
        && py < region.y + region.height as i32;
    let scale = f64::from(scale.max(0.1));
    inside.then(|| ClickAt { x: f64::from(px - region.x) / scale, y: f64::from(py - region.y) / scale, right })
}

/// Watches the mouse until dropped.
pub struct ClickWatch {
    stop: Arc<AtomicBool>,
}

impl Drop for ClickWatch {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

/// Starts watching for presses inside `region`; `paused` says when to leave them out.
pub fn watch(app: AppHandle, region: Region, scale: f32, paused: fn(&AppHandle) -> bool) -> ClickWatch {
    let stop = Arc::new(AtomicBool::new(false));
    let flag = stop.clone();
    thread::spawn(move || {
        let mut was = [false; 2];
        while !flag.load(Ordering::SeqCst) {
            let now = [button_down(false), button_down(true)];
            for (i, right) in [false, true].into_iter().enumerate() {
                // A press, not a button held down: one ring per click.
                if now[i]
                    && !was[i]
                    && !paused(&app)
                    && let Some(at) = cursor().and_then(|(x, y)| locate(region, scale, x, y, right))
                {
                    let _ = app.emit_to(windows::REC_CLICKS, "rec-click", at);
                }
            }
            was = now;
            thread::sleep(POLL);
        }
    });
    ClickWatch { stop }
}

#[cfg(windows)]
fn button_down(right: bool) -> bool {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
    let key = if right { VK_RBUTTON } else { VK_LBUTTON };
    // SAFETY: reads the state of one key; no pointers.
    (unsafe { GetAsyncKeyState(i32::from(key)) } as u16 & 0x8000) != 0
}

#[cfg(not(windows))]
fn button_down(_right: bool) -> bool {
    false
}

/// The pointer, in physical pixels on the virtual desktop.
#[cfg(windows)]
fn cursor() -> Option<(i32, i32)> {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;
    let mut p = POINT { x: 0, y: 0 };
    // SAFETY: `p` is a valid POINT for the call to fill.
    (unsafe { GetCursorPos(&mut p) } != 0).then_some((p.x, p.y))
}

#[cfg(not(windows))]
fn cursor() -> Option<(i32, i32)> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn presses_are_placed_in_the_click_window_or_left_out() {
        // The area on a second monitor at negative x, at 150 %.
        let region = Region { x: -1500, y: 100, width: 600, height: 300 };
        assert_eq!(locate(region, 1.5, -1500, 100, false), Some(ClickAt { x: 0.0, y: 0.0, right: false }));
        assert_eq!(locate(region, 1.5, -1200, 250, true), Some(ClickAt { x: 200.0, y: 100.0, right: true }));
        assert_eq!(locate(region, 1.5, -900, 250, false), None, "just past the right edge");
        assert_eq!(locate(region, 1.5, -1200, 99, false), None, "above");
    }
}
