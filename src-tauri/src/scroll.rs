//! Scrolling capture: finds the scrollable area under the mouse through UI Automation (a web page, a
//! scrolling panel inside one, a document, a list), scrolls it from one end to the other, grabs it at
//! each step and joins the frames (`stitch`). UI Automation scrolls by itself and says where the end is.
//! Chrome shows nothing of its pages to UI Automation unless a screen reader runs: there, the page area
//! is scrolled with the mouse wheel instead, and the end is where the picture stops moving.

use std::sync::atomic::AtomicBool;

use image::RgbaImage;
use serde::Serialize;

use crate::stitch::Axis;

/// A scrollable area on the virtual desktop, in physical pixels, and the ways it scrolls.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub vertical: bool,
    pub horizontal: bool,
    /// Scrolled with the mouse wheel: a browser page that UI Automation cannot see into.
    pub wheel: bool,
}

/// The innermost scrollable area of window `hwnd` under the point, if any.
pub fn target_at(hwnd: isize, x: i32, y: i32) -> Option<Target> {
    #[cfg(windows)]
    return imp::target_at(hwnd, x, y);
    #[cfg(not(windows))]
    {
        let _ = (hwnd, x, y);
        None
    }
}

/// Scrolls the area under the point from its start to its end along `axis`, grabbing it at each step,
/// and returns the frames joined. `stop` ends it early, keeping what was grabbed. `found` hears the
/// area once found; `progress` hears the frames grabbed and the length so far, in pixels.
pub fn capture(
    hwnd: isize,
    x: i32,
    y: i32,
    axis: Axis,
    stop: &AtomicBool,
    found: impl FnOnce(Target),
    progress: impl FnMut(usize, usize),
) -> Result<RgbaImage, String> {
    #[cfg(windows)]
    return imp::capture(hwnd, x, y, axis, stop, found, progress);
    #[cfg(not(windows))]
    {
        let _ = (hwnd, x, y, axis, stop, found, progress);
        Err("Scrolling capture needs Windows".into())
    }
}

#[cfg(windows)]
mod imp {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::thread;
    use std::time::{Duration, Instant};

    use image::RgbaImage;
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
    use windows::Win32::UI::Accessibility::{
        CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationScrollPattern, IUIAutomationTreeWalker,
        UIA_DocumentControlTypeId, UIA_ScrollPatternId, UIA_ScrollPatternNoScroll,
    };

    use super::Target;
    use crate::stitch::{self, Axis};

    /// Smaller areas are not worth it: text cut short by an ellipsis reports a scroll range too.
    const MIN_SIDE: i32 = 120;
    /// Deepest the search goes, and most elements it reads in all.
    const MAX_DEPTH: usize = 64;
    const MAX_VISITS: usize = 3000;
    /// Wheel notches for the first step, before one has been measured on the pictures.
    const FIRST_NOTCHES: i32 = 3;
    /// Share of the visible part scrolled at each step; the rest overlaps the next frame for matching.
    /// The first step is shorter: until a step has been measured, the app's own figures are trusted, and
    /// some (Notepad) change them as they lay out the document.
    const STEP: f64 = 0.8;
    const FIRST_STEP: f64 = 0.5;
    const MAX_FRAMES: usize = 80;
    /// Longest image made, in pixels along the scroll.
    const MAX_LENGTH: usize = 30_000;
    /// How long a step waits for smooth scrolling and late content to settle, polling this often.
    const SETTLE: Duration = Duration::from_millis(900);
    const POLL: Duration = Duration::from_millis(60);

    /// COM for this thread, for as long as the value lives.
    struct Com(bool);

    impl Com {
        fn init() -> Self {
            // SAFETY: balanced by CoUninitialize in Drop when it succeeded.
            Com(unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok())
        }
    }

    impl Drop for Com {
        fn drop(&mut self) {
            if self.0 {
                // SAFETY: this thread initialised COM in `init`.
                unsafe { CoUninitialize() };
            }
        }
    }

    struct Found {
        /// None for a page scrolled with the wheel.
        pattern: Option<IUIAutomationScrollPattern>,
        target: Target,
    }

    fn contains(r: &RECT, x: i32, y: i32) -> bool {
        x >= r.left && x < r.right && y >= r.top && y < r.bottom
    }

    fn rect_of(el: &IUIAutomationElement) -> Option<RECT> {
        // SAFETY: plain UI Automation call on a live element.
        let r = unsafe { el.CurrentBoundingRectangle() }.ok()?;
        (r.right - r.left >= MIN_SIDE && r.bottom - r.top >= MIN_SIDE).then_some(r)
    }

    fn target(r: RECT, vertical: bool, horizontal: bool, wheel: bool) -> Target {
        Target { x: r.left, y: r.top, width: (r.right - r.left) as u32, height: (r.bottom - r.top) as u32, vertical, horizontal, wheel }
    }

    /// The element as a scrollable area, if it is one worth capturing.
    fn scrollable(el: &IUIAutomationElement) -> Option<Found> {
        // SAFETY: plain UI Automation calls on a live element; failures come back as errors.
        unsafe {
            let pattern: IUIAutomationScrollPattern = el.GetCurrentPatternAs(UIA_ScrollPatternId).ok()?;
            let vertical = pattern.CurrentVerticallyScrollable().ok()?.as_bool();
            let horizontal = pattern.CurrentHorizontallyScrollable().ok()?.as_bool();
            if !vertical && !horizontal {
                return None;
            }
            let r = rect_of(el)?;
            Some(Found { pattern: Some(pattern), target: target(r, vertical, horizontal, false) })
        }
    }

    /// A browser page that UI Automation cannot see into, to scroll with the wheel.
    fn page(el: &IUIAutomationElement) -> Option<Found> {
        // SAFETY: plain UI Automation calls on a live element.
        let is_page = unsafe {
            el.CurrentControlType().is_ok_and(|t| t == UIA_DocumentControlTypeId)
                || el.CurrentClassName().is_ok_and(|c| c == "Chrome_RenderWidgetHostHWND")
        };
        is_page.then(|| rect_of(el)).flatten().map(|r| Found { pattern: None, target: target(r, true, false, true) })
    }

    /// Every element under the point, depth first, as a hit test would go: several siblings can hold the
    /// point (Chrome puts an empty drawing pane before its page), so each is looked into.
    struct Search<'a> {
        walker: &'a IUIAutomationTreeWalker,
        x: i32,
        y: i32,
        visits: usize,
        scroll: Option<(usize, Found)>,
        page: Option<(usize, Found)>,
    }

    impl Search<'_> {
        fn visit(&mut self, el: &IUIAutomationElement, depth: usize) {
            if self.visits >= MAX_VISITS || depth > MAX_DEPTH {
                return;
            }
            self.visits += 1;
            // The deepest of each kind wins: the panel the mouse is in, not the page around it.
            if let Some(f) = scrollable(el) {
                self.scroll = Some((depth, f));
            } else if let Some(f) = page(el) {
                self.page = Some((depth, f));
            }
            // SAFETY: plain UI Automation calls; a missing child or sibling ends the walk.
            let mut child = unsafe { self.walker.GetFirstChildElement(el) }.ok();
            while let Some(c) = child {
                if self.visits >= MAX_VISITS {
                    break;
                }
                // SAFETY: as above.
                if unsafe { c.CurrentBoundingRectangle() }.is_ok_and(|r| contains(&r, self.x, self.y)) {
                    self.visit(&c, depth + 1);
                } else {
                    self.visits += 1;
                }
                child = unsafe { self.walker.GetNextSiblingElement(&c) }.ok();
            }
        }
    }

    /// The innermost scrollable area of the window under the point; else a browser page there.
    fn find(hwnd: isize, x: i32, y: i32) -> Option<Found> {
        // SAFETY: plain UI Automation calls; every result is checked.
        unsafe {
            let ua: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()?;
            let walker = ua.RawViewWalker().ok()?;
            let root = ua.ElementFromHandle(HWND(hwnd as *mut _)).ok()?;
            let mut search = Search { walker: &walker, x, y, visits: 0, scroll: None, page: None };
            search.visit(&root, 0);
            search.scroll.or(search.page).map(|(_, f)| f)
        }
    }

    pub fn target_at(hwnd: isize, x: i32, y: i32) -> Option<Target> {
        let _com = Com::init();
        find(hwnd, x, y).map(|f| f.target)
    }

    fn hash(img: &RgbaImage) -> u64 {
        let mut h: u64 = 0xcbf2_9ce4_8422_2325;
        for chunk in img.as_raw().chunks(64) {
            h ^= u64::from_le_bytes(chunk.get(..8).and_then(|b| b.try_into().ok()).unwrap_or([0; 8]));
            h = h.wrapping_mul(0x0100_0000_01b3);
        }
        h
    }

    /// One wheel event of `notches` notches: positive scrolls the content down (or right with Shift).
    fn wheel(notches: i32) {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_WHEEL, MOUSEINPUT};
        let mi = MOUSEINPUT { dx: 0, dy: 0, mouseData: (-notches * 120) as u32, dwFlags: MOUSEEVENTF_WHEEL, time: 0, dwExtraInfo: 0 };
        let input = INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi } };
        // SAFETY: one well-formed input record.
        unsafe { SendInput(1, &input, std::mem::size_of::<INPUT>() as i32) };
    }

    /// The area's frames and the shift the scrolling suggests between each and the one before.
    struct Frames {
        frames: Vec<RgbaImage>,
        expected: Vec<Option<usize>>,
        total: usize,
    }

    impl Frames {
        fn new(first: RgbaImage, length: usize) -> Self {
            Frames { frames: vec![first], expected: vec![None], total: length }
        }
        fn last(&self) -> &RgbaImage {
            self.frames.last().expect("the first frame is there")
        }
        fn push(&mut self, frame: RgbaImage, shift: usize) {
            self.frames.push(frame);
            self.expected.push(Some(shift));
            self.total += shift;
        }
        fn full(&self, stop: &AtomicBool) -> bool {
            stop.load(Ordering::SeqCst) || self.frames.len() >= MAX_FRAMES || self.total >= MAX_LENGTH
        }
    }

    pub fn capture(
        hwnd: isize,
        x: i32,
        y: i32,
        axis: Axis,
        stop: &AtomicBool,
        found: impl FnOnce(Target),
        mut progress: impl FnMut(usize, usize),
    ) -> Result<RgbaImage, String> {
        let _com = Com::init();
        let Found { pattern, target: t } = find(hwnd, x, y).ok_or("Nothing under the mouse can be scrolled")?;
        let vertical = axis == Axis::Vertical;
        if (vertical && !t.vertical) || (!vertical && !t.horizontal) {
            return Err(format!("This area does not scroll {}", if vertical { "down" } else { "sideways" }));
        }
        // The part of the area on its monitor: that is what can be grabbed.
        let monitor = xcap::Monitor::from_point(t.x + t.width as i32 / 2, t.y + t.height as i32 / 2)
            .map_err(|e| format!("Could not find the monitor: {e}"))?;
        let (mx, my) = (monitor.x().unwrap_or(0), monitor.y().unwrap_or(0));
        let (mw, mh) = (monitor.width().unwrap_or(0) as i32, monitor.height().unwrap_or(0) as i32);
        let left = t.x.max(mx);
        let top = t.y.max(my);
        let right = (t.x + t.width as i32).min(mx + mw);
        let bottom = (t.y + t.height as i32).min(my + mh);
        if right - left < 16 || bottom - top < 16 {
            return Err("The area is off the screen".into());
        }
        let area = Target { x: left, y: top, width: (right - left) as u32, height: (bottom - top) as u32, ..t };
        found(area);
        let grab = || {
            monitor
                .capture_region((left - mx) as u32, (top - my) as u32, area.width, area.height)
                .map_err(|e| format!("Could not grab the area: {e}"))
        };
        // A frame once the picture has stopped changing: smooth scrolling and late content have settled.
        let settled = || -> Result<RgbaImage, String> {
            let until = Instant::now() + SETTLE;
            let mut last = grab()?;
            loop {
                thread::sleep(POLL);
                let next = grab()?;
                if hash(&next) == hash(&last) || Instant::now() >= until {
                    return Ok(next);
                }
                last = next;
            }
        };
        let length = if vertical { area.height } else { area.width } as usize;
        let frames = match pattern {
            Some(p) => by_pattern(&p, vertical, axis, length, &settled, stop, &mut progress)?,
            None => by_wheel(&area, axis, length, &settled, stop, &mut progress)?,
        };
        stitch::stitch(&frames.frames, axis, &frames.expected).ok_or_else(|| "The frames could not be joined".into())
    }

    /// Scrolls with UI Automation: to the start, then a measured step at a time, then back where it was.
    fn by_pattern(
        pattern: &IUIAutomationScrollPattern,
        vertical: bool,
        axis: Axis,
        length: usize,
        settled: &dyn Fn() -> Result<RgbaImage, String>,
        stop: &AtomicBool,
        progress: &mut dyn FnMut(usize, usize),
    ) -> Result<Frames, String> {
        // SAFETY: plain UI Automation calls on the pattern found above; failures come back as errors.
        let percent = || unsafe {
            if vertical { pattern.CurrentVerticalScrollPercent() } else { pattern.CurrentHorizontalScrollPercent() }
        }
        .map_err(|e| format!("Could not read the scroll position: {e}"));
        let view = || unsafe {
            if vertical { pattern.CurrentVerticalViewSize() } else { pattern.CurrentHorizontalViewSize() }
        }
        .map_err(|e| format!("Could not read the scroll position: {e}"));
        let set = |p: f64| unsafe {
            if vertical {
                pattern.SetScrollPercent(UIA_ScrollPatternNoScroll, p)
            } else {
                pattern.SetScrollPercent(p, UIA_ScrollPatternNoScroll)
            }
        }
        .map_err(|e| format!("Could not scroll: {e}"));

        let start = percent()?;
        set(0.0)?;
        let mut frames = Frames::new(settled()?, length);
        // Pixels per percent of scroll, once a step has been measured on the pictures.
        let mut measured: Option<f64> = None;
        progress(frames.frames.len(), frames.total);
        let len = length as f64;
        while !frames.full(stop) {
            let (at, shown) = (percent()?, view()?);
            if at >= 99.95 || shown >= 100.0 {
                break;
            }
            // What the app says until a step is measured: the scroll range is the content less what shows.
            let per_percent = measured.unwrap_or(len * (100.0 / shown.max(0.1) - 1.0) / 100.0).max(0.01);
            let step = if measured.is_some() { STEP } else { FIRST_STEP } * len;
            set((at + step / per_percent).min(100.0))?;
            let frame = settled()?;
            // Nothing moved: the end, or the app scrolls no further (Notepad stops short of 100%).
            if hash(&frame) == hash(frames.last()) {
                break;
            }
            let now = percent()?;
            let seen = stitch::measure(frames.last(), &frame, axis);
            if let Some(px) = seen.filter(|_| now > at + 1e-3) {
                measured = Some(px as f64 / (now - at));
            }
            frames.push(frame, seen.unwrap_or(((now - at).max(0.0) * per_percent).round() as usize));
            progress(frames.frames.len(), frames.total);
        }
        // Back where the user had it.
        let _ = set(start);
        Ok(frames)
    }

    /// Scrolls a page UI Automation cannot see into with the mouse wheel, the pointer on the area (the
    /// overlay lets it through meanwhile): up until the picture stops moving, then down a measured number
    /// of notches at a time until it stops again. The pointer goes back where it was.
    fn by_wheel(
        area: &Target,
        axis: Axis,
        length: usize,
        settled: &dyn Fn() -> Result<RgbaImage, String>,
        stop: &AtomicBool,
        progress: &mut dyn FnMut(usize, usize),
    ) -> Result<Frames, String> {
        use windows_sys::Win32::Foundation::POINT;
        use windows_sys::Win32::UI::WindowsAndMessaging::{GetCursorPos, SetCursorPos};
        let mut was = POINT { x: 0, y: 0 };
        // SAFETY: plain cursor calls with a valid out pointer.
        unsafe {
            GetCursorPos(&mut was);
            SetCursorPos(area.x + area.width as i32 / 2, area.y + area.height as i32 / 2);
        }
        // Give the overlay a moment to let the wheel through to the page.
        thread::sleep(Duration::from_millis(120));
        let result = (|| {
            // To the start: whole screens up at a time until nothing moves.
            let mut last = settled()?;
            for _ in 0..40 {
                if stop.load(Ordering::SeqCst) {
                    break;
                }
                wheel(-25);
                let now = settled()?;
                if hash(&now) == hash(&last) {
                    break;
                }
                last = now;
            }
            let mut frames = Frames::new(last, length);
            progress(frames.frames.len(), frames.total);
            // Pixels per notch, once a step has been measured on the pictures.
            let mut per_notch: Option<f64> = None;
            while !frames.full(stop) {
                let notches = per_notch.map_or(FIRST_NOTCHES, |p| ((STEP * length as f64) / p).floor().max(1.0) as i32);
                wheel(notches);
                let frame = settled()?;
                if hash(&frame) == hash(frames.last()) {
                    break;
                }
                let seen = stitch::measure(frames.last(), &frame, axis);
                if let Some(px) = seen {
                    per_notch = Some(px as f64 / notches as f64);
                }
                // Unmeasured: a notch is about a tenth of a screen in a browser.
                let guess = per_notch.unwrap_or(length as f64 / 10.0) * notches as f64;
                frames.push(frame, seen.unwrap_or(guess.round() as usize));
                progress(frames.frames.len(), frames.total);
            }
            Ok(frames)
        })();
        // SAFETY: plain cursor call.
        unsafe { SetCursorPos(was.x, was.y) };
        result
    }
}
