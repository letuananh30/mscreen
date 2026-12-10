//! Screen grabbing through xcap. All coordinates are physical pixels in virtual-desktop space,
//! which is what Windows reports to a per-monitor DPI aware process such as a Tauri app.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use image::codecs::bmp::BmpEncoder;
use image::{ExtendedColorType, ImageEncoder, RgbaImage};
use serde::{Deserialize, Serialize};
use xcap::{Monitor, Window};

pub struct Frame {
    pub x: i32,
    pub y: i32,
    /// Monitor size as Windows reports it; the image normally has the same size.
    pub width: u32,
    pub height: u32,
    pub scale_factor: f32,
    /// The frozen screen; None when picking an area to record, which happens on the live screen.
    pub image: Option<RgbaImage>,
}

impl Frame {
    /// Size of the frozen screen, or of the monitor when there is none.
    pub fn size(&self) -> (u32, u32) {
        self.image.as_ref().map(|i| i.dimensions()).unwrap_or((self.width, self.height))
    }
}

/// A top-level window on the virtual desktop, in physical pixels; the overlay highlights it under the mouse.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WinRect {
    /// The window's handle, for finding a scrollable area in it.
    pub id: u32,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub title: String,
    /// The program that owns the window, e.g. "chrome.exe"; empty when Windows does not say.
    pub app: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct RectF {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RectU {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

/// Everything one region capture needs while its overlay is open.
pub struct Session {
    pub frames: Vec<Frame>,
    pub restore_library: bool,
    /// The area is for a screen recording rather than a screenshot.
    pub record: bool,
    /// The screenshot goes on the clipboard instead of into the editor.
    pub copy_only: bool,
    bmp_cache: Mutex<HashMap<usize, Arc<Vec<u8>>>>,
}

impl Session {
    pub fn new(frames: Vec<Frame>, restore_library: bool, record: bool, copy_only: bool) -> Self {
        Self {
            frames,
            restore_library,
            record,
            copy_only,
            bmp_cache: Mutex::new(HashMap::new()),
        }
    }

    /// BMP is uncompressed, so the overlay can show the frozen frame without waiting for PNG encoding.
    pub fn frame_bmp(&self, monitor: usize) -> Result<Arc<Vec<u8>>, String> {
        let mut cache = self.bmp_cache.lock().map_err(|e| e.to_string())?;
        if let Some(bytes) = cache.get(&monitor) {
            return Ok(bytes.clone());
        }
        let frame = self.frames.get(monitor).ok_or("No such monitor")?;
        let image = frame.image.as_ref().ok_or("This capture has no frozen screen")?;
        let bytes = Arc::new(encode_bmp(image)?);
        cache.insert(monitor, bytes.clone());
        Ok(bytes)
    }
}

fn xerr(context: &'static str) -> impl Fn(xcap::XCapError) -> String {
    move |e| format!("{context}: {e}")
}

pub fn monitor_index_at(monitors: &[(i32, i32, u32, u32)], (px, py): (i32, i32)) -> Option<usize> {
    monitors
        .iter()
        .position(|&(x, y, w, h)| px >= x && py >= y && px < x + w as i32 && py < y + h as i32)
}

/// A monitor and where it sits on the virtual desktop. Listing them is quick; grabbing them is not,
/// so the overlay can be laid out and shown in between.
pub struct Screen {
    monitor: Monitor,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f32,
    pub primary: bool,
}

pub fn screens() -> Result<Vec<Screen>, String> {
    let monitors = Monitor::all().map_err(xerr("Could not list monitors"))?;
    if monitors.is_empty() {
        return Err("No monitor found".into());
    }
    monitors
        .into_iter()
        .map(|m| {
            Ok(Screen {
                x: m.x().map_err(xerr("Monitor position"))?,
                y: m.y().map_err(xerr("Monitor position"))?,
                width: m.width().map_err(xerr("Monitor size"))?,
                height: m.height().map_err(xerr("Monitor size"))?,
                scale_factor: m.scale_factor().unwrap_or(1.0),
                primary: m.is_primary().unwrap_or(false),
                monitor: m,
            })
        })
        .collect()
}

/// The monitor under the cursor, or else the primary one.
pub fn focus_screen(screens: &[Screen], cursor: Option<(i32, i32)>) -> usize {
    let rects: Vec<_> = screens.iter().map(|s| (s.x, s.y, s.width, s.height)).collect();
    cursor
        .and_then(|p| monitor_index_at(&rects, p))
        .or_else(|| screens.iter().position(|s| s.primary))
        .unwrap_or(0)
}

/// The monitors without their pictures: picking an area to record needs only where they are.
pub fn outline(screens: Vec<Screen>) -> Vec<Frame> {
    screens
        .into_iter()
        .map(|s| Frame { x: s.x, y: s.y, width: s.width, height: s.height, scale_factor: s.scale_factor, image: None })
        .collect()
}

/// Captures every monitor, in the order of `screens`.
pub fn grab(screens: Vec<Screen>) -> Result<Vec<Frame>, String> {
    screens
        .into_iter()
        .map(|s| {
            Ok(Frame {
                image: Some(s.monitor.capture_image().map_err(xerr("Screen capture failed"))?),
                x: s.x,
                y: s.y,
                width: s.width,
                height: s.height,
                scale_factor: s.scale_factor,
            })
        })
        .collect()
}

/// Bounds (physical pixels) and scale of the monitor under the cursor, or of the primary one.
pub fn monitor_at(cursor: Option<(i32, i32)>) -> Result<(i32, i32, u32, u32, f32), String> {
    let monitor = match cursor {
        Some((x, y)) => Monitor::from_point(x, y).map_err(xerr("Could not find the monitor"))?,
        None => Monitor::all()
            .map_err(xerr("Could not list monitors"))?
            .into_iter()
            .find(|m| m.is_primary().unwrap_or(false))
            .ok_or("No monitor found")?,
    };
    Ok((
        monitor.x().map_err(xerr("Monitor position"))?,
        monitor.y().map_err(xerr("Monitor position"))?,
        monitor.width().map_err(xerr("Monitor size"))?,
        monitor.height().map_err(xerr("Monitor size"))?,
        monitor.scale_factor().unwrap_or(1.0),
    ))
}

pub fn grab_monitor_at(cursor: Option<(i32, i32)>) -> Result<RgbaImage, String> {
    let monitor = match cursor {
        Some((x, y)) => Monitor::from_point(x, y).map_err(xerr("Could not find the monitor"))?,
        None => Monitor::all()
            .map_err(xerr("Could not list monitors"))?
            .into_iter()
            .find(|m| m.is_primary().unwrap_or(false))
            .ok_or("No monitor found")?,
    };
    monitor.capture_image().map_err(xerr("Screen capture failed"))
}

/// Visible top-level windows, front to back (xcap enumerates in z-order), excluding our own.
pub fn list_windows(own_pid: u32) -> Vec<WinRect> {
    let Ok(all) = Window::all() else {
        return Vec::new();
    };
    all.into_iter()
        .filter_map(|w| {
            if w.pid().ok()? == own_pid || w.is_minimized().unwrap_or(true) {
                return None;
            }
            let title = w.title().ok()?;
            if title.trim().is_empty() || title == "Program Manager" {
                return None;
            }
            let (width, height) = (w.width().ok()?, w.height().ok()?);
            if width < 8 || height < 8 {
                return None;
            }
            let app = w.app_name().unwrap_or_default();
            Some(WinRect { id: w.id().ok()?, x: w.x().ok()?, y: w.y().ok()?, width, height, title, app })
        })
        .collect()
}

/// Moves a rectangle from the virtual desktop into one monitor's captured image, which can be larger
/// than the monitor when Windows reports a scaled size. `clamp_rect` then cuts it to the image.
pub fn to_image(r: RectF, monitor: (i32, i32, u32, u32), image: (u32, u32)) -> RectF {
    let (mx, my, mw, mh) = monitor;
    let sx = if mw == 0 { 1.0 } else { image.0 as f64 / mw as f64 };
    let sy = if mh == 0 { 1.0 } else { image.1 as f64 / mh as f64 };
    RectF { x: (r.x - mx as f64) * sx, y: (r.y - my as f64) * sy, width: r.width * sx, height: r.height * sy }
}

/// Turns a selection from the UI into whole pixels inside the image, or None if nothing is left.
pub fn clamp_rect(r: RectF, width: u32, height: u32) -> Option<RectU> {
    if ![r.x, r.y, r.width, r.height].iter().all(|v| v.is_finite()) {
        return None;
    }
    let clamp = |v: f64, max: u32| v.round().clamp(0.0, max as f64);
    let (x0, x1) = (clamp(r.x.min(r.x + r.width), width), clamp(r.x.max(r.x + r.width), width));
    let (y0, y1) = (clamp(r.y.min(r.y + r.height), height), clamp(r.y.max(r.y + r.height), height));
    if x1 - x0 < 1.0 || y1 - y0 < 1.0 {
        return None;
    }
    Some(RectU { x: x0 as u32, y: y0 as u32, width: (x1 - x0) as u32, height: (y1 - y0) as u32 })
}

pub fn crop(img: &RgbaImage, r: RectU) -> RgbaImage {
    image::imageops::crop_imm(img, r.x, r.y, r.width, r.height).to_image()
}

pub fn encode_bmp(img: &RgbaImage) -> Result<Vec<u8>, String> {
    let mut buf = Vec::with_capacity(img.as_raw().len() + 256);
    BmpEncoder::new(&mut buf)
        .write_image(img.as_raw(), img.width(), img.height(), ExtendedColorType::Rgba8)
        .map_err(|e| format!("Could not encode the frame: {e}"))?;
    Ok(buf)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(x: f64, y: f64, width: f64, height: f64) -> RectF {
        RectF { x, y, width, height }
    }

    #[test]
    fn finds_the_monitor_under_a_point() {
        let mons = [(0, 0, 1920, 1080), (1920, 0, 2560, 1440), (-1280, 100, 1280, 1024)];
        assert_eq!(monitor_index_at(&mons, (10, 10)), Some(0));
        assert_eq!(monitor_index_at(&mons, (1920, 5)), Some(1));
        assert_eq!(monitor_index_at(&mons, (-1, 500)), Some(2));
        assert_eq!(monitor_index_at(&mons, (-1, 50)), None);
        assert_eq!(monitor_index_at(&mons, (4480, 0)), None);
    }

    #[test]
    fn desktop_rects_move_into_the_monitor_image() {
        assert_eq!(to_image(r(2000.0, 100.0, 800.0, 600.0), (1920, 0, 2560, 1440), (2560, 1440)), r(80.0, 100.0, 800.0, 600.0));
        // A window straddling the left edge keeps its full size; clamp_rect cuts it to the image.
        let straddling = to_image(r(1800.0, 0.0, 300.0, 200.0), (1920, 0, 2560, 1440), (2560, 1440));
        assert_eq!(straddling, r(-120.0, 0.0, 300.0, 200.0));
        assert_eq!(clamp_rect(straddling, 2560, 1440), Some(RectU { x: 0, y: 0, width: 180, height: 200 }));
    }

    #[test]
    fn a_left_monitor_with_negative_origin() {
        assert_eq!(to_image(r(-1000.0, 200.0, 500.0, 400.0), (-1280, 100, 1280, 1024), (1280, 1024)).x, 280.0);
        assert_eq!(to_image(r(-1000.0, 200.0, 500.0, 400.0), (-1280, 100, 1280, 1024), (1280, 1024)).y, 100.0);
    }

    #[test]
    fn rects_scale_when_the_image_size_differs_from_the_monitor() {
        assert_eq!(to_image(r(100.0, 50.0, 200.0, 100.0), (0, 0, 1000, 500), (2000, 1000)), r(200.0, 100.0, 400.0, 200.0));
    }

    #[test]
    fn clamp_rect_rounds_clips_and_normalizes() {
        assert_eq!(clamp_rect(r(10.4, 20.6, 100.2, 50.0), 1920, 1080), Some(RectU { x: 10, y: 21, width: 101, height: 50 }));
        assert_eq!(clamp_rect(r(-5.0, -5.0, 20.0, 20.0), 100, 100), Some(RectU { x: 0, y: 0, width: 15, height: 15 }));
        assert_eq!(clamp_rect(r(90.0, 90.0, 50.0, 50.0), 100, 100), Some(RectU { x: 90, y: 90, width: 10, height: 10 }));
        assert_eq!(clamp_rect(r(50.0, 50.0, -20.0, -10.0), 100, 100), Some(RectU { x: 30, y: 40, width: 20, height: 10 }));
        assert_eq!(clamp_rect(r(200.0, 0.0, 10.0, 10.0), 100, 100), None);
        assert_eq!(clamp_rect(r(f64::NAN, 0.0, 10.0, 10.0), 100, 100), None);
    }

    #[test]
    fn crop_and_bmp_keep_pixels() {
        let mut img = RgbaImage::new(10, 10);
        img.put_pixel(3, 4, image::Rgba([1, 2, 3, 255]));
        let c = crop(&img, RectU { x: 3, y: 4, width: 2, height: 2 });
        assert_eq!(c.get_pixel(0, 0).0, [1, 2, 3, 255]);
        let bmp = encode_bmp(&img).unwrap();
        let back = image::load_from_memory(&bmp).unwrap().to_rgba8();
        assert_eq!(back.get_pixel(3, 4).0, [1, 2, 3, 255]);
    }
}
