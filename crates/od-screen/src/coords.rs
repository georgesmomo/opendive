//! Pure coordinate helpers shared by the Windows / macOS backends (compiled and tested everywhere).
//!
//! OpenDive coordinates are physical pixels of the virtual desktop. Windows (per-monitor DPI
//! aware v2) already works in physical pixels, so its desktop scale is 1. macOS CoreGraphics
//! works in points (global display space, origin top-left of the main display); we map
//! `pixels = points × S` with **one** desktop-wide factor `S` = backing scale of the main display.
//! That is exact when every display has the same scale (the common case: one display, or all
//! Retina); a secondary display with a different scale is resampled at capture time (see
//! [`crop_resample`]) and its input coordinates stay consistent, just at that display's own
//! density. One global factor keeps the mapped desktop contiguous and non-overlapping.

use crate::{Point, Rect};

/// Points (CoreGraphics global space) → physical pixels (rounded).
pub fn points_to_pixels(x: f64, y: f64, scale: f64) -> Point {
    let s = sane(scale);
    Point::new(clamp_i32(x * s), clamp_i32(y * s))
}

/// Physical pixels → points (fractional; CGEvent takes `f64`).
pub fn pixels_to_points(p: Point, scale: f64) -> (f64, f64) {
    let s = sane(scale);
    (p.x as f64 / s, p.y as f64 / s)
}

/// A rectangle in points → the enclosing-rounded rectangle in physical pixels.
pub fn rect_points_to_pixels(x: f64, y: f64, w: f64, h: f64, scale: f64) -> Rect {
    let s = sane(scale);
    let x0 = (x * s).round();
    let y0 = (y * s).round();
    let x1 = ((x + w) * s).round();
    let y1 = ((y + h) * s).round();
    Rect::new(
        clamp_i32(x0),
        clamp_i32(y0),
        (x1 - x0).max(0.0) as u32,
        (y1 - y0).max(0.0) as u32,
    )
}

fn sane(scale: f64) -> f64 {
    if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    }
}

fn clamp_i32(v: f64) -> i32 {
    v.round().clamp(i32::MIN as f64, i32::MAX as f64) as i32
}

/// Copy the region `(sx, sy, sw, sh)` (source pixels, may be fractional) of an RGBA image into a
/// new `out_w × out_h` **BGRA** buffer, nearest-neighbour. When the region is integral and
/// `sw == out_w`, `sh == out_h` this is an exact copy. Samples outside the source are black.
#[allow(clippy::too_many_arguments)]
pub fn crop_resample(
    rgba: &[u8],
    src_w: u32,
    src_h: u32,
    sx: f64,
    sy: f64,
    sw: f64,
    sh: f64,
    out_w: u32,
    out_h: u32,
) -> Vec<u8> {
    let mut out = vec![0u8; out_w as usize * out_h as usize * 4];
    if out_w == 0 || out_h == 0 || src_w == 0 || src_h == 0 {
        return out;
    }
    let kx = sw / out_w as f64;
    let ky = sh / out_h as f64;
    let stride = src_w as usize * 4;
    for oy in 0..out_h as usize {
        let fy = (sy + (oy as f64 + 0.5) * ky).floor();
        if fy < 0.0 || fy >= src_h as f64 {
            continue;
        }
        let row = &rgba[fy as usize * stride..fy as usize * stride + stride];
        let orow = &mut out[oy * out_w as usize * 4..(oy + 1) * out_w as usize * 4];
        for ox in 0..out_w as usize {
            let fx = (sx + (ox as f64 + 0.5) * kx).floor();
            if fx < 0.0 || fx >= src_w as f64 {
                continue;
            }
            let i = fx as usize * 4;
            let o = ox * 4;
            // RGBA → BGRA, opaque
            orow[o] = row[i + 2];
            orow[o + 1] = row[i + 1];
            orow[o + 2] = row[i];
            orow[o + 3] = 255;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn point_pixel_roundtrip() {
        assert_eq!(points_to_pixels(100.0, 50.5, 2.0), Point::new(200, 101));
        assert_eq!(points_to_pixels(-1440.0, 0.0, 2.0), Point::new(-2880, 0));
        assert_eq!(pixels_to_points(Point::new(201, -3), 2.0), (100.5, -1.5));
        assert_eq!(pixels_to_points(Point::new(7, 9), 1.0), (7.0, 9.0));
        // bogus scale falls back to 1
        assert_eq!(points_to_pixels(3.0, 4.0, 0.0), Point::new(3, 4));
        assert_eq!(pixels_to_points(Point::new(3, 4), f64::NAN), (3.0, 4.0));
        for s in [1.0, 1.5, 2.0, 3.0] {
            for p in [
                Point::new(0, 0),
                Point::new(1919, 1079),
                Point::new(-640, 333),
            ] {
                let (x, y) = pixels_to_points(p, s);
                assert_eq!(points_to_pixels(x, y, s), p, "scale {s}");
            }
        }
    }

    #[test]
    fn rect_mapping_is_contiguous() {
        // two side-by-side 1440×900 pt displays at 2x
        let a = rect_points_to_pixels(0.0, 0.0, 1440.0, 900.0, 2.0);
        let b = rect_points_to_pixels(1440.0, 0.0, 1440.0, 900.0, 2.0);
        assert_eq!(a, Rect::new(0, 0, 2880, 1800));
        assert_eq!(b, Rect::new(2880, 0, 2880, 1800));
        assert_eq!(a.right(), b.x as i64);
        assert_eq!(
            rect_points_to_pixels(10.25, 0.0, 100.5, 10.0, 2.0),
            Rect::new(21, 0, 201, 20)
        );
    }

    fn rgba(w: u32, h: u32) -> Vec<u8> {
        // pixel (x, y) = [x, y, 7, 255]
        let mut v = Vec::new();
        for y in 0..h {
            for x in 0..w {
                v.extend_from_slice(&[x as u8, y as u8, 7, 255]);
            }
        }
        v
    }

    #[test]
    fn crop_exact_copy_swaps_channels() {
        let src = rgba(8, 6);
        let out = crop_resample(&src, 8, 6, 2.0, 1.0, 3.0, 2.0, 3, 2);
        assert_eq!(out.len(), 3 * 2 * 4);
        // first output pixel = source (2,1) as BGRA
        assert_eq!(&out[0..4], &[7, 1, 2, 255]);
        // last = source (4,2)
        assert_eq!(&out[out.len() - 4..], &[7, 2, 4, 255]);
    }

    #[test]
    fn crop_downsamples_and_pads() {
        let src = rgba(8, 8);
        // 2x source density → half-size output picks every other pixel
        let out = crop_resample(&src, 8, 8, 0.0, 0.0, 8.0, 8.0, 4, 4);
        assert_eq!(&out[4..8], &[7, 1, 3, 255]); // (1,0) ← source (floor(1.5*2), floor(0.5*2)) = (3,1)
        // region hanging off the right edge → black
        let out = crop_resample(&src, 8, 8, 6.0, 0.0, 4.0, 1.0, 4, 1);
        assert_eq!(&out[0..4], &[7, 0, 6, 255]);
        assert_eq!(&out[8..16], &[0; 8]);
    }
}
