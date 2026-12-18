//! GNOME / Mutter Wayland backend: Mutter ScreenCast (linked to a RemoteDesktop session, shared
//! with od-input) + a PipeWire stream kept open. No permission dialog.
//!
//! Limitations (GNOME Wayland):
//! - only the **primary monitor** is recorded; the coordinate space is that monitor in physical
//!   pixels with its top-left at (0,0); `displays()` returns just it, `all-screens` = primary;
//! - `active-window` falls back to the whole primary screen (`active_window()` is `None`: a
//!   normal Wayland client cannot learn other windows' geometry) — `screen_rect` is correct;
//! - `hide_self` cannot remove OpenDive's windows from the stream;
//! - GNOME shows its "screen is being shared" indicator while the session exists (created on
//!   first capture/input, kept for the life of the process).

pub mod session;

use crate::backend::Backend;
use crate::imaging::RawImage;
use crate::{DisplayInfo, Error, Exclusion, Rect, Result, WindowInfo};
use std::sync::Arc;

pub use session::{MutterSession, close_shared, mutter_available, shared};

pub struct GnomeScreen;

impl GnomeScreen {
    /// Cheap: only checks that Mutter's services exist; the session is created lazily.
    pub fn new() -> Result<Self> {
        if !mutter_available() {
            return Err(Error::Unavailable(
                "Mutter RemoteDesktop/ScreenCast D-Bus services not found (not a GNOME session?)"
                    .into(),
            ));
        }
        Ok(Self)
    }
}

/// Run `f` on the shared session; on failure with a dead session, re-create it and retry once.
pub fn with_session<T>(f: impl Fn(&Arc<MutterSession>) -> Result<T>) -> Result<T> {
    let s = shared()?;
    match f(&s) {
        Ok(v) => Ok(v),
        Err(e) if !s.alive() => {
            log::warn!("od-screen gnome: {e}; re-creating the Mutter session");
            session::invalidate(&s);
            f(&shared()?)
        }
        Err(e) => Err(e),
    }
}

impl Backend for GnomeScreen {
    fn name(&self) -> &'static str {
        "gnome-wayland"
    }

    fn displays(&self) -> Result<Vec<DisplayInfo>> {
        with_session(|s| {
            let (w, h) = s.size();
            Ok(vec![DisplayInfo {
                index: 0,
                name: s.monitor.connector.clone(),
                bounds: Rect::new(0, 0, w, h),
                scale_factor: s.monitor.scale,
                primary: true,
            }])
        })
    }

    fn active_window(&self, _ex: &Exclusion) -> Result<Option<WindowInfo>> {
        Ok(None)
    }

    fn grab(&self, rect: Rect) -> Result<RawImage> {
        let img = with_session(|s| s.frame())?;
        if rect == Rect::new(0, 0, img.width, img.height) {
            return Ok(img);
        }
        let mut out = RawImage::new_black(rect.width, rect.height);
        out.blit(
            &img.data,
            img.width,
            img.height,
            img.width as usize * 4,
            -(rect.x as i64),
            -(rect.y as i64),
        );
        Ok(out)
    }
}
