//! Screen capture (od-screen). The `Screen` handle is created lazily on a
//! blocking thread (the GNOME backend opens D-Bus/PipeWire) and kept in state.
//! OpenDive's own windows are excluded (`hideSelf`) by process id.

use crate::error::{CmdError, CmdResult, blocking};
use od_screen::{CaptureOptions, CaptureTarget, DisplayInfo, Exclusion, Frame, Screen};
use std::sync::{Arc, Mutex};
use tauri::State;

#[derive(Default)]
pub struct ScreenState {
    screen: Mutex<Option<Screen>>,
}

pub type ScreenHandle = Arc<ScreenState>;

pub fn map_err(e: od_screen::Error) -> CmdError {
    use od_screen::Error::*;
    let code = match &e {
        Unsupported(_) => "unsupported",
        Unavailable(_) => "not-available",
        PermissionDenied(_) => "permission",
        InvalidArgument(_) => "invalid-input",
        Backend(_) | Encode(_) => "internal",
    };
    CmdError::new(code, format!("screen: {e}"))
}

impl ScreenState {
    pub fn get(&self) -> CmdResult<Screen> {
        let mut g = self.screen.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(s) = g.as_ref() {
            return Ok(s.clone());
        }
        let s = Screen::new().map_err(map_err)?;
        s.set_exclusion(Exclusion::own_process());
        *g = Some(s.clone());
        Ok(s)
    }
}

#[tauri::command]
pub async fn screen_capture(
    state: State<'_, ScreenHandle>,
    opts: CaptureOptions,
) -> CmdResult<Frame> {
    let st = state.inner().clone();
    blocking(move || st.get()?.capture(&opts).map_err(map_err)).await
}

#[tauri::command]
pub async fn screen_probe_change(
    state: State<'_, ScreenHandle>,
    target: CaptureTarget,
) -> CmdResult<f32> {
    let st = state.inner().clone();
    blocking(move || st.get()?.probe_change(target).map_err(map_err)).await
}

#[tauri::command]
pub async fn screen_displays(state: State<'_, ScreenHandle>) -> CmdResult<Vec<DisplayInfo>> {
    let st = state.inner().clone();
    blocking(move || st.get()?.displays().map_err(map_err)).await
}

/// Which capture backend is in use (`x11`, `gnome-wayland`, `windows`, `macos`).
#[tauri::command]
pub async fn screen_backend(state: State<'_, ScreenHandle>) -> CmdResult<String> {
    let st = state.inner().clone();
    blocking(move || Ok(st.get()?.backend_name().to_string())).await
}
