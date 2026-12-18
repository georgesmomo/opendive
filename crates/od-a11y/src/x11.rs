//! X11 helper: screen rectangle of a top-level client window, found by pid + title.
//! Used for toolkits that only know window-relative coordinates (GTK 4). Never used on
//! Wayland sessions (it would only see XWayland clients, and could spawn XWayland).

use x11rb::connection::Connection;
use x11rb::protocol::xproto::{Atom, AtomEnum, ConnectionExt, Window};

use crate::types::Rect;

fn atom(c: &impl Connection, name: &[u8]) -> Option<Atom> {
    Some(c.intern_atom(false, name).ok()?.reply().ok()?.atom)
}

fn prop32(c: &impl Connection, w: Window, a: Atom, ty: impl Into<Atom>) -> Vec<u32> {
    c.get_property(false, w, a, ty, 0, 1024)
        .ok()
        .and_then(|ck| ck.reply().ok())
        .and_then(|r| r.value32().map(|v| v.collect()))
        .unwrap_or_default()
}

fn prop_str(c: &impl Connection, w: Window, a: Atom, ty: impl Into<Atom>) -> Option<String> {
    let r = c
        .get_property(false, w, a, ty, 0, 4096)
        .ok()?
        .reply()
        .ok()?;
    if r.value.is_empty() {
        return None;
    }
    Some(String::from_utf8_lossy(&r.value).into_owned())
}

/// Rectangles (root coordinates) of the top-level window owned by `pid` whose title is
/// `title` (falls back to the only window of `pid`):
/// `(surface, visible)` where `surface` is the whole X window (GTK 4 WINDOW-relative
/// accessibility coordinates are relative to its origin) and `visible` excludes the
/// client-side-decoration shadow (`_GTK_FRAME_EXTENTS`).
pub fn client_rect(pid: Option<u32>, title: &str) -> Option<(Rect, Rect)> {
    std::env::var_os("DISPLAY")?;
    let (c, screen) = x11rb::connect(None).ok()?;
    let root = c.setup().roots.get(screen)?.root;
    let client_list = atom(&c, b"_NET_CLIENT_LIST")?;
    let wm_pid = atom(&c, b"_NET_WM_PID")?;
    let net_name = atom(&c, b"_NET_WM_NAME")?;
    let utf8 = atom(&c, b"UTF8_STRING")?;
    let frame_ext = atom(&c, b"_GTK_FRAME_EXTENTS")?;
    let clients = prop32(&c, root, client_list, AtomEnum::WINDOW);
    let mut by_pid: Vec<Window> = Vec::new();
    let mut by_title: Vec<Window> = Vec::new();
    for &w in &clients {
        let p = prop32(&c, w, wm_pid, AtomEnum::CARDINAL).first().copied();
        let name = prop_str(&c, w, net_name, utf8)
            .or_else(|| prop_str(&c, w, AtomEnum::WM_NAME.into(), AtomEnum::STRING));
        let title_ok = name.as_deref() == Some(title);
        match (pid, p) {
            (Some(a), Some(b)) if a == b => {
                by_pid.push(w);
                if title_ok {
                    by_title.push(w);
                }
            }
            (None, _) | (_, None) if title_ok => by_title.push(w),
            _ => {}
        }
    }
    let win = match (by_title.as_slice(), by_pid.as_slice()) {
        ([w, ..], _) => *w,
        ([], [w]) => *w,
        _ => return None,
    };
    let geo = c.get_geometry(win).ok()?.reply().ok()?;
    let tr = c
        .translate_coordinates(win, root, 0, 0)
        .ok()?
        .reply()
        .ok()?;
    let surface = Rect::new(
        tr.dst_x as i32,
        tr.dst_y as i32,
        geo.width as i32,
        geo.height as i32,
    );
    let mut visible = surface;
    // GTK client-side decorations: the X window includes the shadow.
    if let [l, rr, t, b] = prop32(&c, win, frame_ext, AtomEnum::CARDINAL)[..] {
        visible = Rect::new(
            surface.x + l as i32,
            surface.y + t as i32,
            surface.width - (l + rr) as i32,
            surface.height - (t + b) as i32,
        );
    }
    Some((surface, visible))
}

/// What the X server knows about the focus, for a Wayland session where OpenDive runs through
/// XWayland: the pid of `_NET_ACTIVE_WINDOW` (Mutter sets it to None while a native Wayland window
/// has the focus) and the pids of every XWayland client window. `None` without `DISPLAY`.
pub struct XFocus {
    pub active_pid: Option<u32>,
    pub client_pids: Vec<u32>,
}

pub fn focus_info() -> Option<XFocus> {
    std::env::var_os("DISPLAY")?;
    let (c, screen) = x11rb::connect(None).ok()?;
    let root = c.setup().roots.get(screen)?.root;
    let active = atom(&c, b"_NET_ACTIVE_WINDOW")?;
    let client_list = atom(&c, b"_NET_CLIENT_LIST")?;
    let wm_pid = atom(&c, b"_NET_WM_PID")?;
    let win = prop32(&c, root, active, AtomEnum::WINDOW)
        .first()
        .copied()
        .unwrap_or(0);
    let active_pid = (win != 0)
        .then(|| prop32(&c, win, wm_pid, AtomEnum::CARDINAL).first().copied())
        .flatten();
    let mut client_pids: Vec<u32> = prop32(&c, root, client_list, AtomEnum::WINDOW)
        .into_iter()
        .filter_map(|w| prop32(&c, w, wm_pid, AtomEnum::CARDINAL).first().copied())
        .collect();
    client_pids.sort_unstable();
    client_pids.dedup();
    Some(XFocus {
        active_pid,
        client_pids,
    })
}

/// The window manager's active window (`_NET_ACTIVE_WINDOW`).
#[derive(Debug, Clone)]
pub struct ActiveWindow {
    pub pid: Option<u32>,
    pub title: String,
    pub rect: Rect,
}

pub fn active_window() -> Option<ActiveWindow> {
    std::env::var_os("DISPLAY")?;
    let (c, screen) = x11rb::connect(None).ok()?;
    let root = c.setup().roots.get(screen)?.root;
    let active = atom(&c, b"_NET_ACTIVE_WINDOW")?;
    let wm_pid = atom(&c, b"_NET_WM_PID")?;
    let net_name = atom(&c, b"_NET_WM_NAME")?;
    let utf8 = atom(&c, b"UTF8_STRING")?;
    let win = *prop32(&c, root, active, AtomEnum::WINDOW).first()?;
    if win == 0 {
        return None;
    }
    let pid = prop32(&c, win, wm_pid, AtomEnum::CARDINAL).first().copied();
    let title = prop_str(&c, win, net_name, utf8)
        .or_else(|| prop_str(&c, win, AtomEnum::WM_NAME.into(), AtomEnum::STRING))
        .unwrap_or_default();
    let geo = c.get_geometry(win).ok()?.reply().ok()?;
    let tr = c
        .translate_coordinates(win, root, 0, 0)
        .ok()?
        .reply()
        .ok()?;
    Some(ActiveWindow {
        pid,
        title,
        rect: Rect::new(
            tr.dst_x as i32,
            tr.dst_y as i32,
            geo.width as i32,
            geo.height as i32,
        ),
    })
}
