//! Joins the frames of a scrolling capture into one tall (or wide) image. Consecutive frames overlap:
//! the shift between them is found by matching rows, and rows that stay put at the top and bottom of
//! every frame (a browser's toolbar, a page's sticky header or footer) are kept once.

use std::collections::{HashMap, HashSet};

use image::{imageops, RgbaImage};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Axis {
    Vertical,
    Horizontal,
}

/// Columns left out at each side when comparing rows: a scrollbar there changes at every step.
const SCROLLBAR: u32 = 24;
/// Rows two frames must share for a shift to be believed.
const MIN_OVERLAP: usize = 8;
/// Share of the overlapping, non-blank rows that must match.
const MIN_MATCH: f64 = 0.6;
/// A band that stays put is at most this share of the frame; more is blank page, not a sticky bar.
const MAX_STATIC: f64 = 0.4;
/// Widest scrollbar looked for at a side; the track and rounded ends beside the thumb's straight
/// middle; the fewest and the most columns that make a thumb; the most of the height its moves may
/// cover (a short page has a long thumb: where it was and where it is can fill most of the track).
const MAX_BAR: usize = 40;
const BAR_TRACK: usize = 6;
const MIN_THUMB: usize = 3;
const MAX_THUMB: usize = 20;
const MAX_THUMB_SHARE: f64 = 0.9;

/// One hash per row, and whether the row is a single colour (it then says nothing about the shift).
fn rows(img: &RgbaImage) -> Vec<(u64, bool)> {
    let (w, h) = img.dimensions();
    let (x0, x1) = if w > 4 * SCROLLBAR { (SCROLLBAR / 3, w - SCROLLBAR) } else { (0, w) };
    let raw = img.as_raw();
    (0..h as usize)
        .map(|y| {
            let row = &raw[(y * w as usize + x0 as usize) * 4..(y * w as usize + x1 as usize) * 4];
            let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
            for b in row {
                hash ^= *b as u64;
                hash = hash.wrapping_mul(0x0100_0000_01b3);
            }
            (hash, row.chunks_exact(4).all(|p| p == &row[..4]))
        })
        .collect()
}

/// How a frame lines up with the one before: `shift` rows scrolled in, `head` and `tail` rows stayed put.
/// `sure`: the shift was read from the pictures, not taken from `expected`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Step {
    pub shift: usize,
    pub head: usize,
    pub tail: usize,
    pub sure: bool,
}

/// None when nothing moved. `expected` is the shift the scroll position says: it bounds the bands that
/// stay put, and decides when the picture is too plain to tell (blank stretches match at many shifts).
pub fn find_step(prev: &[(u64, bool)], next: &[(u64, bool)], expected: Option<usize>) -> Option<Step> {
    let n = prev.len().min(next.len());
    let same = |i: usize| prev[i].0 == next[i].0;
    let mut head = (0..n).take_while(|&i| same(i)).count();
    if head == n {
        return None;
    }
    let mut tail = (0..n - head).take_while(|&i| same(n - 1 - i)).count();
    let cap = (n as f64 * MAX_STATIC) as usize;
    head = head.min(cap);
    tail = tail.min(cap);
    let min_band = expected.unwrap_or(0) + MIN_OVERLAP;
    while head + tail + min_band > n && head + tail > 0 {
        if tail > 0 {
            tail -= 1;
        } else {
            head -= 1;
        }
    }
    let band = n - head - tail;
    // Only a row that appears once in `prev` says where it lines up. A blank row does not, nor one that
    // repeats down the page, like the padding of every table row beside a sidebar: those match at many
    // shifts, and a short shift, with the most overlap, would win on them alone.
    let mut seen: HashMap<u64, usize> = HashMap::new();
    for r in &prev[head..head + band] {
        *seen.entry(r.0).or_default() += 1;
    }
    let telling = |r: (u64, bool)| !r.1 && seen.get(&r.0) == Some(&1);
    let mut best: Option<(usize, usize, f64)> = None; // (shift, matches, ratio)
    for shift in 1..band.saturating_sub(MIN_OVERLAP) {
        let (mut informative, mut matches) = (0usize, 0usize);
        for i in 0..band - shift {
            let (a, b) = (prev[head + shift + i], next[head + i]);
            if !telling(a) {
                continue;
            }
            informative += 1;
            matches += usize::from(a.0 == b.0);
        }
        if informative < MIN_OVERLAP {
            continue;
        }
        let closer = |s: usize| expected.is_some_and(|e| shift.abs_diff(e) < s.abs_diff(e));
        if best.is_none_or(|(s, m, _)| matches > m || (matches == m && closer(s))) {
            best = Some((shift, matches, matches as f64 / informative as f64));
        }
    }
    let (shift, sure) = match (best, expected) {
        (Some((s, _, ratio)), _) if ratio >= MIN_MATCH => (s, true),
        (_, Some(e)) if e > 0 => (e.min(band), false),
        (Some((s, _, _)), None) => (s, false),
        _ => return None,
    };
    Some(Step { shift, head, tail, sure })
}

/// How far `next` scrolled past `prev` along `axis`, when the pictures make it clear.
pub fn measure(prev: &RgbaImage, next: &RgbaImage, axis: Axis) -> Option<usize> {
    let rows_along = |img: &RgbaImage| match axis {
        Axis::Vertical => rows(img),
        Axis::Horizontal => rows(&imageops::rotate90(img)),
    };
    find_step(&rows_along(prev), &rows_along(next), None).filter(|s| s.sure).map(|s| s.shift)
}

/// The frames joined along `axis`. `expected[i]` is the shift the scroll position predicts between
/// frame i-1 and frame i (index 0 is unused). Frames after one that did not move are dropped.
pub fn stitch(frames: &[RgbaImage], axis: Axis, expected: &[Option<usize>]) -> Option<RgbaImage> {
    match axis {
        Axis::Vertical => stitch_vertical(frames, expected),
        // Columns become rows: the same matching, then turned back.
        Axis::Horizontal => {
            let turned: Vec<RgbaImage> = frames.iter().map(imageops::rotate90).collect();
            stitch_vertical(&turned, expected).map(|img| imageops::rotate270(&img))
        }
    }
}

fn stitch_vertical(frames: &[RgbaImage], expected: &[Option<usize>]) -> Option<RgbaImage> {
    let first = frames.first()?;
    let (w, h) = first.dimensions();
    let hashed: Vec<_> = frames.iter().map(rows).collect();
    let mut steps = Vec::new();
    for i in 1..frames.len() {
        if frames[i].dimensions() != (w, h) {
            break;
        }
        match find_step(&hashed[i - 1], &hashed[i], expected.get(i).copied().flatten()) {
            Some(step) => steps.push(step),
            None => break,
        }
    }
    // The bottom band, as small as any step saw it, is taken once, from the last frame.
    let tail = steps.iter().map(|s| s.tail).min().unwrap_or(0);
    let (left, right) = scrollbar_cut(&frames[0], &frames[steps.len()]);
    let h = h as usize;
    let row = w as usize * 4;
    // Each row without the scrollbar columns.
    let rows_of = |img: &RgbaImage, from: usize, to: usize| {
        let raw = img.as_raw();
        (from..to).flat_map(|y| raw[y * row + left * 4..y * row + right * 4].iter().copied()).collect::<Vec<u8>>()
    };
    // The first frame down to the bottom band, then what each step scrolled in, then the bottom band.
    let mut out = rows_of(first, 0, h - tail);
    for (i, step) in steps.iter().enumerate() {
        out.extend(rows_of(&frames[i + 1], h - tail - step.shift, h - tail));
    }
    out.extend(rows_of(&frames[steps.len()], h - tail, h));
    let width = (right - left) as u32;
    let height = (out.len() / (width as usize * 4)) as u32;
    RgbaImage::from_raw(width, height, out)
}

/// The columns to keep, `left..right`, leaving out a scrollbar at either side. Between the first and
/// the last frame the page changes nearly everywhere, but a scrollbar only where its thumb was and is
/// now: the thumb's columns change at the very same rows, a small part of the height. Text near a side
/// changes too, but in a different pattern in each column. The track and the thumb's rounded ends go too.
fn scrollbar_cut(first: &RgbaImage, last: &RgbaImage) -> (usize, usize) {
    let (w, h) = (first.width() as usize, first.height() as usize);
    if w < 4 * MAX_BAR || std::ptr::eq(first, last) {
        return (0, w);
    }
    // Which rows of column x differ, as one number, and how many; None when not thumb-like.
    let pattern = |x: usize| -> Option<u64> {
        let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
        let mut count = 0;
        for y in 0..h {
            if first.get_pixel(x as u32, y as u32) != last.get_pixel(x as u32, y as u32) {
                hash = (hash ^ y as u64).wrapping_mul(0x0100_0000_01b3);
                count += 1;
            }
        }
        (count > 0 && count as f64 <= h as f64 * MAX_THUMB_SHARE).then_some(hash)
    };
    // What changed in the middle of the page. A band that spans the width, like a header that scrolled
    // away, changes every column it crosses in the same rows: near a side it looks like a thumb, but it
    // shows in the middle too, and a thumb does not.
    let middle: HashSet<u64> = (MAX_BAR..w - MAX_BAR).filter_map(pattern).collect();
    // From a side inward: the far edge of a run of MIN_THUMB to MAX_THUMB columns with one same pattern,
    // starting within BAR_TRACK columns of the side, where a thumb sits.
    let thumb_from = |columns: &mut dyn Iterator<Item = usize>| -> Option<usize> {
        let (mut run, mut last_pattern, mut far, mut start) = (0, None, None, 0);
        for (k, x) in columns.enumerate() {
            match pattern(x) {
                Some(p) if Some(p) == last_pattern => {
                    run += 1;
                    far = Some(x);
                }
                p => {
                    if run >= MIN_THUMB || k > BAR_TRACK {
                        break;
                    }
                    run = usize::from(p.is_some());
                    last_pattern = p;
                    far = p.map(|_| x);
                    start = k;
                }
            }
        }
        let thumb = (MIN_THUMB..=MAX_THUMB).contains(&run) && start <= BAR_TRACK;
        far.filter(|_| thumb && last_pattern.is_some_and(|p| !middle.contains(&p)))
    };
    let right = thumb_from(&mut (w - MAX_BAR..w).rev()).map_or(w, |x| x.saturating_sub(BAR_TRACK).max(w - MAX_BAR));
    let left = thumb_from(&mut (0..MAX_BAR)).map_or(0, |x| (x + 1 + BAR_TRACK).min(MAX_BAR));
    (left, right)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    /// A tall page whose every row is different, like text and pictures.
    fn page(w: u32, h: u32) -> RgbaImage {
        RgbaImage::from_fn(w, h, |x, y| {
            let v = (y.wrapping_mul(2_654_435_761) >> 7) as u8;
            Rgba([v, (x as u8).wrapping_add(v), (y % 251) as u8, 255])
        })
    }

    /// What a viewport of `vh` rows shows at `offset`: the page, with a sticky header and footer drawn over
    /// its top and bottom rows, and a scrollbar on the right whose thumb follows the offset.
    fn view(page: &RgbaImage, vh: u32, offset: u32, header: u32, footer: u32) -> RgbaImage {
        let w = page.width();
        RgbaImage::from_fn(w, vh, |x, y| {
            // A 15-pixel track with the thumb inset 3 pixels from each side, as Chrome draws it.
            if x >= w - 15 {
                let thumb = offset * vh / page.height();
                let in_thumb = x >= w - 12 && x < w - 3 && y >= thumb && y < thumb + 40;
                return if in_thumb { Rgba([90, 90, 90, 255]) } else { Rgba([241, 241, 241, 255]) };
            }
            if y < header {
                return Rgba([20, 40, 200, 255]);
            }
            if y >= vh - footer {
                return Rgba([200, 40, 20, 255]);
            }
            *page.get_pixel(x, offset + y)
        })
    }

    fn expected_shifts(offsets: &[u32]) -> Vec<Option<usize>> {
        std::iter::once(None).chain(offsets.windows(2).map(|p| Some((p[1] - p[0]) as usize))).collect()
    }

    #[test]
    fn frames_with_sticky_bars_join_into_the_whole_page() {
        let (w, total, vh, header, footer) = (240, 1500, 400, 30, 20);
        let content = page(w, total);
        // Offsets as a browser scrolls them: steps of 260, the last one stopped where the page's end shows
        // just above the footer.
        let offsets = [0, 260, 520, 780, 1040, total - vh + footer];
        let frames: Vec<RgbaImage> = offsets.iter().map(|&o| view(&content, vh, o, header, footer)).collect();
        let out = stitch(&frames, Axis::Vertical, &expected_shifts(&offsets)).unwrap();
        // The header covers the page's first rows, as on screen; the footer follows the page's end once.
        assert_eq!(out.height(), total + footer, "the bars kept once, the page whole");
        // The scrollbar is left out: its thumb sits elsewhere in every frame.
        assert_eq!(out.width(), w - 18, "the 15-pixel scrollbar, its track and a little margin cut off");
        for y in [0, header - 1, header, header + 10, 700, 1119, 1120, total - 1] {
            for x in [0, 100, w - 19] {
                let want = if y < header { Rgba([20, 40, 200, 255]) } else { *content.get_pixel(x, y) };
                assert_eq!(*out.get_pixel(x, y), want, "pixel ({x}, {y})");
            }
        }
        assert_eq!(*out.get_pixel(5, out.height() - 1), Rgba([200, 40, 20, 255]), "the footer, once, at the end");
    }

    #[test]
    fn a_frame_that_did_not_move_ends_the_capture() {
        let content = page(200, 900);
        let a = view(&content, 300, 0, 0, 0);
        let b = view(&content, 300, 200, 0, 0);
        let out = stitch(&[a, b.clone(), b], Axis::Vertical, &[None, Some(200), Some(0)]).unwrap();
        assert_eq!(out.height(), 500);
        assert_eq!(*out.get_pixel(50, 450), *content.get_pixel(50, 450));
    }

    #[test]
    fn blank_stretches_fall_back_to_the_scroll_position() {
        // White except a dark line every 400 rows: the bottom of each frame looks like a still footer,
        // and many shifts match as well as any other.
        let content = RgbaImage::from_fn(200, 2000, |_, y| if y % 400 == 0 { Rgba([0, 0, 0, 255]) } else { Rgba([255, 255, 255, 255]) });
        let offsets = [0, 250, 500];
        let frames: Vec<RgbaImage> = offsets.iter().map(|&o| view(&content, 300, o, 0, 0)).collect();
        let out = stitch(&frames, Axis::Vertical, &expected_shifts(&offsets)).unwrap();
        assert_eq!(out.height(), 800);
        assert_eq!(*out.get_pixel(50, 400), Rgba([0, 0, 0, 255]), "the line at 400 lands at 400");
        assert_eq!(*out.get_pixel(50, 401), Rgba([255, 255, 255, 255]));
    }

    #[test]
    fn a_page_without_a_scrollbar_keeps_its_width() {
        let content = page(240, 1200);
        let offsets = [0u32, 300, 600];
        let frames: Vec<RgbaImage> = offsets.iter().map(|&o| imageops::crop_imm(&content, 0, o, 240, 400).to_image()).collect();
        let out = stitch(&frames, Axis::Vertical, &expected_shifts(&offsets)).unwrap();
        assert_eq!(out.dimensions(), (240, 1000));
    }

    #[test]
    fn horizontal_frames_join_side_by_side() {
        let wide = imageops::rotate270(&page(160, 1000));
        let offsets = [0u32, 300, 600];
        let frames: Vec<RgbaImage> = offsets.iter().map(|&o| imageops::crop_imm(&wide, o, 0, 400, 160).to_image()).collect();
        let out = stitch(&frames, Axis::Horizontal, &expected_shifts(&offsets)).unwrap();
        assert_eq!(out.dimensions(), (1000, 160));
        for x in [0, 299, 300, 700, 999] {
            assert_eq!(*out.get_pixel(x, 50), *wide.get_pixel(x, 50), "column {x}");
        }
    }

    /// A table beside a sidebar, under a header that scrolls away: every row of the table is 45 rows
    /// tall, 12 of them text that differs from row to row, the rest padding and a rule that are the same
    /// in every row. A static band of `sidebar` columns runs down the left.
    fn table(w: u32, h: u32, header: u32, sidebar: u32) -> RgbaImage {
        let text = page(w, h);
        RgbaImage::from_fn(w, h, |x, y| {
            if y < header {
                return Rgba([31, 41, 55, 255]);
            }
            if x < sidebar {
                return Rgba([229, 231, 235, 255]);
            }
            match (y - header) % 45 {
                0..12 => *text.get_pixel(x, y),
                44 => Rgba([241, 242, 244, 255]),
                _ => Rgba([255, 255, 255, 255]),
            }
        })
    }

    #[test]
    fn a_table_of_like_rows_joins_into_the_whole_page() {
        // Short shifts once won on the rows that repeat, which overlap most there: the frames came out
        // a few rows apart and the rest of the table was lost. The header that scrolled away changed the
        // left columns all alike, and they were cut off as if they were a scrollbar.
        let (w, total, vh) = (300, 1900, 400);
        let content = table(w, total, 48, 60);
        let offsets = [0, 300, 650, 1000, 1350, total - vh];
        let frames: Vec<RgbaImage> = offsets.iter().map(|&o| view(&content, vh, o, 0, 0)).collect();
        let out = stitch(&frames, Axis::Vertical, &expected_shifts(&offsets)).unwrap();
        assert_eq!(out.dimensions(), (w - 18, total), "the whole table, only the scrollbar cut off");
        for y in [0, 47, 48, 400, 1000, 1500, total - 1] {
            for x in [0, 30, 100, w - 19] {
                assert_eq!(*out.get_pixel(x, y), *content.get_pixel(x, y), "pixel ({x}, {y})");
            }
        }
    }

    #[test]
    fn a_long_thumb_is_still_cut_off() {
        // A page not much longer than the view has a long thumb: where it was and where it is cover
        // most of the track. Chrome's track, 15 columns with the thumb inset 3 from each side.
        let (w, total, vh) = (240, 1000, 400);
        let content = page(w, total);
        let thumb = vh * vh / total;
        let shot = |offset: u32| {
            RgbaImage::from_fn(w, vh, |x, y| {
                if x >= w - 15 {
                    let top = offset * vh / total;
                    let on = x >= w - 12 && x < w - 3 && y >= top && y < top + thumb;
                    return if on { Rgba([90, 90, 90, 255]) } else { Rgba([241, 241, 241, 255]) };
                }
                *content.get_pixel(x, offset + y)
            })
        };
        let offsets = [0u32, 300, total - vh];
        let frames: Vec<RgbaImage> = offsets.iter().map(|&o| shot(o)).collect();
        let out = stitch(&frames, Axis::Vertical, &expected_shifts(&offsets)).unwrap();
        assert_eq!(out.dimensions(), (w - 18, total));
    }
}
