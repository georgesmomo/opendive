//! # od-screen
//!
//! Screen capture (per monitor / active window), downscale + encode, and cheap frame diffing
//! for OpenDive. Serves `ScreenApi` of `packages/core/src/contracts/platform.ts`.
//!
//! ## Model
//! [`Screen`] is a cheap-to-clone, `Send + Sync` handle. **All methods block** the calling thread
//! (a capture is a few ms to a few tens of ms); from Tauri call them from an `async` command via
//! `tauri::async_runtime::spawn_blocking` (never from a sync command, which runs on the main
//! thread). Concurrent calls are safe; they are serialised inside the backend.
//!
//! Coordinates are physical pixels of the virtual desktop (X11: root-window coordinates).
//!
//! ## Backends
//! | OS | backend | `hide_self` |
//! |---|---|---|
//! | Linux X11 | x11rb: RandR monitors, MIT-SHM `GetImage`, EWMH | excluded windows are skipped when choosing the `active-window` target; they cannot be removed from a screen grab (X11 has no per-window capture exclusion without a compositor) — hide the overlay or make it click-through/transparent |
//! | GNOME Wayland | Mutter `org.gnome.Mutter.ScreenCast` linked to a RemoteDesktop session (no permission dialog for unsandboxed apps) + PipeWire stream kept open, latest buffer held (see [`gnome`]). **Primary monitor only**, coordinates = that monitor (physical px, origin 0,0); `active-window` = whole primary screen (`active_window` is `None`); GNOME shows its screen-sharing indicator while the session lives | not possible (Mutter records the whole monitor) |
//! | Windows | `xcap` (DXGI/GDI) | excluded windows (HWNDs of this process) get `WDA_EXCLUDEFROMCAPTURE` |
//! | macOS | `xcap` (CoreGraphics) | excluded windows: use Tauri `set_content_protected(true)` (NSWindowSharingNone) |
//!
//! Linux selection ([`linux_backend`]): Wayland session (`XDG_SESSION_TYPE=wayland`, even when
//! the app itself runs on XWayland) + Mutter D-Bus services → GNOME; other Wayland compositors →
//! `Unsupported` (xdg-desktop-portal backend: future work); otherwise X11. Override with
//! `OPENDIVE_NATIVE_BACKEND=x11|gnome` (both crates) or `OPENDIVE_SCREEN_BACKEND=x11|gnome`.

mod backend;
pub mod coords;
pub mod imaging;
mod types;

#[cfg(target_os = "linux")]
pub mod x11;

#[cfg(all(target_os = "linux", feature = "gnome-wayland"))]
pub mod gnome;

#[cfg(any(target_os = "windows", target_os = "macos"))]
mod native;

/// Windows / macOS helpers shared with `od-input`: window list (front to back, physical px),
/// desktop scale (points → pixels; 1 on Windows), Screen Recording permission probe.
#[cfg(any(target_os = "windows", target_os = "macos"))]
pub use native::{desktop_scale, has_capture_permission, native_windows};

pub use types::*;

use backend::Backend;
use imaging::{RawImage, Thumb};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

/// Crate name, handy for logging / smoke tests.
pub const CRATE_NAME: &str = env!("CARGO_PKG_NAME");

#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// The feature does not exist on this OS / session type.
    #[error("unsupported: {0}")]
    Unsupported(String),
    /// The backend cannot start (no display server, service missing, …).
    #[error("unavailable: {0}")]
    Unavailable(String),
    /// The OS refused (missing Screen Recording permission, portal denied, …).
    #[error("permission denied: {0}")]
    PermissionDenied(String),
    #[error("invalid argument: {0}")]
    InvalidArgument(String),
    #[error("backend error: {0}")]
    Backend(String),
    #[error("encode error: {0}")]
    Encode(String),
}

/// Serialises as the display string so Tauri commands can return `Result<T, od_screen::Error>`.
impl serde::Serialize for Error {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

pub type Result<T> = std::result::Result<T, Error>;

struct State {
    thumbs: HashMap<CaptureTarget, Thumb>,
    exclusion: Exclusion,
    seq: u64,
}

struct Inner {
    backend: Box<dyn Backend>,
    state: Mutex<State>,
}

/// Stateful capture handle (cheap `Clone`, `Send + Sync`).
#[derive(Clone)]
pub struct Screen {
    inner: Arc<Inner>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

impl Screen {
    /// Pick the backend for the current session (see crate docs).
    pub fn new() -> Result<Self> {
        Ok(Self::from_backend(auto_backend()?))
    }

    fn from_backend(backend: Box<dyn Backend>) -> Self {
        log::info!("od-screen: using {} backend", backend.name());
        Self {
            inner: Arc::new(Inner {
                backend,
                state: Mutex::new(State {
                    thumbs: HashMap::new(),
                    exclusion: Exclusion::default(),
                    seq: 0,
                }),
            }),
        }
    }

    /// "x11", "gnome-wayland", "windows", "macos".
    pub fn backend_name(&self) -> &'static str {
        self.inner.backend.name()
    }

    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.inner.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Windows / pids that `hide_self` keeps out of captures (typically
    /// `Exclusion::own_process()` plus the panel/overlay window ids).
    pub fn set_exclusion(&self, ex: Exclusion) {
        self.inner.backend.set_exclusion(&ex);
        self.state().exclusion = ex;
    }

    pub fn displays(&self) -> Result<Vec<DisplayInfo>> {
        self.inner.backend.displays()
    }

    /// Focused window (OpenDive's own windows skipped when an exclusion is set).
    pub fn active_window(&self) -> Result<Option<WindowInfo>> {
        let ex = self.state().exclusion.clone();
        self.inner.backend.active_window(&ex)
    }

    /// Resolve the region and grab it.
    fn grab_target(
        &self,
        target: CaptureTarget,
        hide_self: bool,
    ) -> Result<(Rect, RawImage, Option<WindowInfo>)> {
        let b = &self.inner.backend;
        let ex = if hide_self {
            self.state().exclusion.clone()
        } else {
            Exclusion::default()
        };
        let displays = b.displays()?;
        let active = b.active_window(&ex).unwrap_or_else(|e| {
            log::debug!("od-screen: active window unavailable: {e}");
            None
        });
        let rect = resolve_target(target, &displays, active.as_ref())?;
        if target == CaptureTarget::ActiveWindow {
            if let Some(w) = &active {
                if let Some(r) = b.grab_window(w) {
                    let img = r?;
                    return Ok((w.bounds, img, active));
                }
            }
        }
        let img = b.grab(rect)?;
        Ok((rect, img, active))
    }

    /// Grab, diff, downscale, encode. See [`Frame`].
    pub fn capture(&self, opts: &CaptureOptions) -> Result<Frame> {
        let taken_at = now_ms();
        let (rect, img, active) = self.grab_target(opts.target, opts.hide_self.unwrap_or(false))?;
        let thumb = imaging::thumbnail(&img);
        let signature = imaging::signature(&thumb);
        let (change, seq) = {
            let mut st = self.state();
            let c = imaging::change_ratio(st.thumbs.get(&opts.target), &thumb);
            st.thumbs.insert(opts.target, thumb);
            st.seq += 1;
            (c, st.seq)
        };
        let img = imaging::downscale(img, opts.max_width)?;
        let bytes = imaging::encode(&img, opts.format, opts.quality)?;
        Ok(Frame {
            id: format!("f{seq}-{taken_at}"),
            taken_at,
            mime: opts.format.mime().to_string(),
            data_base64: imaging::base64(&bytes),
            width: img.width,
            height: img.height,
            screen_rect: rect,
            change_ratio: change,
            active_window: active,
            signature: Some(signature),
        })
    }

    /// Cheap probe: grab + diff against the last *captured* frame of that target (no encoding,
    /// does not update the reference). 1.0 if nothing was captured yet for that target.
    pub fn probe_change(&self, target: CaptureTarget) -> Result<f32> {
        let hide = !self.state().exclusion.is_empty();
        let (_, img, _) = self.grab_target(target, hide)?;
        let thumb = imaging::thumbnail(&img);
        Ok(imaging::change_ratio(
            self.state().thumbs.get(&target),
            &thumb,
        ))
    }

    /// Forget the reference frames (next capture reports change 1.0).
    pub fn reset_history(&self) {
        self.state().thumbs.clear();
    }
}

/// Region of the virtual desktop covered by `target`.
pub(crate) fn resolve_target(
    target: CaptureTarget,
    displays: &[DisplayInfo],
    active: Option<&WindowInfo>,
) -> Result<Rect> {
    if displays.is_empty() {
        return Err(Error::Unavailable("no display found".into()));
    }
    let primary = displays
        .iter()
        .find(|d| d.primary)
        .unwrap_or(&displays[0])
        .bounds;
    let desktop = displays
        .iter()
        .fold(Rect::default(), |a, d| a.union(&d.bounds));
    Ok(match target {
        CaptureTarget::PrimaryScreen => primary,
        CaptureTarget::AllScreens => desktop,
        CaptureTarget::Display(n) => displays
            .iter()
            .find(|d| d.index == n)
            .map(|d| d.bounds)
            .ok_or_else(|| {
                Error::InvalidArgument(format!("no display {n} (have {})", displays.len()))
            })?,
        CaptureTarget::ActiveWindow => match active.and_then(|w| w.bounds.intersect(&desktop)) {
            Some(r) => r,
            None => primary, // no focused window (desktop) → primary screen
        },
    })
}

/// Linux display-server backend family.
#[cfg(target_os = "linux")]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LinuxBackend {
    X11,
    GnomeWayland,
}

/// True for a Wayland login session (even if this process itself talks to XWayland).
#[cfg(target_os = "linux")]
pub fn wayland_session() -> bool {
    std::env::var("XDG_SESSION_TYPE").is_ok_and(|s| s == "wayland")
        || (std::env::var_os("WAYLAND_DISPLAY").is_some() && std::env::var_os("DISPLAY").is_none())
}

/// Pick the Linux backend. Overrides: `specific_env` (e.g. `OPENDIVE_SCREEN_BACKEND`) then
/// `OPENDIVE_NATIVE_BACKEND`, values `x11` | `gnome`. Otherwise: Wayland session + Mutter
/// services → GNOME; Wayland without Mutter → `Unsupported` (portal backend: future work);
/// else X11.
#[cfg(target_os = "linux")]
pub fn linux_backend(specific_env: &str) -> Result<LinuxBackend> {
    let forced = std::env::var(specific_env)
        .ok()
        .filter(|s| !s.is_empty())
        .or_else(|| {
            std::env::var("OPENDIVE_NATIVE_BACKEND")
                .ok()
                .filter(|s| !s.is_empty())
        });
    match forced.as_deref() {
        Some("x11") => return Ok(LinuxBackend::X11),
        Some("gnome") => return Ok(LinuxBackend::GnomeWayland),
        Some(o) => {
            return Err(Error::InvalidArgument(format!(
                "unknown backend {o:?} (x11|gnome)"
            )));
        }
        None => {}
    }
    if !wayland_session() {
        return Ok(LinuxBackend::X11);
    }
    #[cfg(feature = "gnome-wayland")]
    if gnome::mutter_available() {
        return Ok(LinuxBackend::GnomeWayland);
    }
    let desk = std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_else(|_| "unknown".into());
    Err(Error::Unsupported(format!(
        "Wayland compositor of desktop {desk:?} is not supported yet (only GNOME/Mutter is{}); \
         set OPENDIVE_NATIVE_BACKEND=x11 to use XWayland (only X11 apps visible/controllable)",
        if cfg!(feature = "gnome-wayland") {
            ""
        } else {
            ", and this build lacks the `gnome-wayland` feature"
        }
    )))
}

fn auto_backend() -> Result<Box<dyn Backend>> {
    #[cfg(target_os = "linux")]
    {
        match linux_backend("OPENDIVE_SCREEN_BACKEND")? {
            #[cfg(feature = "gnome-wayland")]
            LinuxBackend::GnomeWayland => Ok(Box::new(gnome::GnomeScreen::new()?)),
            #[cfg(not(feature = "gnome-wayland"))]
            LinuxBackend::GnomeWayland => Err(Error::Unsupported(
                "od-screen was built without the `gnome-wayland` feature".into(),
            )),
            LinuxBackend::X11 => Ok(Box::new(x11::X11Backend::new()?)),
        }
    }
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    {
        Ok(Box::new(native::NativeBackend::new()?))
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
    {
        Err(Error::Unsupported(
            "screen capture is not implemented on this OS".into(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU8, Ordering};

    /// 400×200 primary display at (0,0) + 200×100 display at (400,0). Pixel value = `shade`.
    struct Fake {
        shade: Arc<AtomicU8>,
    }
    impl Backend for Fake {
        fn name(&self) -> &'static str {
            "fake"
        }
        fn displays(&self) -> Result<Vec<DisplayInfo>> {
            Ok(vec![
                DisplayInfo {
                    index: 0,
                    name: "A".into(),
                    bounds: Rect::new(0, 0, 400, 200),
                    scale_factor: 1.0,
                    primary: true,
                },
                DisplayInfo {
                    index: 1,
                    name: "B".into(),
                    bounds: Rect::new(400, 0, 200, 100),
                    scale_factor: 2.0,
                    primary: false,
                },
            ])
        }
        fn active_window(&self, ex: &Exclusion) -> Result<Option<WindowInfo>> {
            let w = WindowInfo {
                id: "7".into(),
                title: "w".into(),
                app: "x".into(),
                pid: Some(1),
                bounds: Rect::new(350, 50, 100, 80),
                focused: true,
            };
            Ok((!ex.matches(&w)).then_some(w))
        }
        fn grab(&self, r: Rect) -> Result<RawImage> {
            let mut i = RawImage::new_black(r.width, r.height);
            let v = self.shade.load(Ordering::SeqCst);
            for px in i.data.chunks_exact_mut(4) {
                px[..3].copy_from_slice(&[v, v, v]);
            }
            Ok(i)
        }
    }

    fn screen() -> (Screen, Arc<AtomicU8>) {
        let shade = Arc::new(AtomicU8::new(10));
        (
            Screen::from_backend(Box::new(Fake {
                shade: shade.clone(),
            })),
            shade,
        )
    }

    #[test]
    fn resolve_targets() {
        let f = Fake {
            shade: Arc::new(AtomicU8::new(0)),
        };
        let d = f.displays().unwrap();
        let w = f.active_window(&Exclusion::default()).unwrap();
        assert_eq!(
            resolve_target(CaptureTarget::PrimaryScreen, &d, None).unwrap(),
            Rect::new(0, 0, 400, 200)
        );
        assert_eq!(
            resolve_target(CaptureTarget::AllScreens, &d, None).unwrap(),
            Rect::new(0, 0, 600, 200)
        );
        assert_eq!(
            resolve_target(CaptureTarget::Display(1), &d, None).unwrap(),
            Rect::new(400, 0, 200, 100)
        );
        assert!(matches!(
            resolve_target(CaptureTarget::Display(5), &d, None),
            Err(Error::InvalidArgument(_))
        ));
        assert_eq!(
            resolve_target(CaptureTarget::ActiveWindow, &d, w.as_ref()).unwrap(),
            Rect::new(350, 50, 100, 80)
        );
        assert_eq!(
            resolve_target(CaptureTarget::ActiveWindow, &d, None).unwrap(),
            Rect::new(0, 0, 400, 200)
        );
        // window partly off the desktop is clipped
        let mut off = w.clone().unwrap();
        off.bounds = Rect::new(-50, 150, 100, 100);
        assert_eq!(
            resolve_target(CaptureTarget::ActiveWindow, &d, Some(&off)).unwrap(),
            Rect::new(0, 150, 50, 50)
        );
    }

    #[test]
    fn capture_pipeline() {
        let (s, shade) = screen();
        let opts = CaptureOptions {
            target: CaptureTarget::AllScreens,
            max_width: 300,
            format: ImageFormat::Png,
            quality: 80,
            hide_self: None,
        };
        let f = s.capture(&opts).unwrap();
        assert_eq!((f.width, f.height), (300, 100));
        assert_eq!(f.screen_rect, Rect::new(0, 0, 600, 200));
        assert_eq!(f.change_ratio, 1.0);
        assert_eq!(f.mime, "image/png");
        assert_eq!(f.active_window.as_ref().unwrap().id, "7");
        use base64::Engine as _;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(&f.data_base64)
            .unwrap();
        let img = image::load_from_memory(&bytes).unwrap();
        assert_eq!((img.width(), img.height()), (300, 100));
        // static screen
        assert_eq!(s.probe_change(CaptureTarget::AllScreens).unwrap(), 0.0);
        // other target has no reference yet
        assert_eq!(s.probe_change(CaptureTarget::PrimaryScreen).unwrap(), 1.0);
        shade.store(200, Ordering::SeqCst);
        assert_eq!(s.probe_change(CaptureTarget::AllScreens).unwrap(), 1.0);
        // probe does not update the reference
        assert_eq!(s.probe_change(CaptureTarget::AllScreens).unwrap(), 1.0);
        let f2 = s.capture(&opts).unwrap();
        assert_eq!(f2.change_ratio, 1.0);
        assert_ne!(f2.id, f.id);
        assert_eq!(s.capture(&opts).unwrap().change_ratio, 0.0);
    }

    #[test]
    fn active_window_target_and_hide_self() {
        let (s, _) = screen();
        let opts = CaptureOptions {
            target: CaptureTarget::ActiveWindow,
            max_width: 1280,
            format: ImageFormat::Jpeg,
            quality: 70,
            hide_self: Some(true),
        };
        let f = s.capture(&opts).unwrap();
        assert_eq!(f.screen_rect, Rect::new(350, 50, 100, 80));
        assert_eq!((f.width, f.height), (100, 80)); // never upscaled
        s.set_exclusion(Exclusion {
            window_ids: vec!["7".into()],
            pids: vec![],
        });
        let f = s.capture(&opts).unwrap();
        assert!(f.active_window.is_none());
        assert_eq!(f.screen_rect, Rect::new(0, 0, 400, 200));
        // hide_self off → the window is visible again
        let f = s
            .capture(&CaptureOptions {
                hide_self: Some(false),
                ..opts
            })
            .unwrap();
        assert_eq!(f.active_window.unwrap().id, "7");
    }

    #[test]
    fn error_serializes_as_string() {
        assert_eq!(
            serde_json::to_value(Error::Unavailable("x".into())).unwrap(),
            serde_json::json!("unavailable: x")
        );
    }

    #[test]
    fn screen_is_send_sync_clone() {
        fn assert_t<T: Send + Sync + Clone + 'static>() {}
        assert_t::<Screen>();
    }
}
