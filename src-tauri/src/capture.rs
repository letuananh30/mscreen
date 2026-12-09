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
    pub image: RgbaImage,
}

#[derive(Debug, Clone, PartialEq)]
pub struct WinRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub title: String,
    /// The program that owns the window, e.g. "chrome.exe"; empty when Windows does not say.
    pub app: String,
}

/// A window relative to one monitor's captured image, in that image's pixels.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalWindow {
    pub x: i64,
    pub y: i64,
    pub width: i64,
    pub height: i64,
    pub title: String,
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

/// Everything one region capture needs while its overlays are open.
pub struct Session {
    pub id: u64,
    pub frames: Vec<Frame>,
    pub windows: Vec<WinRect>,
    pub focus_monitor: usize,
    pub restore_library: bool,
    /// The area is for a screen recording rather than a screenshot.
    pub record: bool,
    /// The screenshot goes on the clipboard instead of into the editor.
    pub copy_only: bool,
    bmp_cache: Mutex<HashMap<usize, Arc<Vec<u8>>>>,
}

impl Session {
    pub fn new(
        id: u64,
        frames: Vec<Frame>,
        windows: Vec<WinRect>,
        focus_monitor: usize,
        restore_library: bool,
        record: bool,
        copy_only: bool,
    ) -> Self {
        Self {
            id,
            frames,
            windows,
            focus_monitor,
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
        let bytes = Arc::new(encode_bmp(&frame.image)?);
        cache.insert(monitor, bytes.clone());
        Ok(bytes)
    }

    pub fn local_windows(&self, monitor: usize) -> Vec<LocalWindow> {
        self.frames
            .get(monitor)
            .map(|f| to_local(&self.windows, (f.x, f.y, f.width, f.height), f.image.dimensions()))
            .unwrap_or_default()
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

/// Captures every monitor. Returns the frames and the index of the monitor under the cursor.
pub fn grab_all(cursor: Option<(i32, i32)>) -> Result<(Vec<Frame>, usize), String> {
    let monitors = Monitor::all().map_err(xerr("Could not list monitors"))?;
    if monitors.is_empty() {
        return Err("No monitor found".into());
    }
    let mut frames = Vec::with_capacity(monitors.len());
    let mut primary = 0;
    for (i, m) in monitors.iter().enumerate() {
        if m.is_primary().unwrap_or(false) {
            primary = i;
        }
        frames.push(Frame {
            x: m.x().map_err(xerr("Monitor position"))?,
            y: m.y().map_err(xerr("Monitor position"))?,
            width: m.width().map_err(xerr("Monitor size"))?,
            height: m.height().map_err(xerr("Monitor size"))?,
            scale_factor: m.scale_factor().unwrap_or(1.0),
            image: m.capture_image().map_err(xerr("Screen capture failed"))?,
        });
    }
    let rects: Vec<_> = frames.iter().map(|f| (f.x, f.y, f.width, f.height)).collect();
    let focus = cursor.and_then(|p| monitor_index_at(&rects, p)).unwrap_or(primary);
    Ok((frames, focus))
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
            Some(WinRect { x: w.x().ok()?, y: w.y().ok()?, width, height, title, app })
        })
        .collect()
}

/// Windows that touch a monitor, moved into that monitor's image coordinates.
pub fn to_local(windows: &[WinRect], monitor: (i32, i32, u32, u32), image: (u32, u32)) -> Vec<LocalWindow> {
    let (mx, my, mw, mh) = monitor;
    if mw == 0 || mh == 0 {
        return Vec::new();
    }
    let sx = image.0 as f64 / mw as f64;
    let sy = image.1 as f64 / mh as f64;
    windows
        .iter()
        .filter(|w| {
            let right = (w.x as i64 + w.width as i64).min(mx as i64 + mw as i64);
            let bottom = (w.y as i64 + w.height as i64).min(my as i64 + mh as i64);
            right > (w.x as i64).max(mx as i64) && bottom > (w.y as i64).max(my as i64)
        })
        .map(|w| LocalWindow {
            x: ((w.x - mx) as f64 * sx).round() as i64,
            y: ((w.y - my) as f64 * sy).round() as i64,
            width: (w.width as f64 * sx).round() as i64,
            height: (w.height as f64 * sy).round() as i64,
            title: w.title.clone(),
            app: w.app.clone(),
        })
        .collect()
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

    fn win(x: i32, y: i32, w: u32, h: u32) -> WinRect {
        WinRect { x, y, width: w, height: h, title: format!("{x},{y}"), app: String::new() }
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
    fn windows_are_moved_into_monitor_coordinates() {
        let windows = [win(2000, 100, 800, 600), win(100, 100, 400, 300), win(1800, 0, 300, 200)];
        let local = to_local(&windows, (1920, 0, 2560, 1440), (2560, 1440));
        assert_eq!(local.len(), 2, "the window fully on the other monitor is dropped");
        assert_eq!((local[0].x, local[0].y, local[0].width, local[0].height), (80, 100, 800, 600));
        assert_eq!((local[1].x, local[1].width), (-120, 300), "a straddling window keeps its full size");
    }

    #[test]
    fn windows_on_a_left_monitor_with_negative_origin() {
        let local = to_local(&[win(-1000, 200, 500, 400)], (-1280, 100, 1280, 1024), (1280, 1024));
        assert_eq!((local[0].x, local[0].y), (280, 100));
    }

    #[test]
    fn windows_scale_when_the_image_size_differs_from_the_monitor() {
        let local = to_local(&[win(100, 50, 200, 100)], (0, 0, 1000, 500), (2000, 1000));
        assert_eq!((local[0].x, local[0].y, local[0].width, local[0].height), (200, 100, 400, 200));
    }

    #[test]
    fn clamp_rect_rounds_clips_and_normalizes() {
        let r = |x, y, width, height| RectF { x, y, width, height };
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
