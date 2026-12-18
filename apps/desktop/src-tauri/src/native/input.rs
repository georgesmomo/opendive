//! Input injection, takeover watcher, apps & windows (od-input).
//! Handles are created lazily on a worker thread and kept in managed state.
//! OpenDive's own windows are reported with `app: "opendive"`.

use crate::error::{CmdError, CmdResult, blocking};
use od_input::{ActivityKind, Apps, CursorSpeed, InputAction, InstalledApp, Point, WindowInfo};
use serde::Deserialize;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

pub const EV_USER_ACTIVITY: &str = "od://input/user-activity";

#[derive(Default)]
pub struct InputState {
    input: Mutex<Option<od_input::Input>>,
    apps: Mutex<Option<Apps>>,
}

pub type InputHandle = Arc<InputState>;

pub fn map_err(e: od_input::Error) -> CmdError {
    use od_input::Error::*;
    let code = match &e {
        Unsupported(_) => "unsupported",
        Unavailable(_) => "not-available",
        PermissionDenied(_) => "permission",
        InvalidArgument(_) => "invalid-input",
        NotFound(_) => "not-found",
        Backend(_) => "internal",
        Cancelled => "cancelled",
        UserTakeover => "takeover",
    };
    CmdError::new(code, format!("input: {e}"))
}

impl InputState {
    pub fn input(&self) -> CmdResult<od_input::Input> {
        let mut g = self.input.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(i) = g.as_ref() {
            return Ok(i.clone());
        }
        let i = od_input::Input::new().map_err(map_err)?;
        *g = Some(i.clone());
        Ok(i)
    }
    pub fn apps(&self) -> CmdResult<Apps> {
        let mut g = self.apps.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(a) = g.as_ref() {
            return Ok(a.clone());
        }
        let a = Apps::new().map_err(map_err)?;
        *g = Some(a.clone());
        Ok(a)
    }
}

/// OpenDive's own windows are identified by our pid.
fn tag_own(mut w: WindowInfo) -> WindowInfo {
    if w.pid == Some(super::own_pid()) {
        w.app = "opendive".into();
    }
    w
}

#[derive(Debug, Default, Deserialize)]
pub struct PerformOpts {
    pub speed: Option<CursorSpeed>,
}

#[tauri::command]
pub async fn input_perform<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, InputHandle>,
    action: InputAction,
    opts: Option<PerformOpts>,
) -> CmdResult<()> {
    let st = state.inner().clone();
    let speed = opts.and_then(|o| o.speed).unwrap_or_default();
    blocking(move || {
        // If the panel sits over the point to act on, move it away first.
        crate::windows::dodge_panel_for_action(&app, &action);
        st.input()?.perform(&action, speed).map_err(map_err)
    })
    .await
}

#[tauri::command]
pub async fn input_cursor_position(state: State<'_, InputHandle>) -> CmdResult<Point> {
    let st = state.inner().clone();
    blocking(move || st.input()?.cursor_position().map_err(map_err)).await
}

/// Abort the action in flight (stop button / takeover).
#[tauri::command]
pub async fn input_cancel(state: State<'_, InputHandle>) -> CmdResult<()> {
    let st = state.inner().clone();
    blocking(move || {
        st.input()?.cancel();
        Ok(())
    })
    .await
}

/// Start the takeover watcher (call when a task starts acting). Emits `od://input/user-activity`;
/// the agent's own injected input is never reported.
#[tauri::command]
pub async fn input_watch_start<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, InputHandle>,
) -> CmdResult<()> {
    let st = state.inner().clone();
    blocking(move || {
        let input = st.input()?;
        if input.is_watching() {
            return Ok(());
        }
        let probe = input.clone();
        input
            .start_watch(move |a| {
                let cursor = match a.kind {
                    ActivityKind::Mouse => probe.cursor_position().ok(),
                    ActivityKind::Keyboard => None,
                };
                if activity_on_own_window(&app, a.kind, cursor) {
                    log::debug!(
                        "user activity {:?} on an OpenDive window: not a takeover",
                        a.kind
                    );
                    return;
                }
                let _ = app.emit(EV_USER_ACTIVITY, a);
            })
            .map_err(map_err)
    })
    .await
}

/// Screen rectangle (x, y, width, height) of a visible, non-minimised OpenDive window.
fn own_window_rect<R: Runtime>(app: &AppHandle<R>, label: &str) -> Option<(i32, i32, i32, i32)> {
    let w = app.get_webview_window(label)?;
    if !w.is_visible().unwrap_or(false) || w.is_minimized().unwrap_or(false) {
        return None;
    }
    let p = w.outer_position().ok()?;
    let s = w.outer_size().ok()?;
    Some((p.x, p.y, s.width as i32, s.height as i32))
}

/// True when a point lies inside a rectangle, with a small margin (window borders, shadows).
fn rect_contains(r: (i32, i32, i32, i32), p: Point, margin: i32) -> bool {
    let (x, y, w, h) = r;
    p.x >= x - margin && p.x < x + w + margin && p.y >= y - margin && p.y < y + h + margin
}

/// Human activity aimed at OpenDive itself is the user talking to OpenDive, not a takeover:
/// the pointer over the panel or the settings window (clicking Send, Resume, the microphone…),
/// keys typed while one of them has the keyboard focus (a follow-up message). The full-screen,
/// click-through overlay does not count.
fn activity_on_own_window<R: Runtime>(
    app: &AppHandle<R>,
    kind: ActivityKind,
    cursor: Option<Point>,
) -> bool {
    use crate::windows::{PANEL, SETTINGS};
    match kind {
        ActivityKind::Mouse => cursor.is_some_and(|p| {
            [PANEL, SETTINGS]
                .iter()
                .filter_map(|l| own_window_rect(app, l))
                .any(|r| rect_contains(r, p, 8))
        }),
        ActivityKind::Keyboard => [PANEL, SETTINGS].iter().any(|l| {
            app.get_webview_window(l)
                .is_some_and(|w| w.is_focused().unwrap_or(false))
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rect_contains_with_margin() {
        let r = (100, 200, 440, 180);
        assert!(rect_contains(r, Point { x: 100, y: 200 }, 0));
        assert!(rect_contains(r, Point { x: 539, y: 379 }, 0));
        assert!(!rect_contains(r, Point { x: 540, y: 300 }, 0));
        assert!(rect_contains(r, Point { x: 545, y: 300 }, 8));
        assert!(!rect_contains(r, Point { x: 50, y: 300 }, 8));
    }
}

#[tauri::command]
pub async fn input_watch_stop<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, InputHandle>,
) -> CmdResult<()> {
    let st = state.inner().clone();
    blocking(move || {
        // Task over: the panel goes back where the user had it.
        crate::windows::restore_panel_dodge(&app);
        st.input()?.stop_watch();
        Ok(())
    })
    .await
}

/// Visible top-level windows, top-most first.
#[tauri::command]
pub async fn apps_windows(state: State<'_, InputHandle>) -> CmdResult<Vec<WindowInfo>> {
    let st = state.inner().clone();
    blocking(move || {
        Ok(st
            .apps()?
            .windows()
            .map_err(map_err)?
            .into_iter()
            .map(tag_own)
            .collect())
    })
    .await
}

#[tauri::command]
pub async fn apps_active_window(state: State<'_, InputHandle>) -> CmdResult<Option<WindowInfo>> {
    let st = state.inner().clone();
    blocking(move || Ok(st.apps()?.active_window().map_err(map_err)?.map(tag_own))).await
}

#[tauri::command]
pub async fn apps_focus(state: State<'_, InputHandle>, window_id: String) -> CmdResult<()> {
    let st = state.inner().clone();
    blocking(move || st.apps()?.focus(&window_id).map_err(map_err)).await
}

#[tauri::command]
pub async fn apps_launch(
    state: State<'_, InputHandle>,
    name_or_path: String,
    args: Option<Vec<String>>,
) -> CmdResult<()> {
    let st = state.inner().clone();
    blocking(move || {
        st.apps()?
            .launch(&name_or_path, &args.unwrap_or_default())
            .map_err(map_err)
    })
    .await
}

#[tauri::command]
pub async fn apps_installed(state: State<'_, InputHandle>) -> CmdResult<Vec<InstalledApp>> {
    let st = state.inner().clone();
    blocking(move || st.apps()?.installed().map_err(map_err)).await
}
