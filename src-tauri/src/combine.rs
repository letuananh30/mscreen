//! Combines screenshots into one picture. The library works out where each one goes and at what size, from the
//! layout the user picked: its own size by default (text stays exactly as captured), or enlarged to line up
//! with the others when the user asks the pictures to fit. Only the ones whose size changes are resampled.

use image::imageops::{self, FilterType};
use image::{Rgba, RgbaImage};

use crate::library::Result;

/// Biggest picture made: about 120 megapixels, 480 MB in memory while it is put together.
pub const MAX_PIXELS: u64 = 120_000_000;

/// Draws `images` on a `width` × `height` canvas of `background`, each with its top-left corner at `at` and the
/// size in `sizes`.
pub fn compose(
    images: &[RgbaImage],
    at: &[(u32, u32)],
    sizes: &[(u32, u32)],
    width: u32,
    height: u32,
    background: [u8; 4],
) -> Result<RgbaImage> {
    if images.len() < 2 {
        return Err("Pick two screenshots or more to combine".into());
    }
    if images.len() != at.len() || images.len() != sizes.len() {
        return Err("Each screenshot needs a place and a size in the layout".into());
    }
    if sizes.iter().any(|&(w, h)| w == 0 || h == 0) {
        return Err("A screenshot would be drawn at no size at all".into());
    }
    if width == 0 || height == 0 {
        return Err("The combined picture would be empty".into());
    }
    if u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err(format!(
            "The combined picture would be {width} × {height} pixels, too big to make; pick fewer screenshots or another layout"
        ));
    }
    for (&(x, y), &(w, h)) in at.iter().zip(sizes) {
        let fits = u64::from(x) + u64::from(w) <= u64::from(width) && u64::from(y) + u64::from(h) <= u64::from(height);
        if !fits {
            return Err("A screenshot would stick out of the combined picture".into());
        }
    }
    let mut canvas = RgbaImage::from_pixel(width, height, Rgba(background));
    for ((img, &(x, y)), &(w, h)) in images.iter().zip(at).zip(sizes) {
        if img.dimensions() == (w, h) {
            imageops::overlay(&mut canvas, img, i64::from(x), i64::from(y));
        } else {
            // Lanczos keeps the edges of text crisper than the faster filters when a screenshot is enlarged.
            let resized = imageops::resize(img, w, h, FilterType::Lanczos3);
            imageops::overlay(&mut canvas, &resized, i64::from(x), i64::from(y));
        }
    }
    Ok(canvas)
}

#[cfg(test)]
mod tests {
    use super::*;

    const RED: [u8; 4] = [255, 0, 0, 255];
    const BLUE: [u8; 4] = [0, 0, 255, 255];
    const WHITE: [u8; 4] = [255, 255, 255, 255];

    fn solid(w: u32, h: u32, c: [u8; 4]) -> RgbaImage {
        RgbaImage::from_pixel(w, h, Rgba(c))
    }

    #[test]
    fn places_each_picture_unscaled_on_the_background() {
        let out = compose(&[solid(4, 2, RED), solid(2, 4, BLUE)], &[(1, 2), (6, 1)], &[(4, 2), (2, 4)], 9, 6, WHITE).unwrap();
        assert_eq!(out.dimensions(), (9, 6));
        assert_eq!(out.get_pixel(0, 0).0, WHITE);
        assert_eq!(out.get_pixel(1, 2).0, RED);
        assert_eq!(out.get_pixel(4, 3).0, RED);
        assert_eq!(out.get_pixel(5, 3).0, WHITE);
        assert_eq!(out.get_pixel(6, 1).0, BLUE);
        assert_eq!(out.get_pixel(7, 4).0, BLUE);
        assert_eq!(out.get_pixel(8, 5).0, WHITE);
    }

    #[test]
    fn enlarges_a_picture_to_the_size_it_was_given() {
        // The small one doubled to line up with the tall one: no background left anywhere.
        let out = compose(&[solid(2, 1, RED), solid(3, 2, BLUE)], &[(0, 0), (4, 0)], &[(4, 2), (3, 2)], 7, 2, WHITE).unwrap();
        assert!(out.pixels().all(|p| p.0 != WHITE));
        assert_eq!(out.get_pixel(3, 1).0, RED);
        assert_eq!(out.get_pixel(4, 0).0, BLUE);
    }

    #[test]
    fn refuses_layouts_that_do_not_hold_every_picture() {
        let two = [solid(4, 4, RED), solid(4, 4, BLUE)];
        let at = [(0, 0), (4, 0)];
        let same = [(4, 4), (4, 4)];
        assert!(compose(&two[..1], &[(0, 0)], &[(4, 4)], 8, 4, WHITE).is_err());
        assert!(compose(&two, &[(0, 0)], &same, 8, 4, WHITE).is_err());
        assert!(compose(&two, &at, &[(4, 4)], 8, 4, WHITE).is_err());
        assert!(compose(&two, &[(0, 0), (5, 0)], &same, 8, 4, WHITE).is_err());
        assert!(compose(&two, &at, &[(4, 4), (5, 4)], 8, 4, WHITE).is_err());
        assert!(compose(&two, &at, &[(4, 4), (0, 4)], 8, 4, WHITE).is_err());
        assert!(compose(&two, &at, &same, 0, 4, WHITE).is_err());
        assert!(compose(&two, &at, &same, 20_000, 20_000, WHITE).is_err());
        assert!(compose(&two, &at, &same, 8, 4, WHITE).is_ok());
    }
}
