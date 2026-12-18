//! EWMH window queries for X11 (also used by `od-input` for the Apps API).

use crate::{Error, Exclusion, Rect, Result, WindowInfo};
use std::sync::Arc;
use std::time::{Duration, Instant};
use x11rb::connection::Connection;
use x11rb::protocol::xproto::{
    self, AtomEnum, ClientMessageEvent, ConfigureWindowAux, EventMask, InputFocus, StackMode,
};
use x11rb::rust_connection::RustConnection;

x11rb::atom_manager! {
    pub Atoms: AtomsCookie {
        _NET_ACTIVE_WINDOW,
        _NET_CLIENT_LIST,
        _NET_CLIENT_LIST_STACKING,
        _NET_WM_NAME,
        _NET_WM_PID,
        _NET_FRAME_EXTENTS,
        _NET_WM_WINDOW_TYPE,
        _NET_WM_WINDOW_TYPE_DOCK,
        _NET_WM_WINDOW_TYPE_DESKTOP,
        _NET_WM_STATE,
        _NET_WM_STATE_HIDDEN,
        _NET_SUPPORTING_WM_CHECK,
        UTF8_STRING,
        WM_CLASS,
        WM_NAME,
        RESOURCE_MANAGER,
    }
}

pub(crate) fn xerr<E: std::fmt::Display>(e: E) -> Error {
    Error::Backend(format!("X11: {e}"))
}

/// EWMH helper bound to one X connection / screen.
pub struct Wm {
    pub conn: Arc<RustConnection>,
    pub screen: usize,
    pub root: u32,
    pub atoms: Atoms,
}

impl Wm {
    /// Open a new connection to `$DISPLAY`.
    pub fn connect() -> Result<Self> {
        let (conn, screen) = x11rb::connect(None)
            .map_err(|e| Error::Unavailable(format!("cannot connect to X display: {e}")))?;
        Self::from_conn(Arc::new(conn), screen)
    }

    pub fn from_conn(conn: Arc<RustConnection>, screen: usize) -> Result<Self> {
        let root = conn.setup().roots[screen].root;
        let atoms = Atoms::new(&*conn).map_err(xerr)?.reply().map_err(xerr)?;
        Ok(Self {
            conn,
            screen,
            root,
            atoms,
        })
    }

    fn prop32(&self, win: u32, atom: u32, ty: impl Into<u32>) -> Result<Vec<u32>> {
        let r = xproto::get_property(&*self.conn, false, win, atom, ty.into(), 0, 4096)
            .map_err(xerr)?
            .reply()
            .map_err(xerr)?;
        Ok(r.value32().map(|v| v.collect()).unwrap_or_default())
    }

    fn prop_bytes(&self, win: u32, atom: u32, ty: impl Into<u32>) -> Result<Vec<u8>> {
        let r = xproto::get_property(&*self.conn, false, win, atom, ty.into(), 0, 1 << 20)
            .map_err(xerr)?
            .reply()
            .map_err(xerr)?;
        Ok(r.value)
    }

    /// Whether an EWMH window manager is running.
    pub fn has_wm(&self) -> bool {
        self.prop32(
            self.root,
            self.atoms._NET_SUPPORTING_WM_CHECK,
            AtomEnum::WINDOW,
        )
        .map(|v| !v.is_empty())
        .unwrap_or(false)
    }

    /// Managed top-level windows, bottom → top stacking order when the WM provides it.
    pub fn client_list(&self) -> Result<Vec<u32>> {
        let v = self.prop32(
            self.root,
            self.atoms._NET_CLIENT_LIST_STACKING,
            AtomEnum::WINDOW,
        )?;
        if !v.is_empty() {
            return Ok(v);
        }
        self.prop32(self.root, self.atoms._NET_CLIENT_LIST, AtomEnum::WINDOW)
    }

    pub fn active_id(&self) -> Result<Option<u32>> {
        let v = self.prop32(self.root, self.atoms._NET_ACTIVE_WINDOW, AtomEnum::WINDOW)?;
        Ok(v.first().copied().filter(|w| *w != 0))
    }

    fn is_skipped_type(&self, win: u32) -> bool {
        let types = self
            .prop32(win, self.atoms._NET_WM_WINDOW_TYPE, AtomEnum::ATOM)
            .unwrap_or_default();
        types.iter().any(|t| {
            *t == self.atoms._NET_WM_WINDOW_TYPE_DOCK
                || *t == self.atoms._NET_WM_WINDOW_TYPE_DESKTOP
        })
    }

    fn is_hidden(&self, win: u32) -> bool {
        let st = self
            .prop32(win, self.atoms._NET_WM_STATE, AtomEnum::ATOM)
            .unwrap_or_default();
        if st.contains(&self.atoms._NET_WM_STATE_HIDDEN) {
            return true;
        }
        xproto::get_window_attributes(&*self.conn, win)
            .ok()
            .and_then(|c| c.reply().ok())
            .is_some_and(|a| a.map_state != xproto::MapState::VIEWABLE)
    }

    /// Outer bounds (including WM decorations) in root coordinates.
    pub fn bounds(&self, win: u32) -> Result<Rect> {
        let g = xproto::get_geometry(&*self.conn, win)
            .map_err(xerr)?
            .reply()
            .map_err(xerr)?;
        let t = xproto::translate_coordinates(&*self.conn, win, self.root, 0, 0)
            .map_err(xerr)?
            .reply()
            .map_err(xerr)?;
        let ext = self
            .prop32(win, self.atoms._NET_FRAME_EXTENTS, AtomEnum::CARDINAL)
            .unwrap_or_default();
        let (l, r, top, b) = if ext.len() == 4 {
            (ext[0], ext[1], ext[2], ext[3])
        } else {
            (0, 0, 0, 0)
        };
        Ok(Rect::new(
            t.dst_x as i32 - l as i32,
            t.dst_y as i32 - top as i32,
            g.width as u32 + l + r,
            g.height as u32 + top + b,
        ))
    }

    pub fn title(&self, win: u32) -> String {
        let b = self
            .prop_bytes(win, self.atoms._NET_WM_NAME, self.atoms.UTF8_STRING)
            .unwrap_or_default();
        if !b.is_empty() {
            return String::from_utf8_lossy(&b).into_owned();
        }
        let b = self
            .prop_bytes(win, self.atoms.WM_NAME, AtomEnum::ANY)
            .unwrap_or_default();
        b.iter().map(|c| *c as char).collect() // STRING is Latin-1
    }

    pub fn pid(&self, win: u32) -> Option<u32> {
        self.prop32(win, self.atoms._NET_WM_PID, AtomEnum::CARDINAL)
            .ok()?
            .first()
            .copied()
            .filter(|p| *p != 0)
    }

    /// (instance, class) from WM_CLASS.
    pub fn wm_class(&self, win: u32) -> Option<(String, String)> {
        let b = self
            .prop_bytes(win, self.atoms.WM_CLASS, AtomEnum::STRING)
            .ok()?;
        let mut it = b
            .split(|c| *c == 0)
            .map(|s| String::from_utf8_lossy(s).into_owned());
        let inst = it.next()?;
        let class = it.next().unwrap_or_else(|| inst.clone());
        Some((inst, class))
    }

    pub fn info(&self, win: u32, active: Option<u32>) -> Result<WindowInfo> {
        let pid = self.pid(win);
        let app = app_name(self.wm_class(win).map(|c| c.1), pid);
        Ok(WindowInfo {
            id: win.to_string(),
            title: self.title(win),
            app,
            pid,
            bounds: self.bounds(win)?,
            focused: active == Some(win),
        })
    }

    /// All managed windows (no docks/desktop), top-most first.
    pub fn windows(&self) -> Result<Vec<WindowInfo>> {
        let active = self.active_id()?;
        let mut out = Vec::new();
        for w in self.client_list()?.into_iter().rev() {
            if self.is_skipped_type(w) {
                continue;
            }
            if let Ok(i) = self.info(w, active) {
                out.push(i);
            }
        }
        Ok(out)
    }

    /// The focused window; if it is excluded (OpenDive's own panel), the top-most visible
    /// non-excluded window instead.
    pub fn active_window(&self, ex: &Exclusion) -> Result<Option<WindowInfo>> {
        let active = self.active_id()?;
        if let Some(a) = active {
            if let Ok(i) = self.info(a, active) {
                if !ex.matches(&i) && !self.is_skipped_type(a) {
                    return Ok(Some(i));
                }
            }
        }
        if active.is_none() || ex.is_empty() {
            return Ok(None);
        }
        for w in self.client_list()?.into_iter().rev() {
            if Some(w) == active || self.is_skipped_type(w) || self.is_hidden(w) {
                continue;
            }
            if let Ok(i) = self.info(w, active) {
                if !ex.matches(&i) {
                    return Ok(Some(i));
                }
            }
        }
        Ok(None)
    }

    /// Activate (raise + focus, de-iconify) a window and wait until the WM reports it active.
    pub fn focus(&self, win: u32) -> Result<()> {
        let c = &*self.conn;
        if self.has_wm() {
            // source indication 2 = pager/tool: WMs honour it without focus-stealing prevention.
            let ev =
                ClientMessageEvent::new(32, win, self.atoms._NET_ACTIVE_WINDOW, [2, 0, 0, 0, 0]);
            xproto::send_event(
                c,
                false,
                self.root,
                EventMask::SUBSTRUCTURE_REDIRECT | EventMask::SUBSTRUCTURE_NOTIFY,
                ev,
            )
            .map_err(xerr)?;
        } else {
            xproto::map_window(c, win).map_err(xerr)?;
            xproto::configure_window(
                c,
                win,
                &ConfigureWindowAux::new().stack_mode(StackMode::ABOVE),
            )
            .map_err(xerr)?;
            xproto::set_input_focus(c, InputFocus::PARENT, win, x11rb::CURRENT_TIME)
                .map_err(xerr)?;
        }
        c.flush().map_err(xerr)?;
        if !self.has_wm() {
            return Ok(());
        }
        let deadline = Instant::now() + Duration::from_millis(1500);
        while Instant::now() < deadline {
            if self.active_id()? == Some(win) {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        Err(Error::Backend(format!(
            "window {win} did not become active"
        )))
    }

    /// `Xft.dpi / 96` from the RESOURCE_MANAGER root property, 1.0 if unset.
    pub fn scale_factor(&self) -> f64 {
        let b = self
            .prop_bytes(self.root, self.atoms.RESOURCE_MANAGER, AtomEnum::STRING)
            .unwrap_or_default();
        String::from_utf8_lossy(&b)
            .lines()
            .find_map(|l| {
                l.strip_prefix("Xft.dpi:")
                    .and_then(|v| v.trim().parse::<f64>().ok())
            })
            .map(|dpi| dpi / 96.0)
            .filter(|s| *s > 0.1)
            .unwrap_or(1.0)
    }
}

/// App name rule shared by all backends: lower-case, no extension.
pub fn app_name(class: Option<String>, pid: Option<u32>) -> String {
    if let Some(c) = class.filter(|c| !c.is_empty()) {
        return c.to_lowercase();
    }
    if let Some(p) = pid {
        if let Ok(comm) = std::fs::read_to_string(format!("/proc/{p}/comm")) {
            return comm.trim().to_lowercase();
        }
    }
    String::new()
}
