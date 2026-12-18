//! Windows / macOS backend.
//!
//! * Monitors and pixel capture: `xcap` (Windows: GDI `BitBlt`; macOS: CoreGraphics
//!   `CGWindowListCreateImage`). Regions spanning several monitors are captured per monitor and
//!   composited; areas outside every monitor stay black.
//! * Window list / active window: native (Windows: `EnumWindows` via xcap + process image name;
//!   macOS: `CGWindowListCopyWindowInfo` + `NSWorkspace.frontmostApplication`), see `platform`.
//! * Coordinates: physical pixels. Windows is assumed per-monitor DPI aware v2 (Tauri sets it),
//!   so xcap already reports physical pixels. macOS reports points; they are mapped with
//!   [`crate::coords`] and the desktop-wide factor [`desktop_scale`].
//! * `hide_self`: Windows — every window of this process listed in the exclusion gets
//!   `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)` (Windows 10 2004+; re-applied before each
//!   grab so windows created later are covered; side effect: they are also hidden from the
//!   user's own screen sharing). macOS — the Tauri layer must call
//!   `set_content_protected(true)` (NSWindowSharingNone) on its overlay / panel windows;
//!   `CGWindowListCreateImage` then leaves them out.

#[cfg(target_os = "windows")]
#[path = "windows.rs"]
mod platform;

#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod platform;

pub use platform::{has_capture_permission, native_windows};

use crate::backend::Backend;
use crate::coords;
use crate::imaging::RawImage;
use crate::{DisplayInfo, Error, Exclusion, Rect, Result, WindowInfo};
use std::sync::Mutex;

pub(crate) fn xerr(e: xcap::XCapError) -> Error {
    Error::Backend(format!("xcap: {e}"))
}

struct Mon {
    monitor: xcap::Monitor,
    /// Bounds in the monitor API's own units (macOS points, Windows physical px).
    units: (f64, f64, u32, u32),
    /// Bounds in physical pixels of the virtual desktop.
    px: Rect,
    scale_factor: f64,
    primary: bool,
    name: String,
}

/// Desktop-wide factor points → physical pixels: 1 on Windows, the main display's backing scale
/// on macOS (see [`crate::coords`]).
pub fn desktop_scale() -> f64 {
    if cfg!(target_os = "windows") {
        return 1.0;
    }
    let Ok(all) = xcap::Monitor::all() else {
        return 1.0;
    };
    all.iter()
        .find(|m| m.is_primary().unwrap_or(false))
        .or(all.first())
        .and_then(|m| m.scale_factor().ok())
        .map(|s| s as f64)
        .filter(|s| s.is_finite() && *s > 0.0)
        .unwrap_or(1.0)
}

fn monitors() -> Result<(Vec<Mon>, f64)> {
    let all = xcap::Monitor::all().map_err(xerr)?;
    let mut out = Vec::with_capacity(all.len());
    for m in all {
        let (x, y, w, h) = (
            m.x().map_err(xerr)?,
            m.y().map_err(xerr)?,
            m.width().map_err(xerr)?,
            m.height().map_err(xerr)?,
        );
        let scale_factor = m.scale_factor().map(|s| s as f64).unwrap_or(1.0); // Windows: Err when not DPI aware
        let primary = m.is_primary().unwrap_or(false);
        let name = m
            .friendly_name()
            .ok()
            .filter(|s| !s.is_empty())
            .or_else(|| m.name().ok())
            .unwrap_or_default();
        out.push(Mon {
            monitor: m,
            units: (x as f64, y as f64, w, h),
            px: Rect::default(),
            scale_factor,
            primary,
            name,
        });
    }
    let s = if cfg!(target_os = "windows") {
        1.0
    } else {
        out.iter()
            .find(|m| m.primary)
            .or(out.first())
            .map(|m| m.scale_factor)
            .filter(|s| *s > 0.0)
            .unwrap_or(1.0)
    };
    for m in &mut out {
        let (x, y, w, h) = m.units;
        m.px = coords::rect_points_to_pixels(x, y, w as f64, h as f64, s);
    }
    Ok((out, s))
}

pub struct NativeBackend {
    exclusion: Mutex<Exclusion>,
}

impl NativeBackend {
    pub fn new() -> Result<Self> {
        let (m, _) = monitors()?;
        if m.is_empty() {
            return Err(Error::Unavailable("no display found".into()));
        }
        Ok(Self {
            exclusion: Mutex::new(Exclusion::default()),
        })
    }

    /// Capture `inter` (physical px, inside `m.px`) as BGRA `inter.width × inter.height`.
    fn grab_part(m: &Mon, inter: Rect, s: f64) -> Result<Vec<u8>> {
        // Requested region in monitor units, relative to the monitor origin.
        let ux0 = (inter.x as f64 - m.px.x as f64) / s;
        let uy0 = (inter.y as f64 - m.px.y as f64) / s;
        let ux1 = (inter.right() as f64 - m.px.x as f64) / s;
        let uy1 = (inter.bottom() as f64 - m.px.y as f64) / s;
        let rx0 = ux0.floor().max(0.0) as u32;
        let ry0 = uy0.floor().max(0.0) as u32;
        let rx1 = (ux1.ceil().max(0.0) as u32).min(m.units.2);
        let ry1 = (uy1.ceil().max(0.0) as u32).min(m.units.3);
        if rx1 <= rx0 || ry1 <= ry0 {
            return Ok(vec![0; inter.width as usize * inter.height as usize * 4]);
        }
        let img = m
            .monitor
            .capture_region(rx0, ry0, rx1 - rx0, ry1 - ry0)
            .map_err(capture_err)?;
        let (iw, ih) = (img.width(), img.height());
        if iw == 0 || ih == 0 {
            return Err(capture_err_msg("empty image"));
        }
        // Source pixels per monitor unit (2 on a Retina display, 1 on Windows).
        let kx = iw as f64 / (rx1 - rx0) as f64;
        let ky = ih as f64 / (ry1 - ry0) as f64;
        Ok(coords::crop_resample(
            img.as_raw(),
            iw,
            ih,
            (ux0 - rx0 as f64) * kx,
            (uy0 - ry0 as f64) * ky,
            (ux1 - ux0) * kx,
            (uy1 - uy0) * ky,
            inter.width,
            inter.height,
        ))
    }
}

fn capture_err(e: xcap::XCapError) -> Error {
    capture_err_msg(&e.to_string())
}

fn capture_err_msg(msg: &str) -> Error {
    if !has_capture_permission() {
        return permission_error();
    }
    Error::Backend(format!("screen capture failed: {msg}"))
}

pub(crate) fn permission_error() -> Error {
    Error::PermissionDenied(
        "Screen Recording permission missing: System Settings > Privacy & Security > \
         Screen & System Audio Recording, enable OpenDive, then restart it"
            .into(),
    )
}

impl Backend for NativeBackend {
    fn name(&self) -> &'static str {
        if cfg!(target_os = "windows") {
            "windows"
        } else {
            "macos"
        }
    }

    fn displays(&self) -> Result<Vec<DisplayInfo>> {
        let (mons, _) = monitors()?;
        let mut out: Vec<DisplayInfo> = mons
            .into_iter()
            .map(|m| DisplayInfo {
                index: 0,
                name: m.name,
                bounds: m.px,
                scale_factor: m.scale_factor,
                primary: m.primary,
            })
            .collect();
        crate::backend::normalize_displays(&mut out);
        Ok(out)
    }

    fn active_window(&self, ex: &Exclusion) -> Result<Option<WindowInfo>> {
        Ok(pick_active(native_windows()?, ex))
    }

    fn grab(&self, rect: Rect) -> Result<RawImage> {
        if !has_capture_permission() {
            return Err(permission_error());
        }
        {
            let ex = self.exclusion.lock().unwrap_or_else(|e| e.into_inner());
            if !ex.is_empty() {
                platform::apply_exclusion(&ex);
            }
        }
        let (mons, s) = monitors()?;
        let mut full = RawImage::new_black(rect.width, rect.height);
        for m in &mons {
            let Some(inter) = rect.intersect(&m.px) else {
                continue;
            };
            let part = Self::grab_part(m, inter, s)?;
            full.blit(
                &part,
                inter.width,
                inter.height,
                inter.width as usize * 4,
                (inter.x - rect.x) as i64,
                (inter.y - rect.y) as i64,
            );
        }
        Ok(full)
    }

    fn set_exclusion(&self, ex: &Exclusion) {
        platform::apply_exclusion(ex);
        *self.exclusion.lock().unwrap_or_else(|e| e.into_inner()) = ex.clone();
    }
}

/// The focused window; when it is excluded (OpenDive's own panel), the front-most
/// non-excluded window instead (what the user sees behind the panel).
fn pick_active(wins: Vec<WindowInfo>, ex: &Exclusion) -> Option<WindowInfo> {
    let focused = wins.iter().position(|w| w.focused)?;
    if !ex.matches(&wins[focused]) {
        return wins.into_iter().nth(focused);
    }
    wins.into_iter().find(|w| !ex.matches(w))
}
