//! Pixel buffers, downscaling, encoding and the cheap change detector.

use crate::{Error, ImageFormat, Result};
use base64::Engine as _;

/// A tightly packed BGRA (alpha ignored / opaque) image, `stride == width * 4`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RawImage {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

impl RawImage {
    pub fn new_black(width: u32, height: u32) -> Self {
        let mut data = vec![0u8; width as usize * height as usize * 4];
        for px in data.chunks_exact_mut(4) {
            px[3] = 255;
        }
        Self {
            width,
            height,
            data,
        }
    }

    /// Copy `src` (BGRA rows with `src_stride` bytes) into this image at (dx, dy), clipped.
    pub fn blit(
        &mut self,
        src: &[u8],
        src_w: u32,
        src_h: u32,
        src_stride: usize,
        dx: i64,
        dy: i64,
    ) {
        let x0 = dx.max(0);
        let y0 = dy.max(0);
        let x1 = (dx + src_w as i64).min(self.width as i64);
        let y1 = (dy + src_h as i64).min(self.height as i64);
        if x1 <= x0 || y1 <= y0 {
            return;
        }
        let row_bytes = (x1 - x0) as usize * 4;
        for y in y0..y1 {
            let sy = (y - dy) as usize;
            let sx = (x0 - dx) as usize;
            let s = sy * src_stride + sx * 4;
            let d = (y as usize * self.width as usize + x0 as usize) * 4;
            self.data[d..d + row_bytes].copy_from_slice(&src[s..s + row_bytes]);
        }
    }
}

/// Output size for a `w`×`h` source limited to `max_width` (0 = unlimited). Never upscales,
/// keeps the aspect ratio, never returns a zero dimension.
pub fn scaled_size(w: u32, h: u32, max_width: u32) -> (u32, u32) {
    if max_width == 0 || w <= max_width {
        return (w.max(1), h.max(1));
    }
    let nh = ((h as u64 * max_width as u64 + w as u64 / 2) / w as u64).max(1) as u32;
    (max_width, nh)
}

/// Downscale (CatmullRom convolution, SIMD) to `max_width`; returns the input untouched if small enough.
pub fn downscale(img: RawImage, max_width: u32) -> Result<RawImage> {
    use fast_image_resize as fr;
    let (nw, nh) = scaled_size(img.width, img.height, max_width);
    if nw == img.width && nh == img.height {
        return Ok(img);
    }
    let src = fr::images::ImageRef::new(img.width, img.height, &img.data, fr::PixelType::U8x4)
        .map_err(|e| Error::Encode(format!("resize source: {e}")))?;
    let mut dst = fr::images::Image::new(nw, nh, fr::PixelType::U8x4);
    let opts = fr::ResizeOptions::new()
        .resize_alg(fr::ResizeAlg::Convolution(fr::FilterType::CatmullRom))
        .use_alpha(false);
    fr::Resizer::new()
        .resize(&src, &mut dst, &opts)
        .map_err(|e| Error::Encode(format!("resize: {e}")))?;
    Ok(RawImage {
        width: nw,
        height: nh,
        data: dst.into_vec(),
    })
}

fn bgra_to_rgb(img: &RawImage) -> Vec<u8> {
    let mut out = Vec::with_capacity(img.width as usize * img.height as usize * 3);
    for px in img.data.chunks_exact(4) {
        out.extend_from_slice(&[px[2], px[1], px[0]]);
    }
    out
}

/// Encode to the requested format. `quality` 1..100 (png ignores it).
pub fn encode(img: &RawImage, format: ImageFormat, quality: u32) -> Result<Vec<u8>> {
    let q = quality.clamp(1, 100) as u8;
    let mut out = Vec::new();
    match format {
        ImageFormat::Jpeg => {
            if img.width > u16::MAX as u32 || img.height > u16::MAX as u32 {
                return Err(Error::Encode("image too large for JPEG".into()));
            }
            let enc = jpeg_encoder::Encoder::new(&mut out, q);
            enc.encode(
                &img.data,
                img.width as u16,
                img.height as u16,
                jpeg_encoder::ColorType::Bgra,
            )
            .map_err(|e| Error::Encode(format!("jpeg: {e}")))?;
        }
        ImageFormat::Png => {
            let rgb = bgra_to_rgb(img);
            let mut enc = png::Encoder::new(&mut out, img.width, img.height);
            enc.set_color(png::ColorType::Rgb);
            enc.set_depth(png::BitDepth::Eight);
            enc.set_compression(png::Compression::Fast);
            let mut w = enc
                .write_header()
                .map_err(|e| Error::Encode(format!("png: {e}")))?;
            w.write_image_data(&rgb)
                .map_err(|e| Error::Encode(format!("png: {e}")))?;
            w.finish().map_err(|e| Error::Encode(format!("png: {e}")))?;
        }
        ImageFormat::Webp => {
            let rgb = bgra_to_rgb(img);
            let mut enc = image_webp::WebPEncoder::new(&mut out);
            let mut params = image_webp::EncoderParams::default();
            // quality 100 = lossless, otherwise lossy VP8 at that quality.
            params.use_lossy = q < 100;
            params.lossy_quality = q;
            enc.set_params(params);
            enc.encode(&rgb, img.width, img.height, image_webp::ColorType::Rgb8)
                .map_err(|e| Error::Encode(format!("webp: {e}")))?;
        }
    }
    Ok(out)
}

pub fn base64(data: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(data)
}

/// Width of the grayscale thumbnail used for change detection.
pub const THUMB_WIDTH: u32 = 192;
/// Per-pixel luma difference (0..255) a thumbnail pixel must exceed to count as changed.
pub const DIFF_TOLERANCE: u8 = 10;

/// Small grayscale area-averaged thumbnail (change detection only).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Thumb {
    pub width: u32,
    pub height: u32,
    /// Size of the source image it was computed from (a size change = full change).
    pub src: (u32, u32),
    pub px: Vec<u8>,
}

/// Thumbnail of a BGRA buffer with arbitrary stride. Samples every second source pixel of
/// every second row (enough for an area average, 4× cheaper).
pub fn thumbnail_strided(data: &[u8], w: u32, h: u32, stride: usize) -> Thumb {
    let tw = THUMB_WIDTH.min(w).max(1);
    let th = ((h as u64 * tw as u64 / w.max(1) as u64) as u32).clamp(1, h.max(1));
    let mut sums = vec![0u32; tw as usize * th as usize];
    let mut counts = vec![0u32; tw as usize * th as usize];
    // Precompute column -> thumb column.
    let col_map: Vec<u32> = (0..w)
        .map(|x| (x as u64 * tw as u64 / w as u64) as u32)
        .collect();
    let step = if w >= 2 * THUMB_WIDTH { 2 } else { 1 };
    let mut y = 0;
    while y < h {
        let ty = (y as u64 * th as u64 / h as u64) as usize;
        let row = &data[y as usize * stride..];
        let base = ty * tw as usize;
        let mut x = 0;
        while x < w {
            let i = x as usize * 4;
            let (b, g, r) = (row[i] as u32, row[i + 1] as u32, row[i + 2] as u32);
            let l = (r * 77 + g * 150 + b * 29) >> 8;
            let t = base + col_map[x as usize] as usize;
            sums[t] += l;
            counts[t] += 1;
            x += step;
        }
        y += step;
    }
    let px = sums
        .iter()
        .zip(&counts)
        .map(|(s, c)| if *c == 0 { 0 } else { (s / c) as u8 })
        .collect();
    Thumb {
        width: tw,
        height: th,
        src: (w, h),
        px,
    }
}

pub fn thumbnail(img: &RawImage) -> Thumb {
    thumbnail_strided(&img.data, img.width, img.height, img.width as usize * 4)
}

/// Compact description of what is on screen, for "have I been here before" comparisons by the agent:
/// `"<w>x<h>:<base64 of the luma thumbnail>"` (192 px wide, ~28 KB). Compared pixel by pixel with
/// the same tolerance as [`change_ratio`]. A first version averaged 32×18 cells to 16 levels: a
/// scrolled page of text (white background, small text) changed no cell by more than a level, so
/// every action was reported as "no change" (seen in the sandbox with Firefox on 18 Dec).
pub fn signature(t: &Thumb) -> String {
    format!("{}x{}:{}", t.width, t.height, base64(&t.px))
}

/// Share (0..1) of thumbnail pixels whose luma differs by more than [`DIFF_TOLERANCE`].
/// Different geometry = 1.0.
pub fn change_ratio(prev: Option<&Thumb>, cur: &Thumb) -> f32 {
    let Some(prev) = prev else { return 1.0 };
    if prev.src != cur.src || prev.width != cur.width || prev.height != cur.height {
        return 1.0;
    }
    let changed = prev
        .px
        .iter()
        .zip(&cur.px)
        .filter(|(a, b)| a.abs_diff(**b) > DIFF_TOLERANCE)
        .count();
    changed as f32 / cur.px.len().max(1) as f32
}

#[cfg(test)]
mod tests {
    use super::*;

    fn solid(w: u32, h: u32, v: u8) -> RawImage {
        let mut i = RawImage::new_black(w, h);
        for px in i.data.chunks_exact_mut(4) {
            px[0] = v;
            px[1] = v;
            px[2] = v;
        }
        i
    }
    fn fill(img: &mut RawImage, x: u32, y: u32, w: u32, h: u32, v: u8) {
        for yy in y..y + h {
            for xx in x..x + w {
                let i = ((yy * img.width + xx) * 4) as usize;
                img.data[i..i + 3].copy_from_slice(&[v, v, v]);
            }
        }
    }

    #[test]
    fn scaled_size_rules() {
        assert_eq!(scaled_size(1920, 1080, 1280), (1280, 720));
        assert_eq!(scaled_size(800, 600, 1280), (800, 600)); // never upscale
        assert_eq!(scaled_size(1920, 1080, 0), (1920, 1080));
        assert_eq!(scaled_size(3840, 1, 100), (100, 1));
        assert_eq!(scaled_size(1000, 333, 500), (500, 167));
        assert_eq!(scaled_size(5760, 1080, 1280), (1280, 240));
    }

    #[test]
    fn downscale_keeps_content() {
        let mut img = solid(400, 200, 0);
        fill(&mut img, 0, 0, 200, 200, 255); // left half white
        let out = downscale(img, 100).unwrap();
        assert_eq!((out.width, out.height), (100, 50));
        let px = |x: u32, y: u32| out.data[((y * 100 + x) * 4) as usize];
        assert!(px(10, 25) > 240 && px(90, 25) < 15);
        let small = solid(50, 50, 9);
        assert_eq!(downscale(small.clone(), 100).unwrap(), small);
    }

    #[test]
    fn encoders_produce_valid_images() {
        let mut img = solid(64, 48, 30);
        fill(&mut img, 10, 10, 20, 20, 220);
        for (fmt, ifmt) in [
            (ImageFormat::Jpeg, image::ImageFormat::Jpeg),
            (ImageFormat::Png, image::ImageFormat::Png),
            (ImageFormat::Webp, image::ImageFormat::WebP),
        ] {
            for q in [60, 100] {
                let bytes = encode(&img, fmt, q).unwrap();
                let dec = image::load_from_memory_with_format(&bytes, ifmt)
                    .unwrap()
                    .to_rgb8();
                assert_eq!(dec.dimensions(), (64, 48), "{fmt:?}");
                let p = dec.get_pixel(20, 20).0;
                assert!(p[0] > 180, "{fmt:?} q{q} {p:?}");
                let p = dec.get_pixel(50, 40).0;
                assert!(p[0] < 70, "{fmt:?} q{q} {p:?}");
            }
        }
    }

    #[test]
    fn blit_clips() {
        let mut dst = RawImage::new_black(10, 10);
        let src = solid(4, 4, 200);
        dst.blit(&src.data, 4, 4, 16, 8, -2);
        assert_eq!(dst.data[((0 * 10 + 8) * 4) as usize], 200);
        assert_eq!(dst.data[((1 * 10 + 9) * 4) as usize], 200);
        assert_eq!(dst.data[((2 * 10 + 9) * 4) as usize], 0);
        assert_eq!(dst.data[((0 * 10 + 7) * 4) as usize], 0);
    }

    #[test]
    fn identical_frames_are_zero_and_first_is_one() {
        let a = thumbnail(&solid(1920, 1080, 100));
        assert_eq!((a.width, a.height), (THUMB_WIDTH, 108));
        assert_eq!(change_ratio(None, &a), 1.0);
        assert_eq!(change_ratio(Some(&a), &a.clone()), 0.0);
    }

    #[test]
    fn blinking_cursor_and_noise_stay_under_one_percent() {
        // A text-like screen.
        let mut base = solid(1920, 1080, 250);
        for line in 0..40 {
            for word in 0..12 {
                fill(&mut base, 40 + word * 150, 30 + line * 26, 110, 12, 30);
            }
        }
        let t0 = thumbnail(&base);
        // Blinking caret: 2×18 px black bar.
        let mut caret = base.clone();
        fill(&mut caret, 963, 500, 2, 18, 0);
        let r = change_ratio(Some(&t0), &thumbnail(&caret));
        assert!(r < 0.01, "caret {r}");
        // Subpixel / dithering noise of ±3 levels everywhere.
        let mut noisy = base.clone();
        for (i, px) in noisy.data.chunks_exact_mut(4).enumerate() {
            let d = (i % 7) as i16 - 3;
            for c in &mut px[..3] {
                *c = (*c as i16 + d).clamp(0, 255) as u8;
            }
        }
        let r = change_ratio(Some(&t0), &thumbnail(&noisy));
        assert!(r < 0.01, "noise {r}");
    }

    #[test]
    fn opening_a_window_is_detected() {
        let base = solid(1920, 1080, 74);
        let mut win = base.clone();
        fill(&mut win, 400, 300, 640, 400, 255);
        let r = change_ratio(Some(&thumbnail(&base)), &thumbnail(&win));
        let expected = (640.0 * 400.0) / (1920.0 * 1080.0);
        assert!((r - expected).abs() < 0.02, "{r} vs {expected}");
        // geometry change = full change
        assert_eq!(
            change_ratio(Some(&thumbnail(&base)), &thumbnail(&solid(1280, 1024, 74))),
            1.0
        );
    }

    #[test]
    fn tiny_images() {
        let t = thumbnail(&solid(1, 1, 5));
        assert_eq!((t.width, t.height), (1, 1));
        let t = thumbnail(&solid(300, 1, 5));
        assert_eq!(t.height, 1);
    }

    #[test]
    fn signature_is_the_luma_thumbnail() {
        let t = thumbnail(&solid(1920, 1080, 200));
        let s = signature(&t);
        assert!(s.starts_with("192x108:"), "{}", &s[..20]);
        assert_eq!(s.len(), 8 + base64(&t.px).len());
        assert_ne!(s, signature(&thumbnail(&solid(1920, 1080, 20))));
    }
}
