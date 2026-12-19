//! Linux backend: AT-SPI2 over D-Bus (zbus, no libatspi).
//!
//! Design:
//! - One cached connection to the accessibility bus (`org.a11y.Bus.GetAddress` on the
//!   session bus, or `$AT_SPI_BUS_ADDRESS`).
//! - The tree is walked breadth-first in chunks of [`CHUNK`] nodes. For every node of a
//!   chunk the six calls we need (`GetRole`, `GetState`, `Properties.GetAll(Accessible)`,
//!   `GetInterfaces`, `Component.GetExtents`, `GetChildren`) are sent *concurrently* on the
//!   one connection (D-Bus pipelining), so a chunk costs about one round trip instead of
//!   `6 × 64`. A second, small phase fills values and empty names (Text, Value,
//!   relations) only for the nodes that will be kept.
//! - Every call has a timeout (`min(per-call timeout, remaining budget)`); an application
//!   that times out once is marked dead for the rest of the snapshot, so a frozen app
//!   costs at most one timeout. When the wall-clock budget is exhausted the partial tree
//!   is returned with `truncated: true`.
//! - `interactiveOnly` prunes subtrees that are not SHOWING or lie outside their window.
//!
//! Toolkit notes (what must be set for apps to expose a tree), see also `README.md`:
//! - GTK 3: atk-bridge is loaded unless `NO_AT_BRIDGE=1`. GTK 4: always (`GTK_A11Y=none`
//!   disables it). WebKitGTK: exposed through the UI process (WebKit ≥ 2.40).
//! - Qt 5/6: only when `org.a11y.Status.IsEnabled` is true at app start, or
//!   `QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1` / `QT_ACCESSIBILITY=1`.
//! - Chromium / Chrome / Electron: `--force-renderer-accessibility` (or env
//!   `ACCESSIBILITY_ENABLED=1`); otherwise only the browser chrome is exposed.
//! - Firefox: `GNOME_ACCESSIBILITY=1` or `IsEnabled` true at start.
//! - Java: java-atk-wrapper (`-Djavax.accessibility.assistive_technologies=…AtkWrapper`).

use std::cell::RefCell;
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use futures_util::future::join_all;
use zbus::Connection;
use zbus::zvariant::{OwnedObjectPath, OwnedValue, Type};

#[path = "linux_page.rs"]
pub(crate) mod page;

use crate::error::{Error, Result};
use crate::model::{RawNode, clip_text, finalize, is_interesting};
use crate::roles::{
    AtspiStates, RoleClass, atspi_role, atspi_state as st, atspi_states, role_class,
};
use crate::types::{
    A11yOptions, A11yScope, A11ySnapshot, CoordSpace, Rect, TargetWindow, WindowInfo, now_ms,
};

const REGISTRY: &str = "org.a11y.atspi.Registry";
const ROOT_PATH: &str = "/org/a11y/atspi/accessible/root";
const NULL_PATH: &str = "/org/a11y/atspi/null";
const ACC: &str = "org.a11y.atspi.Accessible";
const COMPONENT: &str = "org.a11y.atspi.Component";
const TEXT: &str = "org.a11y.atspi.Text";
const VALUE: &str = "org.a11y.atspi.Value";
const PROPS: &str = "org.freedesktop.DBus.Properties";

/// Nodes fetched concurrently per round.
const CHUNK: usize = 64;
/// Children enumerated per node at most (huge lists / tables).
const CHILD_CAP: usize = 1000;
/// Per-call timeout (a healthy app answers in < 5 ms).
const CALL_TIMEOUT: Duration = Duration::from_millis(250);
/// AT-SPI coord types.
const COORD_SCREEN: u32 = 0;
const COORD_WINDOW: u32 = 1;
/// Relation type LABELLED_BY.
const REL_LABELLED_BY: u32 = 2;

type ObjRef = (String, OwnedObjectPath);

static CONN: Mutex<Option<Connection>> = Mutex::new(None);

fn block_on<F: std::future::Future>(f: F) -> F::Output {
    async_io::block_on(f)
}

async fn with_timeout<T>(t: Duration, f: impl std::future::Future<Output = T>) -> Option<T> {
    futures_lite::future::or(async { Some(f.await) }, async {
        async_io::Timer::after(t).await;
        None
    })
    .await
}

async fn bus_address() -> Result<String> {
    if let Ok(a) = std::env::var("AT_SPI_BUS_ADDRESS") {
        if !a.is_empty() {
            return Ok(a);
        }
    }
    let session = with_timeout(Duration::from_secs(2), Connection::session())
        .await
        .ok_or_else(|| Error::Unavailable("session bus connection timed out".into()))?
        .map_err(|e| Error::Unavailable(format!("session bus: {e}")))?;
    let reply = with_timeout(
        Duration::from_secs(2),
        session.call_method(
            Some("org.a11y.Bus"),
            "/org/a11y/bus",
            Some("org.a11y.Bus"),
            "GetAddress",
            &(),
        ),
    )
    .await
    .ok_or_else(|| Error::Unavailable("org.a11y.Bus.GetAddress timed out".into()))?
    .map_err(|e| Error::Unavailable(format!("org.a11y.Bus.GetAddress: {e}")))?;
    reply
        .body()
        .deserialize::<String>()
        .map_err(|e| Error::Unavailable(e.to_string()))
}

async fn connect() -> Result<Connection> {
    let addr = bus_address().await?;
    let builder = zbus::connection::Builder::address(addr.as_str())
        .map_err(|e| Error::Unavailable(format!("bad AT-SPI bus address {addr}: {e}")))?
        .method_timeout(Duration::from_secs(3));
    with_timeout(Duration::from_secs(3), builder.build())
        .await
        .ok_or_else(|| Error::Unavailable("AT-SPI bus connection timed out".into()))?
        .map_err(|e| Error::Unavailable(format!("AT-SPI bus: {e}")))
}

fn connection() -> Result<Connection> {
    let mut g = CONN.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(c) = g.as_ref() {
        return Ok(c.clone());
    }
    let c = block_on(connect())?;
    *g = Some(c.clone());
    Ok(c)
}

fn drop_connection() {
    *CONN.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

/// Read (and optionally set) `org.a11y.Status.IsEnabled` on the session bus.
/// Setting it makes Qt / Firefox / Chromium (started afterwards) expose their tree.
pub fn set_enabled(enable: bool) -> Result<bool> {
    block_on(async {
        let session = with_timeout(Duration::from_secs(2), Connection::session())
            .await
            .ok_or_else(|| Error::Unavailable("session bus timeout".into()))?
            .map_err(|e| Error::Unavailable(e.to_string()))?;
        let get = with_timeout(
            Duration::from_secs(2),
            session.call_method(
                Some("org.a11y.Bus"),
                "/org/a11y/bus",
                Some(PROPS),
                "Get",
                &("org.a11y.Status", "IsEnabled"),
            ),
        )
        .await
        .ok_or_else(|| Error::Unavailable("IsEnabled timeout".into()))?
        .map_err(|e| Error::Unavailable(e.to_string()))?;
        let v: OwnedValue = get
            .body()
            .deserialize()
            .map_err(|e| Error::Backend(e.to_string()))?;
        let cur = bool::try_from(&*v).unwrap_or(false);
        if cur || !enable {
            return Ok(cur);
        }
        let val = zbus::zvariant::Value::from(true);
        with_timeout(
            Duration::from_secs(2),
            session.call_method(
                Some("org.a11y.Bus"),
                "/org/a11y/bus",
                Some(PROPS),
                "Set",
                &("org.a11y.Status", "IsEnabled", val),
            ),
        )
        .await
        .ok_or_else(|| Error::Unavailable("IsEnabled set timeout".into()))?
        .map_err(|e| Error::Unavailable(e.to_string()))?;
        // at-spi-bus-launcher saves it in GSettings (org.gnome.desktop.interface
        // toolkit-accessibility): it would outlive OpenDive. Remember that we turned it on.
        FLIPPED.store(true, std::sync::atomic::Ordering::SeqCst);
        if let Some(m) = MARKER.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            let _ = std::fs::write(m, b"org.a11y.Status.IsEnabled was turned on by OpenDive\n");
        }
        log::info!("od-a11y: desktop accessibility flag turned on (restored when OpenDive quits)");
        Ok(true)
    })
}

/// OpenDive turned `IsEnabled` on (this run, or a previous run that did not quit cleanly).
static FLIPPED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static MARKER: Mutex<Option<std::path::PathBuf>> = Mutex::new(None);

/// File that records "OpenDive turned the flag on", so a run that crashed before restoring it is
/// cleaned up by the next one. An existing marker adopts the flag.
pub fn set_flag_marker(path: std::path::PathBuf) {
    if path.exists() {
        FLIPPED.store(true, std::sync::atomic::Ordering::SeqCst);
    }
    *MARKER.lock().unwrap_or_else(|e| e.into_inner()) = Some(path);
}

/// A screen reader runs (Orca): it needs the flag, never switch it off under it.
fn screen_reader_running() -> bool {
    let me = own_uid();
    std::fs::read_dir("/proc")
        .map(|it| {
            it.flatten().any(|e| {
                let n = e.file_name();
                let Some(n) = n.to_str() else { return false };
                if !n.bytes().all(|b| b.is_ascii_digit()) {
                    return false;
                }
                let owned = std::fs::metadata(e.path())
                    .map(|m| std::os::unix::fs::MetadataExt::uid(&m) == me)
                    .unwrap_or(false);
                owned
                    && std::fs::read_to_string(e.path().join("comm"))
                        .is_ok_and(|c| c.trim() == "orca")
            })
        })
        .unwrap_or(false)
}

/// The uid of this process, from `/proc/self` (no libc call).
fn own_uid() -> u32 {
    std::fs::metadata("/proc/self")
        .map(|m| std::os::unix::fs::MetadataExt::uid(&m))
        .unwrap_or(u32::MAX)
}

/// Put `IsEnabled` back to false if OpenDive turned it on and no screen reader runs. Returns true
/// when it was switched off.
pub fn restore_enabled() -> bool {
    if !FLIPPED.swap(false, std::sync::atomic::Ordering::SeqCst) {
        return false;
    }
    let marker = MARKER.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if screen_reader_running() {
        log::info!("od-a11y: a screen reader runs: the accessibility flag stays on");
        if let Some(m) = marker {
            let _ = std::fs::remove_file(m);
        }
        return false;
    }
    let ok = block_on(async {
        let session = with_timeout(Duration::from_secs(2), Connection::session())
            .await?
            .ok()?;
        let val = zbus::zvariant::Value::from(false);
        with_timeout(
            Duration::from_secs(2),
            session.call_method(
                Some("org.a11y.Bus"),
                "/org/a11y/bus",
                Some(PROPS),
                "Set",
                &("org.a11y.Status", "IsEnabled", val),
            ),
        )
        .await?
        .ok()
    })
    .is_some();
    if ok {
        log::info!("od-a11y: desktop accessibility flag restored (off)");
        if let Some(m) = marker {
            let _ = std::fs::remove_file(m);
        }
    } else {
        log::warn!("od-a11y: could not switch the desktop accessibility flag back off");
    }
    ok
}

/// `available()`: the AT-SPI bus and registry answer. Also turns `IsEnabled` on.
pub fn available(enable: bool) -> bool {
    if enable {
        if let Err(e) = set_enabled(true) {
            log::debug!("od-a11y: cannot set org.a11y.Status.IsEnabled: {e}");
        }
    }
    let Ok(conn) = connection() else { return false };
    let w = Walker::new(conn, Instant::now() + Duration::from_secs(1));
    let ok =
        block_on(w.call::<_, Vec<ObjRef>>(REGISTRY, ROOT_PATH, ACC, "GetChildren", &())).is_ok();
    if !ok {
        drop_connection();
    }
    ok
}

#[derive(Debug)]
enum CallErr {
    Timeout,
    Dead,
    Failed,
}

/// Raw per-node data from the first phase.
#[derive(Debug, Default, Clone)]
struct Info {
    role: u32,
    states: AtspiStates,
    name: String,
    description: String,
    ifaces: Vec<String>,
    extents: Option<Rect>,
    children: Option<Vec<ObjRef>>,
}

impl Info {
    fn has_iface(&self, short: &str) -> bool {
        self.ifaces
            .iter()
            .any(|i| i.rsplit('.').next() == Some(short))
    }
}

struct Walker {
    conn: Connection,
    deadline: Instant,
    call_timeout: Duration,
    dead: RefCell<HashSet<String>>,
    timed_out: RefCell<bool>,
}

impl Walker {
    fn new(conn: Connection, deadline: Instant) -> Self {
        Self {
            conn,
            deadline,
            call_timeout: CALL_TIMEOUT,
            dead: RefCell::new(HashSet::new()),
            timed_out: RefCell::new(false),
        }
    }

    async fn call<B, R>(
        &self,
        dest: &str,
        path: &str,
        iface: &str,
        method: &str,
        body: &B,
    ) -> std::result::Result<R, CallErr>
    where
        B: serde::Serialize + zbus::zvariant::DynamicType,
        R: serde::de::DeserializeOwned + Type,
    {
        if self.dead.borrow().contains(dest) {
            return Err(CallErr::Dead);
        }
        let remaining = self.deadline.saturating_duration_since(Instant::now());
        let t = remaining.min(self.call_timeout);
        if t.is_zero() {
            *self.timed_out.borrow_mut() = true;
            return Err(CallErr::Timeout);
        }
        let fut = self
            .conn
            .call_method(Some(dest), path, Some(iface), method, body);
        match with_timeout(t, fut).await {
            None => {
                *self.timed_out.borrow_mut() = true;
                if t == self.call_timeout {
                    log::debug!(
                        "od-a11y: {dest} did not answer {iface}.{method} within {t:?}; skipping it"
                    );
                    self.dead.borrow_mut().insert(dest.to_string());
                }
                Err(CallErr::Timeout)
            }
            Some(Err(zbus::Error::InputOutput(e))) if e.kind() == std::io::ErrorKind::TimedOut => {
                self.dead.borrow_mut().insert(dest.to_string());
                Err(CallErr::Timeout)
            }
            Some(Err(_)) => Err(CallErr::Failed),
            Some(Ok(msg)) => msg.body().deserialize::<R>().map_err(|_| CallErr::Failed),
        }
    }

    async fn fetch(&self, o: &ObjRef, with_children: bool) -> Option<Info> {
        let (d, p) = (o.0.as_str(), o.1.as_str());
        if p == NULL_PATH {
            return None;
        }
        let role = self.call::<_, u32>(d, p, ACC, "GetRole", &());
        let state = self.call::<_, Vec<u32>>(d, p, ACC, "GetState", &());
        let props = self.call::<_, HashMap<String, OwnedValue>>(d, p, PROPS, "GetAll", &(ACC,));
        let ifaces = self.call::<_, Vec<String>>(d, p, ACC, "GetInterfaces", &());
        let ext =
            self.call::<_, (i32, i32, i32, i32)>(d, p, COMPONENT, "GetExtents", &(COORD_SCREEN,));
        let children = async {
            if with_children {
                self.call::<_, Vec<ObjRef>>(d, p, ACC, "GetChildren", &())
                    .await
                    .ok()
            } else {
                None
            }
        };
        let (role, state, props, ifaces, ext, children) =
            futures_util::join!(role, state, props, ifaces, ext, children);
        let role = role.ok()?;
        let props = props.unwrap_or_default();
        // U+FFFC marks embedded objects (e.g. a checkbox inside its <label>).
        let s = |k: &str| {
            props
                .get(k)
                .and_then(|v| String::try_from(&**v).ok())
                .map(|t| t.replace('\u{fffc}', "").trim().to_string())
                .unwrap_or_default()
        };
        Some(Info {
            role,
            states: state
                .map(|w| AtspiStates::from_words(&w))
                .unwrap_or_default(),
            name: s("Name"),
            description: s("Description"),
            ifaces: ifaces.unwrap_or_default(),
            extents: ext.ok().map(|(x, y, w, h)| Rect::new(x, y, w, h)),
            children,
        })
    }

    async fn name_of(&self, o: &ObjRef) -> Option<String> {
        let v = self
            .call::<_, OwnedValue>(&o.0, o.1.as_str(), PROPS, "Get", &(ACC, "Name"))
            .await
            .ok()?;
        String::try_from(&*v).ok()
    }

    async fn text_of(&self, o: &ObjRef, max: i32) -> Option<String> {
        match self
            .call::<_, String>(&o.0, o.1.as_str(), TEXT, "GetText", &(0i32, max))
            .await
        {
            Ok(t) => Some(t),
            // Some toolkits reject an end offset past the text: ask for everything.
            Err(CallErr::Failed) => self
                .call::<_, String>(&o.0, o.1.as_str(), TEXT, "GetText", &(0i32, -1i32))
                .await
                .ok(),
            Err(_) => None,
        }
    }

    async fn value_of(&self, o: &ObjRef) -> Option<f64> {
        let v = self
            .call::<_, OwnedValue>(&o.0, o.1.as_str(), PROPS, "Get", &(VALUE, "CurrentValue"))
            .await
            .ok()?;
        f64::try_from(&*v).ok()
    }

    async fn labelled_by(&self, o: &ObjRef) -> Option<String> {
        let rels = self
            .call::<_, Vec<(u32, Vec<ObjRef>)>>(&o.0, o.1.as_str(), ACC, "GetRelationSet", &())
            .await
            .ok()?;
        let targets: Vec<ObjRef> = rels
            .into_iter()
            .filter(|(t, _)| *t == REL_LABELLED_BY)
            .flat_map(|(_, v)| v)
            .collect();
        let mut parts = Vec::new();
        for t in targets.iter().take(3) {
            if let Some(n) = self.name_of(t).await.filter(|n| !n.trim().is_empty()) {
                parts.push(n.trim().to_string());
            } else if let Some(n) = self.text_of(t, 200).await.filter(|n| !n.trim().is_empty()) {
                parts.push(n.trim().to_string());
            }
        }
        (!parts.is_empty()).then(|| parts.join(" "))
    }

    async fn pid_of(&self, bus: &str) -> Option<u32> {
        self.call::<_, u32>(
            "org.freedesktop.DBus",
            "/org/freedesktop/DBus",
            "org.freedesktop.DBus",
            "GetConnectionUnixProcessID",
            &(bus,),
        )
        .await
        .ok()
    }
}

/// A top-level window candidate.
#[derive(Debug, Clone)]
struct Top {
    obj: ObjRef,
    app_name: String,
    pid: Option<u32>,
    info: Info,
}

impl Top {
    fn active(&self) -> bool {
        self.info.states.has(st::ACTIVE)
    }
    fn visible(&self) -> bool {
        let s = self.info.states;
        (s.has(st::SHOWING) || s.has(st::VISIBLE))
            && !s.has(st::ICONIFIED)
            && self.info.extents.is_some_and(|r| !r.is_empty())
    }
}

/// Apps whose top-levels are never what the user means by "window".
fn ignored_app(name: &str) -> bool {
    matches!(
        name,
        "gnome-shell" | "mutter-x11-frames" | "xdg-desktop-portal-gnome" | "gsd-media-keys"
    )
}

async fn discover(w: &Walker) -> Result<Vec<Top>> {
    let apps = w
        .call::<_, Vec<ObjRef>>(REGISTRY, ROOT_PATH, ACC, "GetChildren", &())
        .await
        .map_err(|e| Error::Unavailable(format!("AT-SPI registry did not answer ({e:?})")))?;
    let per_app = join_all(apps.iter().map(|app| async move {
        let (name, children, pid) = futures_util::join!(
            w.name_of(app),
            w.call::<_, Vec<ObjRef>>(&app.0, app.1.as_str(), ACC, "GetChildren", &()),
            w.pid_of(&app.0)
        );
        let name = name.unwrap_or_default();
        if ignored_app(&name) {
            return Vec::new();
        }
        let children = children.unwrap_or_default();
        let infos = join_all(children.iter().take(64).map(|c| w.fetch(c, false))).await;
        children
            .into_iter()
            .zip(infos)
            .filter_map(|(obj, info)| {
                info.map(|info| Top {
                    obj,
                    app_name: name.clone(),
                    pid,
                    info,
                })
            })
            .collect::<Vec<_>>()
    }))
    .await;
    Ok(per_app.into_iter().flatten().collect())
}

/// Match the X11 active window (pid, title, rect) to an accessible top-level: same pid
/// and title; else same pid and containing the X window's centre; else the largest
/// visible frame of that pid.
fn pick_x11_active<'a>(tops: &'a [Top], xa: &crate::x11::ActiveWindow) -> Option<&'a Top> {
    let same_pid: Vec<&Top> = tops
        .iter()
        .filter(|t| t.pid.is_some() && t.pid == xa.pid && t.visible())
        .collect();
    if let Some(t) = same_pid
        .iter()
        .find(|t| !xa.title.is_empty() && t.info.name == xa.title)
    {
        return Some(t);
    }
    let (cx, cy) = xa.rect.center();
    let contains = |r: &Rect| cx >= r.x && cy >= r.y && cx < r.right() && cy < r.bottom();
    let area = |t: &&&Top| {
        t.info
            .extents
            .map(|r| r.width as i64 * r.height as i64)
            .unwrap_or(0)
    };
    same_pid
        .iter()
        .filter(|t| {
            t.info.extents.is_some_and(|r| contains(&r))
                && role_class(atspi_role(t.info.role)) == RoleClass::Window
        })
        .max_by_key(area)
        .or_else(|| {
            same_pid
                .iter()
                .filter(|t| role_class(atspi_role(t.info.role)) == RoleClass::Window)
                .max_by_key(area)
        })
        .copied()
}

/// Rank of an ACTIVE candidate: real windows/dialogs first; a dialog over its parent wins (both may
/// be ACTIVE).
fn active_rank(t: &Top) -> u8 {
    let r = atspi_role(t.info.role);
    (role_class(r) == RoleClass::Window) as u8 * 2 + (r == "dialog") as u8
}

/// The active top-level window.
///
/// X11: the one whose state says ACTIVE, else the window manager's `_NET_ACTIVE_WINDOW`.
/// Wayland: the compositor does not say which window has the focus; every toolkit reports its own
/// ACTIVE state, and a stale one makes two apps "active" (an action of the agent was tagged
/// `chrome` while Firefox had the focus). The X server of XWayland still knows the XWayland side:
/// an XWayland app that is not `_NET_ACTIVE_WINDOW` does not have the focus. If several apps
/// remain, nobody can tell: `None` (unknown) rather than a guess.
fn pick_active(tops: &[Top]) -> Option<&Top> {
    let cands: Vec<&Top> = tops.iter().filter(|t| t.active() && t.visible()).collect();
    if !session_is_wayland() {
        if let Some(t) = cands.iter().copied().max_by_key(|t| active_rank(t)) {
            return Some(t);
        }
        // Some toolkits (Chromium) do not set ACTIVE: ask the X11 window manager.
        return crate::x11::active_window().and_then(|xa| pick_x11_active(tops, &xa));
    }
    let x = crate::x11::focus_info();
    let xf = x.as_ref().map(|x| (x.active_pid, x.client_pids.as_slice()));
    if !cands.is_empty() {
        let picked = disambiguate_wayland(cands, xf);
        if picked.is_none() {
            log::debug!("od-a11y: several applications claim the focus; active window unknown");
        }
        return picked;
    }
    // Nobody claims the focus. An XWayland app that is the X active window has it.
    if let Some(ap) = x.as_ref().and_then(|x| x.active_pid)
        && tops.iter().any(|t| t.pid == Some(ap))
        && let Some(xa) = crate::x11::active_window()
    {
        return pick_x11_active(tops, &xa);
    }
    // Chromium-based apps (Chrome, Brave, Edge, Electron) never report ACTIVE on Wayland (measured
    // 18 Dec 2026, Chrome 156 native Wayland): when no app claims the focus and exactly one such
    // app shows a window, it is the one in use (the others track their activation and would say).
    let me = std::process::id();
    let shown: Vec<&Top> = tops
        .iter()
        .filter(|t| {
            t.visible()
                && role_class(atspi_role(t.info.role)) == RoleClass::Window
                && t.pid.is_some_and(|p| p != me)
                && !xf.is_some_and(|(_, clients)| t.pid.is_some_and(|p| clients.contains(&p)))
        })
        .collect();
    let picked = pick_unclaimed(shown, page::chromium_family);
    if picked.is_none() {
        log::debug!("od-a11y: no application claims the focus; active window unknown");
    }
    picked
}

/// Backend id of a top-level (`WindowInfo::id`).
fn top_id(t: &Top) -> String {
    format!("atspi:{}{}", t.obj.0, t.obj.1.as_str())
}

/// The window to read and whether it is the focused one.
///
/// The active window, unless it is unknown or one of this process's own windows (`me`: OpenDive's
/// panel, which has the focus whenever the user touches it — pause, resume, a steering message):
/// then the caller's target window (the one the agent works in) if it still shows, with
/// `focused = false` so the caller never takes it for the active app. Without a usable target, the
/// active window as before (or nothing).
fn choose_window<'a>(
    tops: &'a [Top],
    active: Option<&'a Top>,
    target: Option<&TargetWindow>,
    me: u32,
) -> Option<(&'a Top, bool)> {
    if let Some(a) = active
        && a.pid != Some(me)
    {
        return Some((a, true));
    }
    if let Some(t) = target.and_then(|t| find_target(tops, t, me)) {
        return Some((t, false));
    }
    active.map(|a| (a, true))
}

/// The top-level described by `target` among the windows that still show (never one of `me`):
/// same id; else same pid and title; else the largest window of that pid (a browser's title
/// follows its page); without a pid, the only window with that title.
fn find_target<'a>(tops: &'a [Top], target: &TargetWindow, me: u32) -> Option<&'a Top> {
    let shown: Vec<&'a Top> = tops
        .iter()
        .filter(|t| t.visible() && t.pid != Some(me))
        .collect();
    if let Some(id) = target.id.as_deref()
        && let Some(t) = shown.iter().copied().find(|t| top_id(t) == id)
    {
        return Some(t);
    }
    let titled = |t: &&'a Top| !target.title.is_empty() && t.info.name == target.title;
    let Some(pid) = target.pid else {
        let mut same = shown.iter().copied().filter(titled);
        return match (same.next(), same.next()) {
            (Some(t), None) => Some(t),
            _ => None,
        };
    };
    let of_pid: Vec<&'a Top> = shown.into_iter().filter(|t| t.pid == Some(pid)).collect();
    if let Some(t) = of_pid.iter().copied().find(titled) {
        return Some(t);
    }
    let area = |t: &&Top| {
        t.info
            .extents
            .map(|r| r.width as i64 * r.height as i64)
            .unwrap_or(0)
    };
    of_pid
        .into_iter()
        .filter(|t| role_class(atspi_role(t.info.role)) == RoleClass::Window)
        .max_by_key(|t| (!t.info.name.is_empty(), area(t)))
}

/// [`pick_active`] when no app claims the focus: the largest named window of the only
/// Chromium-based app among the windows shown, else unknown.
fn pick_unclaimed<'a>(shown: Vec<&'a Top>, chromium: impl Fn(u32) -> bool) -> Option<&'a Top> {
    let mut pids: Vec<u32> = shown
        .iter()
        .filter_map(|t| t.pid)
        .filter(|p| chromium(*p))
        .collect();
    pids.sort_unstable();
    pids.dedup();
    let [pid] = pids[..] else {
        return None;
    };
    let area = |t: &&Top| {
        t.info
            .extents
            .map(|r| r.width as i64 * r.height as i64)
            .unwrap_or(0)
    };
    shown
        .into_iter()
        .filter(|t| t.pid == Some(pid))
        .max_by_key(|t| (!t.info.name.is_empty(), area(t)))
}

/// [`pick_active`] on Wayland, given the XWayland focus facts `(active pid, XWayland client pids)`.
fn disambiguate_wayland<'a>(
    mut cands: Vec<&'a Top>,
    x: Option<(Option<u32>, &[u32])>,
) -> Option<&'a Top> {
    let apps = |c: &[&Top]| {
        let mut p: Vec<Option<u32>> = c.iter().map(|t| t.pid).collect();
        p.sort_unstable();
        p.dedup();
        p.len()
    };
    if apps(&cands) > 1
        && let Some((active_pid, clients)) = x
    {
        if let Some(ap) = active_pid.filter(|ap| cands.iter().any(|t| t.pid == Some(*ap))) {
            cands.retain(|t| t.pid == Some(ap));
        } else {
            cands.retain(|t| !t.pid.is_some_and(|p| clients.contains(&p)));
        }
    }
    if apps(&cands) > 1 {
        return None;
    }
    cands.into_iter().max_by_key(|t| active_rank(t))
}

fn session_is_wayland() -> bool {
    std::env::var("XDG_SESSION_TYPE")
        .map(|s| s == "wayland")
        .unwrap_or(false)
        || std::env::var_os("WAYLAND_DISPLAY").is_some_and(|v| !v.is_empty())
}

/// What the SCREEN extents of a window's subtree really are.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CoordKind {
    /// True screen coordinates.
    Screen,
    /// Window-relative although asked for SCREEN (GTK 3 on Wayland: SCREEN == WINDOW and
    /// the window "is" at 0,0).
    WindowRelative,
    /// The toolkit has no screen coordinates at all: every SCREEN position is (0,0) but
    /// WINDOW extents are fine (GTK 4, on X11 and Wayland alike).
    NoScreen,
}

/// Classify from the root's SCREEN extents and `(screen, window)` extents of a few
/// descendants.
pub(crate) fn classify_coords(
    wayland: bool,
    root: Option<Rect>,
    samples: &[(Rect, Rect)],
) -> CoordKind {
    if samples.is_empty() {
        return CoordKind::Screen;
    }
    let all_zero = samples.iter().all(|(s, _)| s.x == 0 && s.y == 0);
    let some_win_nonzero = samples.iter().any(|(_, w)| w.x != 0 || w.y != 0);
    if all_zero && some_win_nonzero {
        return CoordKind::NoScreen;
    }
    let at_origin = root.is_some_and(|r| r.x == 0 && r.y == 0);
    if wayland && at_origin && samples.iter().all(|(s, w)| s == w) {
        return CoordKind::WindowRelative;
    }
    CoordKind::Screen
}

/// Make every root's subtree screen-relative when possible (re-reading WINDOW extents for
/// toolkits without screen coordinates and adding the X11 window origin), and return the
/// coordinate space of the whole snapshot. If any window stays window-relative, all
/// windows are expressed relative to their own top-left corner for consistency.
async fn fix_coords(
    w: &Walker,
    raw: &mut [RawNode],
    objs: &[ObjRef],
    root_of: &[usize],
    wayland: bool,
) -> CoordSpace {
    let roots: Vec<usize> = (0..raw.len()).filter(|&i| raw[i].is_root).collect();
    let raw_ro: &[RawNode] = raw;
    let samples = join_all(roots.iter().map(|&ri| {
        // Deepest nodes first: outer containers often sit at the window origin.
        let picks: Vec<usize> = (0..raw_ro.len())
            .rev()
            .filter(|&i| {
                i != ri && root_of[i] == ri && raw_ro[i].bounds.is_some_and(|b| !b.is_empty())
            })
            .take(6)
            .collect();
        async move {
            let got = join_all(picks.iter().map(|&i| async move {
                let win = w
                    .call::<_, (i32, i32, i32, i32)>(
                        &objs[i].0,
                        objs[i].1.as_str(),
                        COMPONENT,
                        "GetExtents",
                        &(COORD_WINDOW,),
                    )
                    .await
                    .ok();
                win.map(|(x, y, ww, hh)| {
                    (
                        raw_ro[i].bounds.unwrap_or_default(),
                        Rect::new(x, y, ww, hh),
                    )
                })
            }))
            .await;
            got.into_iter().flatten().collect::<Vec<_>>()
        }
    }))
    .await;
    let kinds: Vec<CoordKind> = roots
        .iter()
        .zip(&samples)
        .map(|(&ri, s)| classify_coords(wayland, raw_ro[ri].bounds, s))
        .collect();

    let mut window_relative: Vec<usize> = Vec::new();
    let mut screen: Vec<usize> = Vec::new();
    for (&ri, kind) in roots.iter().zip(kinds) {
        if kind == CoordKind::Screen {
            screen.push(ri);
            continue;
        }
        log::debug!(
            "od-a11y: window {:?} reports {kind:?} coordinates",
            raw[ri].name
        );
        let members: Vec<usize> = (0..raw.len())
            .filter(|&i| i != ri && root_of[i] == ri)
            .collect();
        if kind == CoordKind::NoScreen {
            let ext = join_all(members.iter().map(|&i| {
                w.call::<_, (i32, i32, i32, i32)>(
                    &objs[i].0,
                    objs[i].1.as_str(),
                    COMPONENT,
                    "GetExtents",
                    &(COORD_WINDOW,),
                )
            }))
            .await;
            for (&i, e) in members.iter().zip(ext) {
                if let Ok((x, y, ww, hh)) = e {
                    raw[i].bounds = Some(Rect::new(x, y, ww, hh));
                }
            }
            fix_double_offsets(raw, &members);
            if let Some(b) = raw[ri].bounds.as_mut() {
                b.x = 0;
                b.y = 0;
            }
        }
        // Window origin: only knowable from X11 (X11 session, or an XWayland client).
        let origin = if wayland {
            None
        } else {
            let pid = w.pid_of(&objs[ri].0).await;
            crate::x11::client_rect(pid, &raw[ri].name)
        };
        match origin {
            Some((surface, visible)) => {
                for &i in &members {
                    if let Some(b) = raw[i].bounds.as_mut() {
                        b.x += surface.x;
                        b.y += surface.y;
                    }
                }
                raw[ri].bounds = Some(visible);
                screen.push(ri);
            }
            None => window_relative.push(ri),
        }
    }
    if window_relative.is_empty() {
        return CoordSpace::Screen;
    }
    for &ri in &screen {
        let Some(o) = raw[ri].bounds else { continue };
        for i in 0..raw.len() {
            if root_of[i] == ri {
                if let Some(b) = raw[i].bounds.as_mut() {
                    b.x -= o.x;
                    b.y -= o.y;
                }
            }
        }
    }
    CoordSpace::Window
}

/// GTK 4 bug workaround: a `GtkStackPage` accessible ("tab panel") reports the bounds of
/// its child widget, so the child's margin is counted twice and the child (and its whole
/// subtree) lands `margin` pixels too far right/down. A child that has exactly its
/// parent's size cannot sit at a non-zero offset inside it, so such an offset is removed
/// from the child's subtree. `members` must be in breadth-first order.
pub(crate) fn fix_double_offsets(raw: &mut [RawNode], members: &[usize]) {
    let set: HashSet<usize> = members.iter().copied().collect();
    let orig: HashMap<usize, Rect> = members
        .iter()
        .filter_map(|&i| raw[i].bounds.map(|b| (i, b)))
        .collect();
    let mut shift: HashMap<usize, (i32, i32)> = HashMap::new();
    for &i in members {
        let Some(p) = raw[i].parent else { continue };
        let inherited = if set.contains(&p) {
            shift.get(&p).copied().unwrap_or((0, 0))
        } else {
            (0, 0)
        };
        let mut own = (0, 0);
        if let (Some(c), Some(pb)) = (orig.get(&i), orig.get(&p)) {
            let (dx, dy) = (c.x - pb.x, c.y - pb.y);
            if !c.is_empty() && c.width == pb.width && c.height == pb.height && (dx != 0 || dy != 0)
            {
                own = (dx, dy);
            }
        }
        let total = (inherited.0 + own.0, inherited.1 + own.1);
        if total != (0, 0) {
            shift.insert(i, total);
            if let Some(b) = raw[i].bounds.as_mut() {
                b.x -= total.0;
                b.y -= total.1;
            }
        }
    }
}

fn exe_name(pid: u32) -> Option<String> {
    let p = std::fs::read_link(format!("/proc/{pid}/exe")).ok();
    let name = p
        .as_ref()
        .and_then(|p| p.file_name())
        .map(|s| s.to_string_lossy().into_owned())
        .or_else(|| {
            std::fs::read_to_string(format!("/proc/{pid}/comm"))
                .ok()
                .map(|s| s.trim().to_string())
        })?;
    Some(name.to_lowercase())
}

struct QItem {
    obj: ObjRef,
    parent: Option<usize>,
    is_root: bool,
    /// Index of the root RawNode (for viewport pruning).
    root: usize,
}

pub fn snapshot(opts: &A11yOptions) -> Result<A11ySnapshot> {
    let started = Instant::now();
    let budget = opts.time_budget();
    let conn = connection()?;
    let res = block_on(snapshot_async(conn, opts, started, budget));
    if let Err(Error::Unavailable(_)) = &res {
        drop_connection();
    }
    res
}

async fn snapshot_async(
    conn: Connection,
    opts: &A11yOptions,
    started: Instant,
    budget: Duration,
) -> Result<A11ySnapshot> {
    let deadline = started + budget;
    // The walk gets 80 % of the budget, enrichment the rest.
    let walk_deadline = started + budget.mul_f32(0.8);
    let w = Walker::new(conn, walk_deadline);
    let max_nodes = opts.max_nodes.max(1) as usize;
    let interactive = opts.interactive_only;

    let tops = discover(&w).await?;
    let chosen = choose_window(
        &tops,
        pick_active(&tops),
        opts.target.as_ref(),
        std::process::id(),
    );
    if let Some((t, false)) = chosen {
        log::debug!(
            "od-a11y: active window unknown or our own; reading the target window {:?} ({})",
            t.info.name,
            t.app_name
        );
    }
    let active: Option<&Top> = chosen.map(|c| c.0);
    let focused = chosen.is_some_and(|c| c.1);
    let roots: Vec<&Top> = match opts.scope {
        A11yScope::ActiveWindow => match active {
            Some(a) => vec![a],
            None => {
                let msg = if *w.timed_out.borrow() {
                    " (an application did not answer in time)"
                } else {
                    ""
                };
                return Err(Error::NoActiveWindow(msg.to_string()));
            }
        },
        A11yScope::Screen => {
            let mut v: Vec<&Top> = tops.iter().filter(|t| t.visible()).collect();
            // Active window first so it survives truncation.
            v.sort_by_key(|t| !t.active());
            v
        }
    };

    let window = match active {
        Some(a) => {
            let pid = w.pid_of(&a.obj.0).await;
            let app = pid
                .and_then(exe_name)
                .unwrap_or_else(|| a.app_name.to_lowercase());
            Some(WindowInfo {
                id: top_id(a),
                title: a.info.name.clone(),
                app,
                pid,
                bounds: a.info.extents.unwrap_or_default(),
                focused,
            })
        }
        None => None,
    };

    // ── Phase 1: breadth-first walk ──
    let mut raw: Vec<RawNode> = Vec::new();
    let mut objs: Vec<ObjRef> = Vec::new();
    let mut ifaces: Vec<Vec<String>> = Vec::new();
    // PASSWORD_TEXT nodes: their text is never read.
    let mut secret: Vec<bool> = Vec::new();
    let mut queue: VecDeque<QItem> = roots
        .iter()
        .map(|t| QItem {
            obj: t.obj.clone(),
            parent: None,
            is_root: true,
            root: usize::MAX,
        })
        .collect();
    let mut truncated = false;
    let mut candidates = 0usize;
    let target = max_nodes + max_nodes / 4 + 8;
    let visit_cap = if interactive {
        (max_nodes * 25).clamp(2000, 20000)
    } else {
        max_nodes
    };

    while !queue.is_empty() {
        if Instant::now() >= walk_deadline
            || raw.len() >= visit_cap
            || (interactive && candidates >= target)
        {
            truncated = true;
            break;
        }
        let take = CHUNK.min(queue.len()).min(visit_cap - raw.len());
        let chunk: Vec<QItem> = queue.drain(..take).collect();
        let infos = join_all(chunk.iter().map(|q| w.fetch(&q.obj, true))).await;
        for (q, info) in chunk.into_iter().zip(infos) {
            let Some(info) = info else {
                if q.is_root {
                    log::debug!("od-a11y: window {:?} did not answer", q.obj);
                }
                continue;
            };
            let role = atspi_role(info.role);
            let idx = raw.len();
            let root = if q.is_root { idx } else { q.root };
            let mut states = atspi_states(info.states, role);
            if q.is_root {
                states.retain(|s| *s != "offscreen");
            }
            let node = RawNode {
                parent: q.parent,
                role,
                name: info.name.clone(),
                value: None,
                description: Some(info.description.clone()).filter(|d| !d.trim().is_empty()),
                bounds: info.extents,
                states,
                actionable: info.has_iface("Action"),
                is_root: q.is_root,
            };
            let vp = if q.is_root {
                None
            } else {
                raw.get(root).and_then(|r: &RawNode| r.bounds)
            };
            let interesting = is_interesting(&node, vp.as_ref());
            if interesting && (role_class(role) != RoleClass::Text || !node.name.trim().is_empty())
            {
                candidates += 1;
            }
            // Expand children?
            // Prune by geometry first: wrapper nodes (GTK fillers, the WebKitWebView node)
            // often lack SHOWING although their content is on screen.
            let showing = info.states.has(st::SHOWING) || q.is_root;
            let expand = !interactive
                || match (info.extents, vp) {
                    (Some(b), Some(v)) if !b.is_empty() && !v.is_empty() => b.intersects(&v),
                    (Some(b), _) if !b.is_empty() => true,
                    _ => showing,
                };
            if expand {
                if let Some(children) = info.children.as_ref() {
                    if children.len() > CHILD_CAP {
                        truncated = true;
                    }
                    for c in children.iter().take(CHILD_CAP) {
                        if c.1.as_str() != NULL_PATH {
                            queue.push_back(QItem {
                                obj: c.clone(),
                                parent: Some(idx),
                                is_root: false,
                                root,
                            });
                        }
                    }
                }
            }
            raw.push(node);
            objs.push(q.obj);
            ifaces.push(info.ifaces);
            secret.push(info.role == 40);
        }
    }
    if *w.timed_out.borrow() {
        truncated = true;
    }

    let root_of: Vec<usize> = {
        let mut v: Vec<usize> = Vec::with_capacity(raw.len());
        for (i, r) in raw.iter().enumerate() {
            v.push(match r.parent {
                Some(p) if !r.is_root => v[p],
                _ => i,
            });
        }
        v
    };

    // ── Coordinates: make every window's subtree screen-relative when possible ──
    let coords = {
        let cw = Walker::new(w.conn.clone(), deadline);
        *cw.dead.borrow_mut() = w.dead.borrow().clone();
        fix_coords(&cw, &mut raw, &objs, &root_of, session_is_wayland()).await
    };

    // ── Phase 2: values and empty names ──
    let w2 = Walker::new(w.conn.clone(), deadline);
    *w2.dead.borrow_mut() = w.dead.borrow().clone();
    let has = |i: usize, short: &str| {
        ifaces[i]
            .iter()
            .any(|s| s.rsplit('.').next() == Some(short))
    };
    let todo: Vec<usize> = (0..raw.len())
        .filter(|&i| {
            let r = &raw[i];
            if r.is_root {
                return false;
            }
            if interactive {
                // Only nodes that would be kept if they had a name.
                let mut probe = r.clone();
                probe.name = "x".into();
                let vp = raw[root_of[i]].bounds;
                if !is_interesting(&probe, vp.as_ref()) {
                    return false;
                }
            }
            let class = role_class(r.role);
            let needs_value = matches!(
                r.role,
                "textbox"
                    | "combobox"
                    | "slider"
                    | "spinbutton"
                    | "progressbar"
                    | "scrollbar"
                    | "terminal"
            );
            let needs_name = r.name.trim().is_empty()
                && matches!(class, RoleClass::Interactive | RoleClass::Text);
            needs_value || needs_name
        })
        .collect();
    let enrich = join_all(todo.iter().map(|&i| {
        let (w2, r, o, has_text, has_value, password) = (
            &w2,
            &raw[i],
            &objs[i],
            has(i, "Text"),
            has(i, "Value"),
            secret[i],
        );
        async move {
            let mut value = None;
            let mut name = None;
            if matches!(r.role, "textbox" | "combobox" | "terminal") && has_text && !password {
                value = w2
                    .text_of(o, 2000)
                    .await
                    .map(|t| clip_text(&t.replace('\u{fffc}', ""), 500));
            } else if has_value
                && matches!(
                    r.role,
                    "slider" | "spinbutton" | "progressbar" | "scrollbar"
                )
            {
                value = w2.value_of(o).await.map(fmt_num);
            }
            if r.name.trim().is_empty()
                && matches!(role_class(r.role), RoleClass::Interactive | RoleClass::Text)
            {
                if role_class(r.role) == RoleClass::Interactive {
                    name = w2.labelled_by(o).await;
                }
                if name.is_none()
                    && has_text
                    && !matches!(
                        r.role,
                        "textbox" | "slider" | "spinbutton" | "progressbar" | "scrollbar"
                    )
                {
                    name = w2
                        .text_of(o, 300)
                        .await
                        .map(|t| clip_text(&t.replace('\u{fffc}', ""), 200))
                        .filter(|t| !t.is_empty());
                }
            }
            (value, name)
        }
    }))
    .await;
    for (&i, (value, name)) in todo.iter().zip(enrich) {
        if let Some(v) = value {
            raw[i].value = Some(v);
        }
        if let Some(n) = name {
            raw[i].name = n;
        }
    }
    for r in raw.iter_mut() {
        if r.name.trim().is_empty() {
            if let Some(d) = r.description.take() {
                r.name = d;
            }
        }
        if r.value.is_none() && matches!(r.role, "checkbox" | "radio" | "switch") {
            r.value = Some(
                if r.has_state("mixed") {
                    "mixed"
                } else if r.has_state("checked") {
                    "checked"
                } else {
                    "unchecked"
                }
                .into(),
            );
        }
    }

    let fin = finalize(&raw, interactive, max_nodes);
    let mut window = window;
    if let (Some(wi), Some(ai)) = (
        window.as_mut(),
        (0..raw.len()).find(|&i| raw[i].is_root && active.is_some_and(|a| objs[i] == a.obj)),
    ) {
        wi.bounds = raw[ai].bounds.unwrap_or_default();
    }
    log::debug!(
        "od-a11y: snapshot visited={} kept={} truncated={} in {:?}",
        raw.len(),
        fin.nodes.len(),
        truncated || fin.cut,
        started.elapsed()
    );
    Ok(A11ySnapshot {
        taken_at: now_ms(),
        window,
        nodes: fin.nodes,
        truncated: truncated || fin.cut,
        coords: Some(coords),
    })
}

fn fmt_num(v: f64) -> String {
    if v.fract() == 0.0 && v.abs() < 1e15 {
        format!("{}", v as i64)
    } else {
        format!("{:.2}", v)
            .trim_end_matches('0')
            .trim_end_matches('.')
            .to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn top(app: &str, pid: u32, active: bool) -> Top {
        let mut states = AtspiStates(0).with(st::SHOWING).with(st::VISIBLE);
        if active {
            states = states.with(st::ACTIVE);
        }
        Top {
            obj: (
                format!(":1.{pid}"),
                OwnedObjectPath::try_from("/org/a11y/atspi/accessible/1").unwrap(),
            ),
            app_name: app.into(),
            pid: Some(pid),
            info: Info {
                role: 23, // frame
                states,
                name: format!("{app} window"),
                description: String::new(),
                ifaces: Vec::new(),
                extents: Some(Rect::new(0, 0, 800, 600)),
                children: None,
            },
        }
    }

    #[test]
    fn wayland_chromium_window_is_the_active_one_only_when_alone() {
        let chrome = top("chrome", 20, false);
        let mut popup = top("chrome", 20, false);
        popup.info.name.clear();
        popup.info.extents = Some(Rect::new(0, 0, 808, 88));
        let editor = top("editor", 30, false);
        let brave = top("brave", 40, false);
        let is_chromium = |p: u32| p == 20 || p == 40;
        let name = |t: Option<&Top>| t.map(|t| (t.app_name.clone(), t.info.name.clone()));
        assert_eq!(
            name(pick_unclaimed(vec![&popup, &chrome, &editor], is_chromium)),
            Some(("chrome".into(), "chrome window".into()))
        );
        assert_eq!(
            name(pick_unclaimed(vec![&chrome, &brave], is_chromium)),
            None
        );
        assert_eq!(name(pick_unclaimed(vec![&editor], is_chromium)), None);
    }

    #[test]
    fn wayland_active_window_is_unknown_rather_than_guessed() {
        let ff = top("firefox", 10, true);
        let chrome = top("chrome", 20, true);
        let name = |t: Option<&Top>| t.map(|t| t.app_name.clone());
        // one app claims the focus: it is the active window
        assert_eq!(
            name(disambiguate_wayland(vec![&ff], None)),
            Some("firefox".into())
        );
        // two apps claim it and nothing else is known: unknown
        assert_eq!(name(disambiguate_wayland(vec![&ff, &chrome], None)), None);
        // Chrome runs through XWayland and is not the X active window: it does not have the focus
        assert_eq!(
            name(disambiguate_wayland(
                vec![&ff, &chrome],
                Some((None, &[20]))
            )),
            Some("firefox".into())
        );
        // the X active window is one of the candidates: that one
        assert_eq!(
            name(disambiguate_wayland(
                vec![&ff, &chrome],
                Some((Some(20), &[20]))
            )),
            Some("chrome".into())
        );
        // both native Wayland: X knows nothing about them
        assert_eq!(
            name(disambiguate_wayland(
                vec![&ff, &chrome],
                Some((None, &[99]))
            )),
            None
        );
    }

    #[test]
    fn target_window_stands_in_for_an_unknown_or_own_active_window() {
        const ME: u32 = 7;
        let calc = top("gnome-calculator", 30, false);
        let panel = top("opendive", ME, true);
        let editor = top("editor", 40, true);
        let tops = vec![calc.clone(), panel.clone(), editor.clone()];
        let target = TargetWindow {
            id: None,
            pid: Some(30),
            title: "gnome-calculator window".into(),
        };
        let pick = |active: Option<&Top>, target: Option<&TargetWindow>| {
            choose_window(&tops, active, target, ME).map(|(t, f)| (t.app_name.clone(), f))
        };
        // a known active window of another app: that one, focused (the target is not used)
        assert_eq!(
            pick(Some(&editor), Some(&target)),
            Some(("editor".into(), true))
        );
        // active window unknown (focus nowhere after a takeover): the target, NOT focused
        assert_eq!(
            pick(None, Some(&target)),
            Some(("gnome-calculator".into(), false))
        );
        // the active window is OpenDive's own panel: the target, not focused
        assert_eq!(
            pick(Some(&panel), Some(&target)),
            Some(("gnome-calculator".into(), false))
        );
        // no target: as before (the panel, or nothing)
        assert_eq!(pick(Some(&panel), None), Some(("opendive".into(), true)));
        assert_eq!(pick(None, None), None);
        // the target window is gone or minimised: nothing is guessed
        let mut hidden = calc.clone();
        hidden.info.states = hidden.info.states.with(st::ICONIFIED);
        let gone = vec![hidden, panel.clone()];
        assert!(choose_window(&gone, None, Some(&target), ME).is_none());
        // a target that names our own process is never used
        let own = TargetWindow {
            id: None,
            pid: Some(ME),
            title: "opendive window".into(),
        };
        assert_eq!(pick(None, Some(&own)), None);
    }

    #[test]
    fn target_window_matching() {
        let mut ff_a = top("firefox", 10, false);
        ff_a.obj.1 = OwnedObjectPath::try_from("/org/a11y/atspi/accessible/2").unwrap();
        ff_a.info.name = "Results - Firefox".into();
        let mut ff_b = top("firefox", 10, false);
        ff_b.info.name = "Mail - Firefox".into();
        ff_b.info.extents = Some(Rect::new(0, 0, 1200, 900));
        let chrome = top("chrome", 20, false);
        let tops = vec![ff_a.clone(), ff_b.clone(), chrome.clone()];
        let find = |t: TargetWindow| find_target(&tops, &t, 1).map(|t| t.info.name.clone());
        // by id first, whatever the title says now
        assert_eq!(
            find(TargetWindow {
                id: Some(top_id(&ff_a)),
                pid: Some(10),
                title: "old title".into()
            }),
            Some("Results - Firefox".into())
        );
        // same pid and title
        assert_eq!(
            find(TargetWindow {
                id: Some("atspi:gone".into()),
                pid: Some(10),
                title: "Results - Firefox".into()
            }),
            Some("Results - Firefox".into())
        );
        // the title changed (a browser follows its page): the largest window of that pid
        assert_eq!(
            find(TargetWindow {
                id: None,
                pid: Some(10),
                title: "Next page - Firefox".into()
            }),
            Some("Mail - Firefox".into())
        );
        // never another application's window
        assert_eq!(
            find(TargetWindow {
                id: None,
                pid: Some(99),
                title: "chrome window".into()
            }),
            None
        );
        // no pid: only a unique title
        assert_eq!(
            find(TargetWindow {
                id: None,
                pid: None,
                title: "chrome window".into()
            }),
            Some("chrome window".into())
        );
    }

    #[test]
    fn coordinate_classification() {
        let r = |x, y| Rect::new(x, y, 10, 10);
        let origin = Some(Rect::new(0, 0, 800, 600));
        // X11 GTK3: true screen coordinates.
        assert_eq!(
            classify_coords(
                false,
                Some(Rect::new(300, 200, 800, 600)),
                &[(r(305, 230), r(5, 5))]
            ),
            CoordKind::Screen
        );
        // X11, window genuinely at the origin.
        assert_eq!(
            classify_coords(false, origin, &[(r(5, 5), r(5, 5))]),
            CoordKind::Screen
        );
        // GTK3 on Wayland: SCREEN == WINDOW, window "at" 0,0.
        assert_eq!(
            classify_coords(true, origin, &[(r(5, 5), r(5, 5)), (r(40, 5), r(40, 5))]),
            CoordKind::WindowRelative
        );
        // XWayland app with real coordinates.
        assert_eq!(
            classify_coords(
                true,
                Some(Rect::new(300, 200, 800, 600)),
                &[(r(305, 205), r(5, 5))]
            ),
            CoordKind::Screen
        );
        // GTK4 (any session): SCREEN positions all zero, WINDOW fine.
        assert_eq!(
            classify_coords(false, origin, &[(r(0, 0), r(12, 37)), (r(0, 0), r(12, 77))]),
            CoordKind::NoScreen
        );
        assert_eq!(
            classify_coords(true, origin, &[(r(0, 0), r(12, 37))]),
            CoordKind::NoScreen
        );
        // Nothing to compare.
        assert_eq!(classify_coords(true, origin, &[]), CoordKind::Screen);
    }

    #[test]
    fn gtk4_stack_page_double_margin_is_removed() {
        // Real data from gnome-calculator (GTK 4.2x, WINDOW extents).
        let n = |parent: Option<usize>, b: Rect| RawNode {
            parent,
            role: "generic",
            bounds: Some(b),
            ..Default::default()
        };
        let mut raw = vec![
            RawNode {
                is_root: true,
                ..n(None, Rect::new(0, 0, 360, 616))
            },
            n(Some(0), Rect::new(0, 356, 360, 260)),  // group
            n(Some(1), Rect::new(12, 368, 336, 236)), // tab panel (stack page)
            n(Some(2), Rect::new(24, 380, 336, 236)), // its child: margin counted twice
            n(Some(3), Rect::new(24, 380, 64, 44)),   // button "C"
            n(Some(1), Rect::new(320, 293, 34, 34)),  // unrelated sibling subtree
        ];
        fix_double_offsets(&mut raw, &[1, 2, 3, 4, 5]);
        assert_eq!(raw[3].bounds, Some(Rect::new(12, 368, 336, 236)));
        assert_eq!(raw[4].bounds, Some(Rect::new(12, 368, 64, 44)));
        assert_eq!(raw[2].bounds, Some(Rect::new(12, 368, 336, 236)));
        assert_eq!(raw[5].bounds, Some(Rect::new(320, 293, 34, 34)));
    }

    #[test]
    fn numbers() {
        assert_eq!(fmt_num(3.0), "3");
        assert_eq!(fmt_num(0.5), "0.5");
        assert_eq!(fmt_num(1.239), "1.24");
    }
}
