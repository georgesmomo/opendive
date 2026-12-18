//! X11 backend: RandR monitors, MIT-SHM `GetImage` (falls back to core `GetImage`), EWMH.

pub mod wm;

use crate::backend::Backend;
use crate::imaging::RawImage;
use crate::{DisplayInfo, Error, Exclusion, Rect, Result, WindowInfo};
use std::sync::{Arc, Mutex};
use wm::{Wm, xerr};
use x11rb::connection::Connection;
use x11rb::protocol::randr::ConnectionExt as _;
use x11rb::protocol::shm::{self, ConnectionExt as _};
use x11rb::protocol::xproto::{self, ConnectionExt as _, ImageFormat};

struct ShmSeg {
    seg: u32,
    map: memmap2::MmapMut,
}

pub struct X11Backend {
    wm: Wm,
    shm: Option<Mutex<Option<ShmSeg>>>,
}

impl X11Backend {
    pub fn new() -> Result<Self> {
        let wm = Wm::connect()?;
        let conn = &*wm.conn;
        let setup = conn.setup();
        let screen = &setup.roots[wm.screen];
        let fmt_ok = setup.image_byte_order == xproto::ImageOrder::LSB_FIRST
            && setup
                .pixmap_formats
                .iter()
                .any(|f| f.depth == screen.root_depth && f.bits_per_pixel == 32);
        if !fmt_ok || screen.root_depth < 24 {
            return Err(Error::Unavailable(format!(
                "unsupported X11 pixel format (depth {}, need 24/32-bit little-endian)",
                screen.root_depth
            )));
        }
        let shm_ok = conn
            .shm_query_version()
            .ok()
            .and_then(|c| c.reply().ok())
            .is_some_and(|v| (v.major_version, v.minor_version) >= (1, 2))
            && std::env::var_os("OPENDIVE_X11_NO_SHM").is_none();
        log::debug!(
            "od-screen x11: MIT-SHM fd passing {}",
            if shm_ok { "enabled" } else { "unavailable" }
        );
        Ok(Self {
            wm,
            shm: shm_ok.then(|| Mutex::new(None)),
        })
    }

    pub fn wm(&self) -> &Wm {
        &self.wm
    }

    fn root_rect(&self) -> Rect {
        let s = &self.wm.conn.setup().roots[self.wm.screen];
        Rect::new(0, 0, s.width_in_pixels as u32, s.height_in_pixels as u32)
    }

    fn grab_shm(&self, m: &Mutex<Option<ShmSeg>>, r: Rect) -> Result<RawImage> {
        let conn = &*self.wm.conn;
        let need = r.width as usize * r.height as usize * 4;
        let mut g = m.lock().unwrap_or_else(|e| e.into_inner());
        if g.as_ref().is_none_or(|s| s.map.len() < need) {
            if let Some(old) = g.take() {
                let _ = conn.shm_detach(old.seg);
            }
            // Allocate a bit more than the current request to avoid churn (whole root at most).
            let root = self.root_rect();
            let size = need.max(root.width as usize * root.height as usize * 4);
            let seg = conn.generate_id().map_err(xerr)?;
            let rep = conn
                .shm_create_segment(seg, size as u32, false)
                .map_err(xerr)?
                .reply()
                .map_err(xerr)?;
            let file = std::fs::File::from(rep.shm_fd);
            // SAFETY: the segment is private to this connection; the server only writes into it
            // during our (serialised, mutex-guarded) GetImage requests.
            let map = unsafe { memmap2::MmapOptions::new().len(size).map_mut(&file) }
                .map_err(|e| Error::Backend(format!("mmap shm: {e}")))?;
            *g = Some(ShmSeg { seg, map });
        }
        let s = g.as_ref().expect("segment");
        let rep = shm::get_image(
            conn,
            self.wm.root,
            r.x as i16,
            r.y as i16,
            r.width as u16,
            r.height as u16,
            !0,
            ImageFormat::Z_PIXMAP.into(),
            s.seg,
            0,
        )
        .map_err(xerr)?
        .reply()
        .map_err(xerr)?;
        if (rep.size as usize) < need {
            return Err(Error::Backend(format!(
                "short SHM image: {} < {need}",
                rep.size
            )));
        }
        Ok(RawImage {
            width: r.width,
            height: r.height,
            data: s.map[..need].to_vec(),
        })
    }

    fn grab_core(&self, r: Rect) -> Result<RawImage> {
        let rep = self
            .wm
            .conn
            .get_image(
                ImageFormat::Z_PIXMAP,
                self.wm.root,
                r.x as i16,
                r.y as i16,
                r.width as u16,
                r.height as u16,
                !0,
            )
            .map_err(xerr)?
            .reply()
            .map_err(xerr)?;
        let need = r.width as usize * r.height as usize * 4;
        if rep.data.len() < need {
            return Err(Error::Backend("short X11 image".into()));
        }
        let mut data = rep.data;
        data.truncate(need);
        Ok(RawImage {
            width: r.width,
            height: r.height,
            data,
        })
    }
}

impl Backend for X11Backend {
    fn name(&self) -> &'static str {
        "x11"
    }

    fn displays(&self) -> Result<Vec<DisplayInfo>> {
        let conn = &*self.wm.conn;
        let scale = self.wm.scale_factor();
        let mons = conn
            .randr_get_monitors(self.wm.root, true)
            .ok()
            .and_then(|c| c.reply().ok());
        let mut out: Vec<DisplayInfo> = match mons {
            Some(m) if !m.monitors.is_empty() => m
                .monitors
                .iter()
                .map(|mi| {
                    let name = conn
                        .get_atom_name(mi.name)
                        .ok()
                        .and_then(|c| c.reply().ok())
                        .map(|r| String::from_utf8_lossy(&r.name).into_owned())
                        .unwrap_or_default();
                    DisplayInfo {
                        index: 0,
                        name,
                        bounds: Rect::new(
                            mi.x as i32,
                            mi.y as i32,
                            mi.width as u32,
                            mi.height as u32,
                        ),
                        scale_factor: scale,
                        primary: mi.primary,
                    }
                })
                .collect(),
            _ => vec![DisplayInfo {
                index: 0,
                name: "screen".into(),
                bounds: self.root_rect(),
                scale_factor: scale,
                primary: true,
            }],
        };
        crate::backend::normalize_displays(&mut out);
        Ok(out)
    }

    fn active_window(&self, ex: &Exclusion) -> Result<Option<WindowInfo>> {
        self.wm.active_window(ex)
    }

    fn grab(&self, rect: Rect) -> Result<RawImage> {
        let Some(clip) = rect.intersect(&self.root_rect()) else {
            return Ok(RawImage::new_black(rect.width, rect.height));
        };
        let part = match &self.shm {
            Some(m) => match self.grab_shm(m, clip) {
                Ok(i) => i,
                Err(e) => {
                    log::warn!("od-screen x11: SHM grab failed ({e}), using core GetImage");
                    self.grab_core(clip)?
                }
            },
            None => self.grab_core(clip)?,
        };
        if clip == rect {
            return Ok(part);
        }
        let mut full = RawImage::new_black(rect.width, rect.height);
        full.blit(
            &part.data,
            part.width,
            part.height,
            part.width as usize * 4,
            (clip.x - rect.x) as i64,
            (clip.y - rect.y) as i64,
        );
        Ok(full)
    }
}

impl Drop for X11Backend {
    fn drop(&mut self) {
        if let Some(m) = &self.shm {
            if let Some(s) = m.lock().unwrap_or_else(|e| e.into_inner()).take() {
                let _ = self.wm.conn.shm_detach(s.seg);
                let _ = self.wm.conn.flush();
            }
        }
    }
}

/// Shared connection helper for other crates (od-input) that want the same EWMH logic.
pub fn connect_wm() -> Result<Arc<Wm>> {
    Ok(Arc::new(Wm::connect()?))
}
