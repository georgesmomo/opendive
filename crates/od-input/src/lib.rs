//! # od-input
//!
//! Mouse and keyboard injection, app/window launching and focus, user-takeover detection for
//! OpenDive. Serves `InputApi` and `AppsApi` of `packages/core/src/contracts/platform.ts`.
//!
//! ## Model
//! [`Input`] and [`Apps`] are cheap-to-clone, `Send + Sync` handles. **All calls block**:
//! [`Input::perform`] returns when the action is complete (an animated move takes up to
//! ~900 ms). From Tauri, call them from `async` commands through
//! `tauri::async_runtime::spawn_blocking`. Actions are serialised (one at a time);
//! [`Input::cancel`] from any thread aborts the action in flight (`Error::Cancelled`), releasing
//! held buttons / modifiers.
//!
//! Takeover detection: [`Input::start_watch`] spawns a watcher that calls your callback (from a
//! background thread) with a [`UserActivity`] when a human moves the mouse or types; the
//! agent's own injected events are ignored. [`Input::stop_watch`] stops it. Emit it to the UI as
//! the `od://input/user-activity` event.
//!
//! Coordinates are physical pixels of the virtual desktop (same space as `od-screen`).
//!
//! | | X11 | GNOME Wayland | Windows | macOS |
//! |---|---|---|---|---|
//! | inject | XTest (+ temporary keymap remap for any Unicode char) | Mutter RemoteDesktop (evdev keycodes resolved with xkbcommon against the current GNOME layout; chars the layout cannot type are pasted via the RemoteDesktop clipboard + Ctrl+V — replaces the clipboard, not for terminals; absolute motion on the ScreenCast stream, primary monitor only) | SendInput (`KEYEVENTF_UNICODE` text) | CGEvent (pointer) + enigo (keys, `CGEventKeyboardSetUnicodeString` text); needs the Accessibility permission |
//! | mouse takeover | pointer poll + XI2 raw events | pointer poll (cursor from the ScreenCast stream's cursor metadata) | pointer poll + `WH_MOUSE_LL` (injected flag) | pointer poll |
//! | keyboard takeover | XI2 raw key events (XTEST device filtered) | not possible (no global key events on Wayland) | `WH_KEYBOARD_LL` (injected flag) | HID idle time (`CGEventSourceSecondsSinceLastEventType`) |
//! | windows | EWMH | not available: `windows()` = `[]`, `active_window()` = `None`, `focus()` = `Unsupported` (Mutter has no public window list; `org.gnome.Shell.Introspect` is denied) | Win32 (`EnumWindows`, `SetForegroundWindow`) | CGWindowList + `NSRunningApplication.activate` (raises the owning app) |
//!
//! Backend choice: see `od_screen::linux_backend` (`OPENDIVE_NATIVE_BACKEND` / `OPENDIVE_INPUT_BACKEND`).

pub mod apps;
mod backend;
mod keymap;
pub mod keys;
pub mod path;
mod watch;

#[cfg(all(target_os = "linux", feature = "gnome-wayland"))]
mod gnome;
#[cfg(any(target_os = "windows", target_os = "macos"))]
mod native;
#[cfg(target_os = "linux")]
mod x11;
#[cfg(all(target_os = "linux", feature = "gnome-wayland"))]
mod xkb;

pub use apps::{Apps, InstalledApp};
pub use od_screen::{Point, Rect, WindowInfo};

use backend::InputBackend;
use keys::Key;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use watch::{Activity, Watcher};

/// Crate name, handy for logging / smoke tests.
pub const CRATE_NAME: &str = env!("CARGO_PKG_NAME");

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("unsupported: {0}")]
    Unsupported(String),
    #[error("unavailable: {0}")]
    Unavailable(String),
    #[error("permission denied: {0}")]
    PermissionDenied(String),
    #[error("invalid argument: {0}")]
    InvalidArgument(String),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("backend error: {0}")]
    Backend(String),
    /// [`Input::cancel`] was called.
    #[error("cancelled")]
    Cancelled,
    /// A human moved the pointer while the agent was moving it (only while watching).
    #[error("user took over")]
    UserTakeover,
}

impl serde::Serialize for Error {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

impl From<od_screen::Error> for Error {
    fn from(e: od_screen::Error) -> Self {
        use od_screen::Error as E;
        match e {
            E::Unsupported(s) => Error::Unsupported(s),
            E::Unavailable(s) => Error::Unavailable(s),
            E::PermissionDenied(s) => Error::PermissionDenied(s),
            E::InvalidArgument(s) => Error::InvalidArgument(s),
            E::Backend(s) | E::Encode(s) => Error::Backend(s),
        }
    }
}

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum MouseButton {
    #[default]
    Left,
    Right,
    Middle,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Modifier {
    Ctrl,
    Shift,
    Alt,
    Meta,
}

/// How the agent cursor travels: instant = teleport, others animate (slow → fast).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum CursorSpeed {
    Deliberate,
    #[default]
    Balanced,
    Fast,
    Instant,
}

/// JSON-compatible with the TS `InputAction` union (`{"type": "click", ...}`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum InputAction {
    Move {
        to: Point,
    },
    Click {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        at: Option<Point>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        button: Option<MouseButton>,
        /// 1..3
        #[serde(default, skip_serializing_if = "Option::is_none")]
        count: Option<u8>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        modifiers: Option<Vec<Modifier>>,
    },
    Drag {
        from: Point,
        to: Point,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        button: Option<MouseButton>,
    },
    /// dx/dy in wheel notches; positive dy scrolls down, positive dx scrolls right.
    Scroll {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        at: Option<Point>,
        #[serde(deserialize_with = "od_screen::de_i32")]
        dx: i32,
        #[serde(deserialize_with = "od_screen::de_i32")]
        dy: i32,
    },
    Type {
        text: String,
    },
    /// "Enter", "ctrl+c", "ctrl+shift+t", "alt+Tab", "meta", "cmdOrCtrl+s"…
    Key {
        combo: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ActivityKind {
    Mouse = 0,
    Keyboard = 1,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserActivity {
    pub kind: ActivityKind,
    /// Unix epoch milliseconds.
    pub at: u64,
}

/// What the active backend can do (for the permissions / diagnostics UI).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InputCapabilities {
    pub backend: &'static str,
    pub mouse_takeover: bool,
    pub keyboard_takeover: bool,
}

struct Inner {
    backend: Arc<dyn InputBackend>,
    op: Mutex<()>,
    cancel: AtomicBool,
    activity: Arc<Activity>,
    watcher: Mutex<Option<Watcher>>,
}

/// Input injection + takeover detection handle (cheap `Clone`, `Send + Sync`).
#[derive(Clone)]
pub struct Input {
    inner: Arc<Inner>,
}

/// Delay between the clicks of a double / triple click and around presses.
const CLICK_GAP: Duration = Duration::from_millis(45);
const PRESS_HOLD: Duration = Duration::from_millis(12);

/// Releases held buttons / keys if an action is aborted half-way.
struct Held<'a> {
    b: &'a dyn InputBackend,
    buttons: Vec<MouseButton>,
    keys: Vec<Key>,
}
impl Drop for Held<'_> {
    fn drop(&mut self) {
        for k in self.keys.drain(..).rev() {
            let _ = self.b.key(k, false);
        }
        for btn in self.buttons.drain(..) {
            let _ = self.b.button(btn, false);
        }
        let _ = self.b.flush();
    }
}

impl Input {
    /// Pick the backend for the current session (X11, GNOME Wayland, Windows, macOS).
    pub fn new() -> Result<Self> {
        Ok(Self::from_backend(auto_backend()?))
    }

    fn from_backend(backend: Arc<dyn InputBackend>) -> Self {
        log::info!("od-input: using {} backend", backend.name());
        Self {
            inner: Arc::new(Inner {
                backend,
                op: Mutex::new(()),
                cancel: AtomicBool::new(false),
                activity: Arc::new(Activity::default()),
                watcher: Mutex::new(None),
            }),
        }
    }

    pub fn capabilities(&self) -> InputCapabilities {
        InputCapabilities {
            backend: self.inner.backend.name(),
            mouse_takeover: true,
            keyboard_takeover: self.inner.backend.keyboard_detection(),
        }
    }

    pub fn cursor_position(&self) -> Result<Point> {
        self.inner.backend.cursor_position()
    }

    /// Abort the action in flight (if any). The next `perform` starts normally.
    pub fn cancel(&self) {
        self.inner.cancel.store(true, Ordering::SeqCst);
    }

    fn check_cancel(&self) -> Result<()> {
        if self.inner.cancel.load(Ordering::SeqCst) {
            Err(Error::Cancelled)
        } else {
            Ok(())
        }
    }

    fn sleep(&self, d: Duration) -> Result<()> {
        self.inner.activity.touch();
        let end = std::time::Instant::now() + d;
        loop {
            self.check_cancel()?;
            let now = std::time::Instant::now();
            if now >= end {
                return Ok(());
            }
            std::thread::sleep((end - now).min(Duration::from_millis(10)));
        }
    }

    /// Execute one action. Blocks until done. See [`InputAction`].
    pub fn perform(&self, action: &InputAction, speed: CursorSpeed) -> Result<()> {
        let _op = self.inner.op.lock().unwrap_or_else(|e| e.into_inner());
        self.inner.cancel.store(false, Ordering::SeqCst);
        let a = &self.inner.activity;
        a.begin_injection();
        let r = self.perform_inner(action, speed);
        let _ = self.inner.backend.flush();
        a.end_injection();
        r
    }

    fn perform_inner(&self, action: &InputAction, speed: CursorSpeed) -> Result<()> {
        let b = &*self.inner.backend;
        match action {
            InputAction::Move { to } => self.move_to(*to, speed),
            InputAction::Click {
                at,
                button,
                count,
                modifiers,
            } => {
                let count = count.unwrap_or(1);
                if !(1..=3).contains(&count) {
                    return Err(Error::InvalidArgument(format!(
                        "click count must be 1..3, got {count}"
                    )));
                }
                if let Some(p) = at {
                    self.move_to(*p, speed)?;
                    if speed != CursorSpeed::Instant {
                        self.sleep(Duration::from_millis(30))?;
                    }
                }
                let mut held = Held {
                    b,
                    buttons: vec![],
                    keys: vec![],
                };
                for m in modifiers.iter().flatten() {
                    b.key(Key::Mod(*m), true)?;
                    held.keys.push(Key::Mod(*m));
                }
                let btn = button.unwrap_or_default();
                for i in 0..count {
                    if i > 0 {
                        self.sleep(CLICK_GAP)?;
                    }
                    b.button(btn, true)?;
                    held.buttons.push(btn);
                    b.flush()?;
                    self.sleep(PRESS_HOLD)?;
                    b.button(btn, false)?;
                    held.buttons.clear();
                    b.flush()?;
                }
                drop(held);
                Ok(())
            }
            InputAction::Drag { from, to, button } => {
                let btn = button.unwrap_or_default();
                self.move_to(*from, speed)?;
                self.sleep(Duration::from_millis(40))?;
                let mut held = Held {
                    b,
                    buttons: vec![],
                    keys: vec![],
                };
                b.button(btn, true)?;
                held.buttons.push(btn);
                b.flush()?;
                self.sleep(Duration::from_millis(80))?;
                // Apps need intermediate motion events to recognise a drag, even at "instant".
                let s = if speed == CursorSpeed::Instant {
                    CursorSpeed::Fast
                } else {
                    speed
                };
                self.move_to(*to, s)?;
                self.sleep(Duration::from_millis(80))?;
                b.button(btn, false)?;
                held.buttons.clear();
                Ok(())
            }
            InputAction::Scroll { at, dx, dy } => {
                if let Some(p) = at {
                    self.move_to(*p, speed)?;
                }
                let (sx, sy) = (dx.signum(), dy.signum());
                for i in 0..dx.abs().max(dy.abs()) {
                    self.check_cancel()?;
                    let x = if i < dx.abs() { sx } else { 0 };
                    let y = if i < dy.abs() { sy } else { 0 };
                    b.scroll(x, y)?;
                    b.flush()?;
                    self.sleep(Duration::from_millis(15))?;
                }
                Ok(())
            }
            InputAction::Type { text } => {
                self.check_cancel()?;
                b.type_text(text, &self.inner.activity)
            }
            InputAction::Key { combo } => {
                let c = keys::parse_combo(combo)?;
                let mut held = Held {
                    b,
                    buttons: vec![],
                    keys: vec![],
                };
                for m in &c.modifiers {
                    b.key(Key::Mod(*m), true)?;
                    held.keys.push(Key::Mod(*m));
                }
                b.key(c.key, true)?;
                held.keys.push(c.key);
                b.flush()?;
                self.sleep(PRESS_HOLD)?;
                drop(held); // releases key then modifiers, in reverse order
                Ok(())
            }
        }
    }

    /// Animated (or instant) pointer travel.
    fn move_to(&self, to: Point, speed: CursorSpeed) -> Result<()> {
        let b = &*self.inner.backend;
        let from = b.cursor_position().unwrap_or(to);
        let pts = path::path(from, to, speed);
        let watch_fight = self.inner.activity.watching() && b.cursor_readback_reliable();
        let mut last = from;
        let t0 = std::time::Instant::now();
        for (i, p) in pts.iter().enumerate() {
            self.check_cancel()?;
            if watch_fight && i > 0 && i % 4 == 0 {
                if let Ok(cur) = b.cursor_position() {
                    if path::dist(cur, last) > 8.0 {
                        self.inner.activity.emit(ActivityKind::Mouse);
                        return Err(Error::UserTakeover);
                    }
                }
            }
            b.move_abs(*p)?;
            b.flush()?;
            self.inner.activity.touch();
            last = *p;
            if i + 1 < pts.len() {
                // keep the schedule even if injection is slow
                let due = path::STEP * (i as u32 + 1);
                let el = t0.elapsed();
                if due > el {
                    std::thread::sleep(due - el);
                }
            }
        }
        if pts.is_empty() {
            b.move_abs(to)?;
            b.flush()?;
        }
        Ok(())
    }

    /// Start reporting human activity to `cb` (called from a background thread). Replaces a
    /// previous callback; idempotent.
    pub fn start_watch<F: Fn(UserActivity) + Send + Sync + 'static>(&self, cb: F) -> Result<()> {
        self.inner.activity.set_sink(Some(Arc::new(cb)));
        let mut w = self.inner.watcher.lock().unwrap_or_else(|e| e.into_inner());
        if w.is_none() {
            match Watcher::start(self.inner.backend.clone(), self.inner.activity.clone()) {
                Ok(x) => *w = Some(x),
                Err(e) => {
                    self.inner.activity.set_sink(None);
                    return Err(e);
                }
            }
        }
        Ok(())
    }

    pub fn stop_watch(&self) {
        self.inner.activity.set_sink(None);
        if let Some(w) = self
            .inner
            .watcher
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            w.stop();
        }
    }

    pub fn is_watching(&self) -> bool {
        self.inner
            .watcher
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_some()
    }

    pub fn backend_name(&self) -> &'static str {
        self.inner.backend.name()
    }
}

fn auto_backend() -> Result<Arc<dyn InputBackend>> {
    #[cfg(target_os = "linux")]
    {
        match od_screen::linux_backend("OPENDIVE_INPUT_BACKEND")? {
            #[cfg(feature = "gnome-wayland")]
            od_screen::LinuxBackend::GnomeWayland => Ok(Arc::new(gnome::GnomeInput::new()?)),
            #[cfg(not(feature = "gnome-wayland"))]
            od_screen::LinuxBackend::GnomeWayland => Err(Error::Unsupported(
                "od-input was built without the `gnome-wayland` feature".into(),
            )),
            od_screen::LinuxBackend::X11 => Ok(Arc::new(x11::X11Input::new()?)),
        }
    }
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    {
        Ok(Arc::new(native::NativeInput::new()?))
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
    {
        Err(Error::Unsupported(
            "input injection is not implemented on this OS".into(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn input_action_json() {
        let cases = [
            (
                json!({"type": "move", "to": {"x": 10, "y": 20}}),
                InputAction::Move {
                    to: Point::new(10, 20),
                },
            ),
            (
                json!({"type": "click", "at": {"x": 1, "y": 2}, "button": "right", "count": 2, "modifiers": ["ctrl", "shift"]}),
                InputAction::Click {
                    at: Some(Point::new(1, 2)),
                    button: Some(MouseButton::Right),
                    count: Some(2),
                    modifiers: Some(vec![Modifier::Ctrl, Modifier::Shift]),
                },
            ),
            (
                json!({"type": "click"}),
                InputAction::Click {
                    at: None,
                    button: None,
                    count: None,
                    modifiers: None,
                },
            ),
            (
                json!({"type": "drag", "from": {"x": 0, "y": 0}, "to": {"x": 5, "y": 5}, "button": "middle"}),
                InputAction::Drag {
                    from: Point::new(0, 0),
                    to: Point::new(5, 5),
                    button: Some(MouseButton::Middle),
                },
            ),
            (
                json!({"type": "scroll", "dx": 0, "dy": -3}),
                InputAction::Scroll {
                    at: None,
                    dx: 0,
                    dy: -3,
                },
            ),
            (
                json!({"type": "type", "text": "héllo 👋"}),
                InputAction::Type {
                    text: "héllo 👋".into(),
                },
            ),
            (
                json!({"type": "key", "combo": "ctrl+shift+t"}),
                InputAction::Key {
                    combo: "ctrl+shift+t".into(),
                },
            ),
        ];
        for (j, a) in cases {
            assert_eq!(serde_json::from_value::<InputAction>(j.clone()).unwrap(), a);
            assert_eq!(serde_json::to_value(&a).unwrap(), j);
        }
        // fractional coordinates from the model are rounded
        let a: InputAction = serde_json::from_value(
            json!({"type": "scroll", "at": {"x": 10.6, "y": 3.2}, "dx": 1.0, "dy": 0}),
        )
        .unwrap();
        assert_eq!(
            a,
            InputAction::Scroll {
                at: Some(Point::new(11, 3)),
                dx: 1,
                dy: 0
            }
        );
        assert!(serde_json::from_value::<InputAction>(json!({"type": "teleport"})).is_err());
    }

    #[test]
    fn other_types_json() {
        assert_eq!(
            serde_json::to_value(CursorSpeed::Deliberate).unwrap(),
            json!("deliberate")
        );
        assert_eq!(
            serde_json::from_value::<CursorSpeed>(json!("instant")).unwrap(),
            CursorSpeed::Instant
        );
        assert_eq!(
            serde_json::to_value(UserActivity {
                kind: ActivityKind::Keyboard,
                at: 5
            })
            .unwrap(),
            json!({"kind": "keyboard", "at": 5})
        );
        assert_eq!(
            serde_json::to_value(InstalledApp {
                name: "Firefox".into(),
                id: "firefox.desktop".into(),
                exec: Some("firefox".into())
            })
            .unwrap(),
            json!({"name": "Firefox", "id": "firefox.desktop", "exec": "firefox"})
        );
        assert_eq!(
            serde_json::to_value(InstalledApp {
                name: "A".into(),
                id: "a".into(),
                exec: None
            })
            .unwrap(),
            json!({"name": "A", "id": "a"})
        );
        assert_eq!(
            serde_json::to_value(Error::Cancelled).unwrap(),
            json!("cancelled")
        );
    }

    // ---------- behaviour with a recording fake backend ----------

    #[derive(Default)]
    struct Rec {
        log: Mutex<Vec<String>>,
        pos: Mutex<Point>,
    }
    impl InputBackend for Rec {
        fn name(&self) -> &'static str {
            "fake"
        }
        fn move_abs(&self, p: Point) -> Result<()> {
            *self.pos.lock().unwrap() = p;
            self.log.lock().unwrap().push(format!("m{},{}", p.x, p.y));
            Ok(())
        }
        fn button(&self, b: MouseButton, down: bool) -> Result<()> {
            self.log
                .lock()
                .unwrap()
                .push(format!("b{:?}{}", b, if down { "↓" } else { "↑" }));
            Ok(())
        }
        fn scroll(&self, dx: i32, dy: i32) -> Result<()> {
            self.log.lock().unwrap().push(format!("s{dx},{dy}"));
            Ok(())
        }
        fn key(&self, k: Key, down: bool) -> Result<()> {
            self.log
                .lock()
                .unwrap()
                .push(format!("k{:?}{}", k, if down { "↓" } else { "↑" }));
            Ok(())
        }
        fn type_text(&self, t: &str, _a: &Activity) -> Result<()> {
            self.log.lock().unwrap().push(format!("t{t}"));
            Ok(())
        }
        fn cursor_position(&self) -> Result<Point> {
            Ok(*self.pos.lock().unwrap())
        }
    }

    fn rec() -> (Input, Arc<Rec>) {
        let r = Arc::new(Rec::default());
        (Input::from_backend(r.clone()), r)
    }
    fn take(r: &Rec) -> Vec<String> {
        std::mem::take(&mut *r.log.lock().unwrap())
    }

    #[test]
    fn click_sequence_with_modifiers() {
        let (inp, r) = rec();
        inp.perform(
            &InputAction::Click {
                at: Some(Point::new(50, 60)),
                button: Some(MouseButton::Right),
                count: Some(2),
                modifiers: Some(vec![Modifier::Ctrl]),
            },
            CursorSpeed::Instant,
        )
        .unwrap();
        assert_eq!(
            take(&r),
            [
                "m50,60",
                "kMod(Ctrl)↓",
                "bRight↓",
                "bRight↑",
                "bRight↓",
                "bRight↑",
                "kMod(Ctrl)↑"
            ]
        );
        assert!(matches!(
            inp.perform(
                &InputAction::Click {
                    at: None,
                    button: None,
                    count: Some(4),
                    modifiers: None
                },
                CursorSpeed::Instant
            ),
            Err(Error::InvalidArgument(_))
        ));
    }

    #[test]
    fn key_combo_order() {
        let (inp, r) = rec();
        inp.perform(
            &InputAction::Key {
                combo: "ctrl+shift+t".into(),
            },
            CursorSpeed::Balanced,
        )
        .unwrap();
        assert_eq!(
            take(&r),
            [
                "kMod(Ctrl)↓",
                "kMod(Shift)↓",
                "kChar('t')↓",
                "kChar('t')↑",
                "kMod(Shift)↑",
                "kMod(Ctrl)↑"
            ]
        );
        assert!(
            inp.perform(
                &InputAction::Key {
                    combo: "ctrl+bogus".into()
                },
                CursorSpeed::Balanced
            )
            .is_err()
        );
    }

    #[test]
    fn drag_and_scroll() {
        let (inp, r) = rec();
        inp.perform(
            &InputAction::Drag {
                from: Point::new(0, 0),
                to: Point::new(300, 0),
                button: None,
            },
            CursorSpeed::Instant,
        )
        .unwrap();
        let l = take(&r);
        let down = l.iter().position(|s| s == "bLeft↓").unwrap();
        let up = l.iter().position(|s| s == "bLeft↑").unwrap();
        assert!(up - down > 3, "drag must have intermediate motion: {l:?}");
        assert_eq!(l[up - 1], "m300,0");
        inp.perform(
            &InputAction::Scroll {
                at: None,
                dx: 1,
                dy: -3,
            },
            CursorSpeed::Instant,
        )
        .unwrap();
        assert_eq!(take(&r), ["s1,-1", "s0,-1", "s0,-1"]);
    }

    #[test]
    fn animated_move_timing_and_cancel() {
        let (inp, r) = rec();
        let t = std::time::Instant::now();
        inp.perform(
            &InputAction::Move {
                to: Point::new(1000, 0),
            },
            CursorSpeed::Balanced,
        )
        .unwrap();
        let el = t.elapsed().as_millis();
        assert!((200..450).contains(&el), "{el} ms");
        let l = take(&r);
        assert!(l.len() > 15 && l.last().unwrap() == "m1000,0");

        let i2 = inp.clone();
        let h = std::thread::spawn(move || {
            i2.perform(
                &InputAction::Move {
                    to: Point::new(0, 0),
                },
                CursorSpeed::Deliberate,
            )
        });
        std::thread::sleep(Duration::from_millis(100));
        inp.cancel();
        assert!(matches!(h.join().unwrap(), Err(Error::Cancelled)));
        assert_ne!(*r.pos.lock().unwrap(), Point::new(0, 0));
        // next action runs normally
        inp.perform(
            &InputAction::Move {
                to: Point::new(0, 0),
            },
            CursorSpeed::Instant,
        )
        .unwrap();
        assert_eq!(*r.pos.lock().unwrap(), Point::new(0, 0));
    }

    #[test]
    fn cancelled_drag_releases_button() {
        let (inp, r) = rec();
        let i2 = inp.clone();
        let h = std::thread::spawn(move || {
            i2.perform(
                &InputAction::Drag {
                    from: Point::new(0, 0),
                    to: Point::new(1500, 900),
                    button: None,
                },
                CursorSpeed::Deliberate,
            )
        });
        std::thread::sleep(Duration::from_millis(250));
        inp.cancel();
        assert!(matches!(h.join().unwrap(), Err(Error::Cancelled)));
        let l = take(&r);
        assert_eq!(l.last().unwrap(), "bLeft↑", "{l:?}");
    }

    #[test]
    fn watcher_ignores_agent_and_reports_human() {
        let (inp, r) = rec();
        let got = Arc::new(Mutex::new(Vec::<UserActivity>::new()));
        let g = got.clone();
        inp.start_watch(move |e| g.lock().unwrap().push(e)).unwrap();
        std::thread::sleep(Duration::from_millis(100));
        for x in [100, 400, 800] {
            inp.perform(
                &InputAction::Move {
                    to: Point::new(x, x),
                },
                CursorSpeed::Fast,
            )
            .unwrap();
        }
        std::thread::sleep(Duration::from_millis(300));
        assert!(
            got.lock().unwrap().is_empty(),
            "agent moves must not count: {:?}",
            got.lock().unwrap()
        );
        // a "human" moves the pointer
        *r.pos.lock().unwrap() = Point::new(10, 10);
        // Wait for the watcher's next poll: a fixed 150 ms was too short on the slow Intel macOS
        // runner (cross-os run 50467054327: no event yet).
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        while got.lock().unwrap().is_empty() && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(got.lock().unwrap().len(), 1);
        assert_eq!(got.lock().unwrap()[0].kind, ActivityKind::Mouse);
        inp.stop_watch();
        assert!(!inp.is_watching());
        *r.pos.lock().unwrap() = Point::new(500, 10);
        std::thread::sleep(Duration::from_millis(150));
        assert_eq!(got.lock().unwrap().len(), 1);
    }

    #[test]
    fn human_fighting_an_animation_aborts_it() {
        let (inp, r) = rec();
        inp.start_watch(|_| {}).unwrap();
        let i2 = inp.clone();
        let h = std::thread::spawn(move || {
            i2.perform(
                &InputAction::Move {
                    to: Point::new(1000, 1000),
                },
                CursorSpeed::Deliberate,
            )
        });
        std::thread::sleep(Duration::from_millis(150));
        // the human yanks the mouse somewhere else; the backend reports it
        let rr = r.clone();
        let stop = Arc::new(AtomicBool::new(false));
        let s2 = stop.clone();
        let yank = std::thread::spawn(move || {
            while !s2.load(Ordering::SeqCst) {
                *rr.pos.lock().unwrap() = Point::new(-500, -500);
                std::thread::sleep(Duration::from_millis(1));
            }
        });
        let res = h.join().unwrap();
        stop.store(true, Ordering::SeqCst);
        yank.join().unwrap();
        assert!(matches!(res, Err(Error::UserTakeover)), "{res:?}");
        inp.stop_watch();
    }
}
