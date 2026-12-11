//! Combines screenshots into one picture. Each keeps its own pixels (nothing is scaled, so text stays as sharp
//! as it was captured); the library works out where each one goes from the layout the user picked.

use image::{imageops, Rgba, RgbaImage};

use crate::library::Result;

/// Biggest picture made: about 120 megapixels, 480 MB in memory while it is put together.
pub const MAX_PIXELS: u64 = 120_000_000;

/// Draws `images` on a `width` × `height` canvas of `background`, each with its top-left corner at `at`.
pub fn compose(images: &[RgbaImage], at: &[(u32, u32)], width: u32, height: u32, background: [u8; 4]) -> Result<RgbaImage> {
    if images.len() < 2 {
        return Err("Pick two screenshots or more to combine".into());
    }
    if images.len() != at.len() {
        return Err("Each screenshot needs a place in the layout".into());
    }
    if width == 0 || height == 0 {
        return Err("The combined picture would be empty".into());
    }
    if u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err(format!(
            "The combined picture would be {width} × {height} pixels, too big to make; pick fewer screenshots or another layout"
        ));
    }
    for (img, &(x, y)) in images.iter().zip(at) {
        let fits = u64::from(x) + u64::from(img.width()) <= u64::from(width)
            && u64::from(y) + u64::from(img.height()) <= u64::from(height);
        if !fits {
            return Err("A screenshot would stick out of the combined picture".into());
        }
    }
    let mut canvas = RgbaImage::from_pixel(width, height, Rgba(background));
    for (img, &(x, y)) in images.iter().zip(at) {
        imageops::overlay(&mut canvas, img, i64::from(x), i64::from(y));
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
        let out = compose(&[solid(4, 2, RED), solid(2, 4, BLUE)], &[(1, 2), (6, 1)], 9, 6, WHITE).unwrap();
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
    fn refuses_layouts_that_do_not_hold_every_picture() {
        let two = [solid(4, 4, RED), solid(4, 4, BLUE)];
        assert!(compose(&two[..1], &[(0, 0)], 8, 4, WHITE).is_err());
        assert!(compose(&two, &[(0, 0)], 8, 4, WHITE).is_err());
        assert!(compose(&two, &[(0, 0), (5, 0)], 8, 4, WHITE).is_err());
        assert!(compose(&two, &[(0, 0), (4, 0)], 0, 4, WHITE).is_err());
        assert!(compose(&two, &[(0, 0), (4, 0)], 20_000, 20_000, WHITE).is_err());
        assert!(compose(&two, &[(0, 0), (4, 0)], 8, 4, WHITE).is_ok());
    }
}
