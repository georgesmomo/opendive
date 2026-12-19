//! "Give focus back": remembers the last active window that is *not* an
//! OpenDive window, so the UI can hand focus back to it right after the user
//! submits a task from the panel (the agent refuses keyboard actions while an
//! OpenDive window is active).
//!
//! Linux/X11 (also XWayland apps under a Wayland session): a thread watches
//! `_NET_ACTIVE_WINDOW` on the root window and records the last window whose
//! `_NET_WM_PID` is not ours; restoring sends a `_NET_ACTIVE_WINDOW` client
//! message (source = pager), which EWMH window managers honour.
//! Native Wayland windows are invisible to X11, so in a Wayland session the
//! panel (an XWayland window) *yields* the focus instead (see [`wayland`]):
//! it becomes non-focusable, is unmapped (Mutter then focuses the previously
//! active window, i.e. the one the user was in before the panel) and mapped
//! again without taking the focus. It stays non-focusable while the agent
//! acts (clicks on Stop/Pause still work; typing into it does not) and is made
//! focusable again when the task ends or waits for the user.
//! macOS / Windows: not implemented yet (needs od-input's window API).

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
use crate::error::CmdError;
use crate::error::{CmdResult, blocking};
use serde::Serialize;
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PreviousWindow {
    /// X11 window id (decimal string, same convention as od-input on X11).
    pub id: String,
    pub pid: Option<u32>,
    pub title: String,
}

#[derive(Default)]
pub struct FocusState {
    last_external: Mutex<Option<PreviousWindow>>,
}

pub static FOCUS: std::sync::LazyLock<FocusState> = std::sync::LazyLock::new(FocusState::default);

pub fn previous() -> Option<PreviousWindow> {
    FOCUS
        .last_external
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .clone()
}

#[cfg(target_os = "linux")]
mod x11 {
    use super::*;
    use x11rb::connection::Connection;
    use x11rb::protocol::Event;
    use x11rb::protocol::xproto::{
        AtomEnum, ChangeWindowAttributesAux, ClientMessageEvent, ConnectionExt, EventMask, Window,
    };
    use x11rb::rust_connection::RustConnection;

    pub struct Atoms {
        pub active: u32,
        pub pid: u32,
        pub name: u32,
        pub utf8: u32,
        pub stacking: u32,
    }

    pub fn atoms(c: &RustConnection) -> Option<Atoms> {
        let a = |n: &[u8]| c.intern_atom(false, n).ok()?.reply().ok().map(|r| r.atom);
        Some(Atoms {
            active: a(b"_NET_ACTIVE_WINDOW")?,
            pid: a(b"_NET_WM_PID")?,
            name: a(b"_NET_WM_NAME")?,
            utf8: a(b"UTF8_STRING")?,
            stacking: a(b"_NET_CLIENT_LIST_STACKING")?,
        })
    }

    pub fn active_window(c: &RustConnection, root: Window, at: &Atoms) -> Option<Window> {
        let r = c
            .get_property(false, root, at.active, AtomEnum::WINDOW, 0, 1)
            .ok()?
            .reply()
            .ok()?;
        r.value32()?.next().filter(|w| *w != 0)
    }

    pub fn window_pid(c: &RustConnection, w: Window, at: &Atoms) -> Option<u32> {
        let r = c
            .get_property(false, w, at.pid, AtomEnum::CARDINAL, 0, 1)
            .ok()?
            .reply()
            .ok()?;
        r.value32()?.next()
    }

    pub fn window_title(c: &RustConnection, w: Window, at: &Atoms) -> String {
        let get = |prop: u32, ty: u32| {
            c.get_property(false, w, prop, ty, 0, 1024)
                .ok()
                .and_then(|r| r.reply().ok())
                .map(|r| String::from_utf8_lossy(&r.value).into_owned())
                .filter(|s| !s.is_empty())
        };
        // EWMH UTF-8 title, else the ICCCM WM_NAME (xterm, older toolkits).
        get(at.name, at.utf8)
            .or_else(|| get(AtomEnum::WM_NAME.into(), AtomEnum::ANY.into()))
            .unwrap_or_default()
    }

    /// Top-most managed window that is not ours (`_NET_CLIENT_LIST_STACKING` is bottom → top).
    pub fn topmost_foreign(
        c: &RustConnection,
        root: Window,
        at: &Atoms,
        me: u32,
    ) -> Option<Window> {
        let r = c
            .get_property(false, root, at.stacking, AtomEnum::WINDOW, 0, 4096)
            .ok()?
            .reply()
            .ok()?;
        let wins: Vec<u32> = r.value32()?.collect();
        wins.into_iter()
            .rev()
            .find(|w| window_pid(c, *w, at) != Some(me))
    }

    pub fn store(c: &RustConnection, w: Window, at: &Atoms) {
        let pid = window_pid(c, w, at);
        let title = window_title(c, w, at);
        log::debug!("focus: previous external window {w} {title:?}");
        *FOCUS
            .last_external
            .lock()
            .unwrap_or_else(|p| p.into_inner()) = Some(PreviousWindow {
            id: w.to_string(),
            pid,
            title,
        });
    }

    pub fn record(c: &RustConnection, root: Window, at: &Atoms, me: u32) {
        let Some(w) = active_window(c, root, at) else {
            return;
        };
        let pid = window_pid(c, w, at);
        if pid == Some(me) {
            return;
        }
        let _ = pid;
        store(c, w, at);
    }

    pub fn watch() {
        let Ok((c, screen)) = x11rb::connect(None) else {
            log::warn!("focus tracking: no X11 display");
            return;
        };
        let root = c.setup().roots[screen].root;
        let Some(at) = atoms(&c) else { return };
        let me = std::process::id();
        let aux = ChangeWindowAttributesAux::new().event_mask(EventMask::PROPERTY_CHANGE);
        let ok = c
            .change_window_attributes(root, &aux)
            .map(|ck| ck.check().is_ok())
            .unwrap_or(false);
        if !ok {
            return;
        }
        let _ = c.flush();
        // Our panel may already be active when this starts: then the window the user was in
        // is the top-most foreign one.
        match active_window(&c, root, &at) {
            Some(w) if window_pid(&c, w, &at) == Some(me) => {
                if let Some(w) = topmost_foreign(&c, root, &at, me) {
                    store(&c, w, &at);
                }
            }
            _ => record(&c, root, &at, me),
        }
        while let Ok(ev) = c.wait_for_event() {
            if let Event::PropertyNotify(p) = ev
                && p.atom == at.active
            {
                record(&c, root, &at, me);
            }
        }
    }

    /// Send `_NET_ACTIVE_WINDOW` for `id` (source indication 2 = pager/tool: honoured despite
    /// focus-stealing prevention, and it un-minimises). Returns the connection to poll on.
    fn send_activate(id: Window) -> CmdResult<(RustConnection, Window, Atoms)> {
        let (c, screen) =
            x11rb::connect(None).map_err(|e| CmdError::unsupported(format!("X11: {e}")))?;
        let root = c.setup().roots[screen].root;
        let at = atoms(&c).ok_or_else(|| CmdError::internal("X11 atoms"))?;
        let ev = ClientMessageEvent::new(32, id, at.active, [2u32, 0, 0, 0, 0]);
        let mask = EventMask::SUBSTRUCTURE_REDIRECT | EventMask::SUBSTRUCTURE_NOTIFY;
        c.send_event(false, root, mask, ev)
            .map_err(|e| CmdError::internal(e.to_string()))?;
        c.flush().map_err(|e| CmdError::internal(e.to_string()))?;
        Ok((c, root, at))
    }

    pub fn activate(id: Window) -> CmdResult<bool> {
        let (c, root, at) = send_activate(id)?;
        // Wait (briefly) for the WM to apply it.
        for _ in 0..20 {
            std::thread::sleep(std::time::Duration::from_millis(25));
            if active_window(&c, root, &at) == Some(id) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Fire and forget.
    pub fn request_activate(id: Window) -> CmdResult<()> {
        send_activate(id).map(|_| ())
    }
}

/// Ask the X11 window manager to activate (raise, focus, un-minimise) one of OpenDive's own
/// windows. GTK's `present()` sends the same request as an ordinary application, which Mutter's
/// focus-stealing prevention downgrades to "demands attention": a minimised panel then stays in
/// the dock when `--show` / `--toggle` / the tray ask for it. Linux X11 / XWayland only.
#[cfg(target_os = "linux")]
pub fn activate_own_x11_window(id: u32) {
    if std::env::var_os("DISPLAY").is_none() {
        return;
    }
    if let Err(e) = x11::request_activate(id) {
        log::debug!("focus: cannot activate window {id}: {e}");
    }
}

/// The X server's `_NET_ACTIVE_WINDOW` (X11 / XWayland), read on its own connection.
#[cfg(target_os = "linux")]
pub fn active_x11_window() -> Option<u32> {
    use x11rb::connection::Connection;
    std::env::var_os("DISPLAY")?;
    let (c, screen) = x11rb::connect(None).ok()?;
    let root = c.setup().roots.get(screen)?.root;
    let at = x11::atoms(&c)?;
    x11::active_window(&c, root, &at)
}

/// Wayland sessions (GNOME): the panel gives the keyboard focus away by itself.
pub mod wayland {
    use crate::windows::PANEL;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Duration;
    use tauri::{AppHandle, Manager, Runtime};

    /// True while the panel is kept non-focusable (a task is acting).
    pub static YIELDED: AtomicBool = AtomicBool::new(false);

    pub fn active() -> bool {
        crate::system::session_type() == Some("wayland")
    }

    /// Make the panel non-focusable; if it has the focus, unmap/remap it so the compositor gives
    /// the focus back to the previously active window. Returns true when the focus was moved.
    /// Blocking (~250 ms when it hides): call from a worker thread.
    pub fn yield_panel<R: Runtime>(app: &AppHandle<R>) -> bool {
        let Some(w) = app.get_webview_window(PANEL) else {
            return false;
        };
        YIELDED.store(true, Ordering::SeqCst);
        let _ = w.set_focusable(false);
        let visible = w.is_visible().unwrap_or(false);
        if !visible || !w.is_focused().unwrap_or(false) {
            return false;
        }
        let pos = w.outer_position().ok();
        // Verified on GNOME 50 (Mutter): the focus only goes back to the previous window when the
        // panel is unmapped and re-mapped as a "skip taskbar" window. A panel listed in the dock
        // (the default) is kept focus-eligible by the shell, so mark it skip-taskbar for the
        // hand-back and list it again afterwards.
        let listed = crate::windows::window_prefs(app).show_in_taskbar;
        if listed {
            let _ = w.set_skip_taskbar(true);
        }
        let _ = w.hide();
        std::thread::sleep(Duration::from_millis(150));
        let _ = w.show();
        // Mutter drops _NET_WM_STATE_ABOVE on unmap and GTK does not re-send it on map
        // (only when the user wants the panel on top, see `general.window`).
        crate::windows::reassert_panel_above(app);
        if let Some(p) = pos {
            let _ = w.set_position(p);
        }
        std::thread::sleep(Duration::from_millis(100));
        if listed {
            let _ = w.set_skip_taskbar(false);
        }
        log::debug!(
            "focus: panel yielded the focus (still focused: {:?})",
            w.is_focused()
        );
        true
    }

    /// Latest wish of the task lifecycle (yield = agent acting) and its ticket. The requests arrive
    /// on worker threads in any order: a "yield" (≈250 ms, hide/show) still running when the
    /// following "reclaim" ran made the latter land first, and the panel stayed non-focusable after
    /// the task — clicks on it no longer gave it the keyboard (seen in scenario 12, typed request
    /// lost). Requests are now applied one at a time and only the latest wish is applied.
    static WANT_YIELD: AtomicBool = AtomicBool::new(false);
    static TICKET: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    static ORDER: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// Record a wish; returns its ticket for [`apply`].
    pub fn wish(acting: bool) -> u64 {
        WANT_YIELD.store(acting, Ordering::SeqCst);
        TICKET.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// Apply the latest wish (blocking). A superseded ticket applies the newest wish instead, so the
    /// final state always matches the last request. Returns true when the panel gave the focus away.
    pub fn apply<R: Runtime>(app: &AppHandle<R>, ticket: u64) -> bool {
        let _g = ORDER.lock().unwrap_or_else(|e| e.into_inner());
        let latest = TICKET.load(Ordering::SeqCst);
        if ticket != latest {
            log::debug!("focus: request {ticket} superseded by {latest}");
        }
        if WANT_YIELD.load(Ordering::SeqCst) {
            yield_panel(app)
        } else {
            reclaimable(app);
            false
        }
    }

    /// Make the panel focusable again (task ended / waits for the user). Does not activate it.
    pub fn reclaimable<R: Runtime>(app: &AppHandle<R>) {
        YIELDED.store(false, Ordering::SeqCst);
        if let Some(w) = app.get_webview_window(PANEL) {
            let _ = w.set_focusable(true);
        }
    }
}

/// Start tracking (idempotent, background thread).
pub fn start() {
    static STARTED: std::sync::Once = std::sync::Once::new();
    STARTED.call_once(|| {
        #[cfg(target_os = "linux")]
        if std::env::var_os("DISPLAY").is_some() {
            let _ = std::thread::Builder::new()
                .name("od-focus-watch".into())
                .spawn(x11::watch);
        }
        #[cfg(any(target_os = "windows", target_os = "macos"))]
        let _ = std::thread::Builder::new()
            .name("od-focus-watch".into())
            .spawn(native_watch);
    });
}

/// Windows / macOS: poll the focused window (no cheap focus-change event without a hook).
#[cfg(any(target_os = "windows", target_os = "macos"))]
fn native_watch() {
    let me = std::process::id();
    loop {
        std::thread::sleep(std::time::Duration::from_millis(400));
        let Ok(wins) = od_screen::native_windows() else {
            continue;
        };
        if let Some(w) = wins.into_iter().find(|w| w.focused && w.pid != Some(me)) {
            *FOCUS
                .last_external
                .lock()
                .unwrap_or_else(|p| p.into_inner()) = Some(PreviousWindow {
                id: w.id,
                pid: w.pid,
                title: w.title,
            });
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    pub restored: bool,
    pub window: Option<PreviousWindow>,
}

/// Task lifecycle hook (panel controller): `acting: true` when the agent starts/resumes acting,
/// `false` when the task ends or waits for the user. Wayland: keeps the panel from holding the
/// keyboard focus while the agent acts; also lets the GNOME screen-sharing session close after a
/// while when idle. Returns true when the panel gave the focus away. No-op on X11.
#[tauri::command]
pub async fn focus_task_state<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    acting: bool,
) -> CmdResult<bool> {
    if acting {
        crate::native::idle::task_started();
    } else {
        crate::native::idle::task_ended();
    }
    if !wayland::active() {
        return Ok(false);
    }
    let ticket = wayland::wish(acting);
    blocking(move || Ok(wayland::apply(&app, ticket))).await
}

#[tauri::command]
pub fn focus_previous_window() -> Option<PreviousWindow> {
    previous()
}

/// Activate the last non-OpenDive window. `restored: false` when there is none or the WM refused.
#[tauri::command]
pub async fn focus_restore_previous<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> CmdResult<RestoreResult> {
    if wayland::active() {
        crate::native::idle::task_started();
        let ticket = wayland::wish(true);
        return blocking(move || {
            Ok(RestoreResult {
                restored: wayland::apply(&app, ticket),
                window: None,
            })
        })
        .await;
    }
    blocking(|| {
        let Some(w) = previous() else {
            return Ok(RestoreResult {
                restored: false,
                window: None,
            });
        };
        #[cfg(target_os = "linux")]
        {
            let id: u32 =
                w.id.parse()
                    .map_err(|_| CmdError::internal("bad window id"))?;
            let restored = x11::activate(id)?;
            Ok(RestoreResult {
                restored,
                window: Some(w),
            })
        }
        #[cfg(any(target_os = "windows", target_os = "macos"))]
        {
            let restored = od_input::Apps::new()
                .and_then(|a| a.focus(&w.id))
                .map_err(|e| log::debug!("focus restore: {e}"))
                .is_ok();
            Ok(RestoreResult {
                restored,
                window: Some(w),
            })
        }
        #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
        {
            let _ = w;
            Err(CmdError::not_available("restoring the previous window"))
        }
    })
    .await
}
