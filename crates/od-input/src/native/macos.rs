//! macOS backend. Pointer events are posted with core-graphics at the HID tap (points ↔ px via
//! `od_screen::coords` and the desktop scale); keyboard goes through enigo (layout-aware key
//! codes for characters, `CGEventKeyboardSetUnicodeString` for text, system-defined events for
//! media keys). Posting events needs the Accessibility permission: every injecting call checks
//! `AXIsProcessTrusted()` and returns `PermissionDenied` otherwise (macOS drops the events
//! silently). Keyboard takeover = HID idle time of key-down events.

use crate::backend::{InputBackend, StopFn};
use crate::keymap::{mac_keycode, mac_keycode_modifier};
use crate::keys::{Key, NamedKey};
use crate::watch::Activity;
use crate::{ActivityKind, Error, Modifier, MouseButton, Point, Result};
use core_graphics::event::{
    CGEvent, CGEventFlags, CGEventTapLocation, CGEventType, CGMouseButton, EventField,
    ScrollEventUnit,
};
use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
use core_graphics::geometry::CGPoint;
use enigo::{Direction, Enigo, Keyboard, Settings};
use od_screen::coords::{pixels_to_points, points_to_pixels};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> bool;
    fn AXUIElementCreateSystemWide() -> *const std::ffi::c_void;
    fn AXUIElementCopyAttributeValue(
        element: *const std::ffi::c_void,
        attribute: *const std::ffi::c_void,
        value: *mut *const std::ffi::c_void,
    ) -> i32;
    fn AXUIElementGetPid(element: *const std::ffi::c_void, pid: *mut i32) -> i32;
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFStringCreateWithCString(
        alloc: *const std::ffi::c_void,
        s: *const std::ffi::c_char,
        encoding: u32,
    ) -> *const std::ffi::c_void;
    fn CFRelease(cf: *const std::ffi::c_void);
}

/// Pid of the application that has the keyboard focus, asked to the accessibility server (always
/// current, from any thread). `NSWorkspace.frontmostApplication` read from a background thread
/// can lag behind: on the CI runners it still named the previous app after OpenDive's panel took
/// the focus, so a refused activation was taken for a success (docs/PORTING.md, open issue 1).
fn ax_focused_pid() -> Option<i32> {
    const UTF8: u32 = 0x0800_0100; // kCFStringEncodingUTF8
    if !unsafe { AXIsProcessTrusted() } {
        return None;
    }
    unsafe {
        let system = AXUIElementCreateSystemWide();
        if system.is_null() {
            return None;
        }
        let attr =
            CFStringCreateWithCString(std::ptr::null(), c"AXFocusedApplication".as_ptr(), UTF8);
        let mut app: *const std::ffi::c_void = std::ptr::null();
        let err = if attr.is_null() {
            -1
        } else {
            AXUIElementCopyAttributeValue(system, attr, &mut app)
        };
        if !attr.is_null() {
            CFRelease(attr);
        }
        CFRelease(system);
        if err != 0 || app.is_null() {
            return None;
        }
        let mut pid = 0;
        let ok = AXUIElementGetPid(app, &mut pid) == 0;
        CFRelease(app);
        ok.then_some(pid)
    }
}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    /// `state`: kCGEventSourceStateHIDSystemState = 1; `event_type`: kCGEventKeyDown = 10.
    fn CGEventSourceSecondsSinceLastEventType(state: i32, event_type: u32) -> f64;
}

fn ensure_trusted() -> Result<()> {
    if unsafe { AXIsProcessTrusted() } {
        Ok(())
    } else {
        Err(Error::PermissionDenied(
            "Accessibility permission missing: System Settings > Privacy & Security > Accessibility, \
             enable OpenDive (then restart it) to let it control the mouse and keyboard"
                .into(),
        ))
    }
}

fn source(state: CGEventSourceStateID) -> Result<CGEventSource> {
    CGEventSource::new(state).map_err(|_| Error::Backend("CGEventSourceCreate failed".into()))
}

/// Mouse-down within this interval at (nearly) the same place counts as a multi-click.
const MULTI_CLICK: Duration = Duration::from_millis(500);

struct State {
    /// Left, right, middle held by us (motion is then a "dragged" event).
    held: [bool; 3],
    mods: CGEventFlags,
    /// Last mouse-down: button, time, position (points), click count.
    last_down: Option<(MouseButton, Instant, (f64, f64), i64)>,
    scale: Option<(Instant, f64)>,
}

pub struct NativeInput {
    enigo: Mutex<Option<Enigo>>,
    state: Mutex<State>,
}

fn btn_index(b: MouseButton) -> usize {
    match b {
        MouseButton::Left => 0,
        MouseButton::Right => 1,
        MouseButton::Middle => 2,
    }
}

fn mod_flag(m: Modifier) -> CGEventFlags {
    match m {
        Modifier::Ctrl => CGEventFlags::CGEventFlagControl,
        Modifier::Shift => CGEventFlags::CGEventFlagShift,
        Modifier::Alt => CGEventFlags::CGEventFlagAlternate,
        Modifier::Meta => CGEventFlags::CGEventFlagCommand,
    }
}

impl NativeInput {
    pub fn new() -> Result<Self> {
        if !unsafe { AXIsProcessTrusted() } {
            log::warn!(
                "od-input: Accessibility permission not granted yet; injection will fail until it is"
            );
        }
        Ok(Self {
            enigo: Mutex::new(None),
            state: Mutex::new(State {
                held: [false; 3],
                mods: CGEventFlags::CGEventFlagNull,
                last_down: None,
                scale: None,
            }),
        })
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Desktop points → px factor, refreshed every 2 s (display changes).
    fn scale(&self) -> f64 {
        let mut st = self.state();
        match st.scale {
            Some((t, s)) if t.elapsed() < Duration::from_secs(2) => s,
            _ => {
                let s = od_screen::desktop_scale();
                st.scale = Some((Instant::now(), s));
                s
            }
        }
    }

    fn with_enigo<R>(
        &self,
        f: impl FnOnce(&mut Enigo) -> std::result::Result<R, enigo::InputError>,
    ) -> Result<R> {
        ensure_trusted()?;
        let mut g = self.enigo.lock().unwrap_or_else(|e| e.into_inner());
        if g.is_none() {
            let settings = Settings {
                open_prompt_to_get_permissions: false,
                release_keys_when_dropped: true,
                ..Default::default()
            };
            *g = Some(Enigo::new(&settings).map_err(|e| match e {
                enigo::NewConError::NoPermission => {
                    Error::PermissionDenied("Accessibility permission missing".into())
                }
                e => Error::Unavailable(format!("enigo: {e}")),
            })?);
        }
        f(g.as_mut().expect("enigo")).map_err(|e| Error::Backend(format!("enigo: {e}")))
    }

    fn location_points(&self) -> Result<(f64, f64)> {
        let ev = CGEvent::new(source(CGEventSourceStateID::CombinedSessionState)?)
            .map_err(|_| Error::Backend("CGEventCreate failed".into()))?;
        let p = ev.location();
        Ok((p.x, p.y))
    }
}

impl InputBackend for NativeInput {
    fn name(&self) -> &'static str {
        "macos"
    }

    fn move_abs(&self, p: Point) -> Result<()> {
        ensure_trusted()?;
        let (x, y) = pixels_to_points(p, self.scale());
        let st = self.state();
        let (ty, btn) = if st.held[0] {
            (CGEventType::LeftMouseDragged, CGMouseButton::Left)
        } else if st.held[1] {
            (CGEventType::RightMouseDragged, CGMouseButton::Right)
        } else if st.held[2] {
            (CGEventType::OtherMouseDragged, CGMouseButton::Center)
        } else {
            (CGEventType::MouseMoved, CGMouseButton::Left)
        };
        let ev = CGEvent::new_mouse_event(
            source(CGEventSourceStateID::HIDSystemState)?,
            ty,
            CGPoint::new(x, y),
            btn,
        )
        .map_err(|_| Error::Backend("CGEventCreateMouseEvent failed".into()))?;
        if st.held[2] {
            ev.set_integer_value_field(EventField::MOUSE_EVENT_BUTTON_NUMBER, 2);
        }
        ev.set_flags(st.mods);
        ev.post(CGEventTapLocation::HID);
        Ok(())
    }

    fn button(&self, b: MouseButton, down: bool) -> Result<()> {
        ensure_trusted()?;
        let at = self.location_points()?;
        let mut st = self.state();
        let count = if down {
            let n = match st.last_down {
                Some((lb, t, lp, n))
                    if lb == b
                        && t.elapsed() < MULTI_CLICK
                        && (lp.0 - at.0).abs() < 4.0
                        && (lp.1 - at.1).abs() < 4.0 =>
                {
                    (n + 1).min(3)
                }
                _ => 1,
            };
            st.last_down = Some((b, Instant::now(), at, n));
            n
        } else {
            st.last_down.filter(|d| d.0 == b).map(|d| d.3).unwrap_or(1)
        };
        let (ty, cgb) = match (b, down) {
            (MouseButton::Left, true) => (CGEventType::LeftMouseDown, CGMouseButton::Left),
            (MouseButton::Left, false) => (CGEventType::LeftMouseUp, CGMouseButton::Left),
            (MouseButton::Right, true) => (CGEventType::RightMouseDown, CGMouseButton::Right),
            (MouseButton::Right, false) => (CGEventType::RightMouseUp, CGMouseButton::Right),
            (MouseButton::Middle, true) => (CGEventType::OtherMouseDown, CGMouseButton::Center),
            (MouseButton::Middle, false) => (CGEventType::OtherMouseUp, CGMouseButton::Center),
        };
        let ev = CGEvent::new_mouse_event(
            source(CGEventSourceStateID::HIDSystemState)?,
            ty,
            CGPoint::new(at.0, at.1),
            cgb,
        )
        .map_err(|_| Error::Backend("CGEventCreateMouseEvent failed".into()))?;
        ev.set_integer_value_field(EventField::MOUSE_EVENT_CLICK_STATE, count);
        if b == MouseButton::Middle {
            ev.set_integer_value_field(EventField::MOUSE_EVENT_BUTTON_NUMBER, 2);
        }
        ev.set_flags(st.mods);
        ev.post(CGEventTapLocation::HID);
        st.held[btn_index(b)] = down;
        Ok(())
    }

    fn scroll(&self, dx: i32, dy: i32) -> Result<()> {
        ensure_trusted()?;
        // wheel1 = vertical (positive = up), wheel2 = horizontal (positive = left).
        let ev = CGEvent::new_scroll_event(
            source(CGEventSourceStateID::HIDSystemState)?,
            ScrollEventUnit::LINE,
            2,
            -dy,
            -dx,
            0,
        )
        .map_err(|_| Error::Backend("CGEventCreateScrollWheelEvent failed".into()))?;
        ev.set_flags(self.state().mods);
        ev.post(CGEventTapLocation::HID);
        Ok(())
    }

    fn key(&self, k: Key, down: bool) -> Result<()> {
        let dir = if down {
            Direction::Press
        } else {
            Direction::Release
        };
        match k {
            Key::Mod(m) => {
                self.with_enigo(|e| e.raw(mac_keycode_modifier(m), dir))?;
                let mut st = self.state();
                st.mods.set(mod_flag(m), down);
                Ok(())
            }
            Key::Named(n) => match mac_keycode(n) {
                Some(kc) => self.with_enigo(|e| e.raw(kc, dir)),
                None => {
                    let ek = match n {
                        NamedKey::VolumeUp => enigo::Key::VolumeUp,
                        NamedKey::VolumeDown => enigo::Key::VolumeDown,
                        NamedKey::VolumeMute => enigo::Key::VolumeMute,
                        NamedKey::MediaPlayPause => enigo::Key::MediaPlayPause,
                        NamedKey::MediaNext => enigo::Key::MediaNextTrack,
                        NamedKey::MediaPrev => enigo::Key::MediaPrevTrack,
                        other => {
                            return Err(Error::Unsupported(format!(
                                "key {other:?} does not exist on macOS keyboards"
                            )));
                        }
                    };
                    self.with_enigo(|e| e.key(ek, dir))
                }
            },
            // Layout-aware key code (so ⌘C hits the key producing "c" on AZERTY, Dvorak, …).
            Key::Char(c) => self.with_enigo(|e| e.key(enigo::Key::Unicode(c), dir)),
        }
    }

    fn type_text(&self, text: &str, activity: &Activity) -> Result<()> {
        let chars: Vec<char> = text.chars().filter(|c| *c != '\r').collect();
        for chunk in chars.chunks(40) {
            let s: String = chunk.iter().collect();
            self.with_enigo(|e| e.text(&s))?;
            activity.touch();
        }
        Ok(())
    }

    fn cursor_position(&self) -> Result<Point> {
        let (x, y) = self.location_points()?;
        Ok(points_to_pixels(x, y, self.scale()))
    }

    fn keyboard_detection(&self) -> bool {
        true
    }

    fn start_activity_source(&self, a: Arc<Activity>) -> Result<Option<StopFn>> {
        let stop = Arc::new(AtomicBool::new(false));
        let s = stop.clone();
        let h = std::thread::Builder::new()
            .name("od-input-hid-idle".into())
            .spawn(move || {
                while !s.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_millis(50));
                    // Our own key events also reset this counter, hence the agent_busy gate
                    // (its grace window outlasts the 0.1 s threshold).
                    let idle = unsafe { CGEventSourceSecondsSinceLastEventType(1, 10) };
                    if idle < 0.1 && !a.agent_busy() {
                        a.emit(ActivityKind::Keyboard);
                    }
                }
            })
            .map_err(|e| Error::Backend(format!("spawn idle watcher: {e}")))?;
        Ok(Some(Box::new(move || {
            stop.store(true, Ordering::SeqCst);
            let _ = h.join();
        })))
    }
}

// ---------- windows ----------

fn frontmost_pid() -> Option<i32> {
    if let Some(pid) = ax_focused_pid() {
        return Some(pid);
    }
    #[allow(unused_unsafe)]
    unsafe {
        objc2_app_kit::NSWorkspace::sharedWorkspace()
            .frontmostApplication()
            .map(|a| a.processIdentifier())
    }
}

fn wait_front(pid: i32) -> bool {
    for _ in 0..12 {
        if frontmost_pid() == Some(pid) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    false
}

/// Bring the window's application to the front (macOS activates apps, not single windows;
/// the app's key window comes forward).
pub(crate) fn focus_window(window_id: &str) -> Result<()> {
    let w = od_screen::native_windows()?
        .into_iter()
        .find(|w| w.id == window_id.trim())
        .ok_or_else(|| Error::NotFound(format!("no on-screen window {window_id}")))?;
    let pid = w
        .pid
        .ok_or_else(|| Error::NotFound(format!("window {window_id} has no owner process")))?
        as i32;
    #[allow(unused_unsafe, deprecated)]
    let bundle = unsafe {
        let app = objc2_app_kit::NSRunningApplication::runningApplicationWithProcessIdentifier(pid)
            .ok_or_else(|| Error::NotFound(format!("process {pid} is gone")))?;
        app.activateWithOptions(
            objc2_app_kit::NSApplicationActivationOptions::ActivateIgnoringOtherApps,
        );
        app.bundleURL()
            .and_then(|u| u.path())
            .map(|p| p.to_string())
    };
    let fronted = wait_front(pid);
    // Diagnostics for docs/PORTING.md item 5 (focus handover on macOS 14+, seen flaky on CI).
    log::info!(
        "od-input: focus {} (pid {pid}): activate -> frontmost pid {:?}, confirmed {fronted}",
        w.app,
        frontmost_pid()
    );
    if fronted {
        return Ok(());
    }
    // Cooperative activation (macOS 14+) may refuse; LaunchServices re-opening the bundle
    // reliably brings a running app forward.
    if let Some(b) = bundle {
        let mut c = Command::new("open");
        c.arg("-a").arg(&b);
        run_open(c)?;
        if !wait_front(pid) {
            log::warn!("od-input: {} not confirmed frontmost after open -a", w.app);
        }
        return Ok(());
    }
    Err(Error::Backend(format!(
        "macOS did not bring {} to the front",
        w.app
    )))
}

// ---------- apps ----------

pub(crate) const APP_EXT: &str = "app";
pub(crate) const SCAN_DEPTH: usize = 2;

pub(crate) fn app_roots() -> Vec<PathBuf> {
    let mut v = vec![PathBuf::from("/Applications")];
    if let Some(h) = std::env::var_os("HOME") {
        v.push(PathBuf::from(h).join("Applications"));
    }
    v.push(PathBuf::from("/System/Applications"));
    v.push(PathBuf::from("/System/Library/CoreServices/Applications"));
    v
}

fn run_open(mut c: Command) -> Result<()> {
    let out = c
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| Error::Backend(format!("open: {e}")))?;
    if out.status.success() {
        return Ok(());
    }
    let msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
    Err(Error::NotFound(if msg.is_empty() {
        format!("open exited with {}", out.status)
    } else {
        msg
    }))
}

pub(crate) fn open_path(p: &Path, args: &[String]) -> Result<()> {
    let mut c = Command::new("open");
    if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("app")) {
        c.arg("-a");
    }
    c.arg(p);
    if !args.is_empty() {
        c.arg("--args").args(args);
    }
    run_open(c)?;
    log::info!("od-input: opened {} {args:?}", p.display());
    Ok(())
}

/// `open -a NAME` (LaunchServices knows apps outside the scanned folders), then PATH.
pub(crate) fn launch_by_name(q: &str, args: &[String]) -> Result<()> {
    let mut c = Command::new("open");
    c.arg("-a").arg(q);
    if !args.is_empty() {
        c.arg("--args").args(args);
    }
    if run_open(c).is_ok() {
        return Ok(());
    }
    let (which, _) = crate::apps::path_helpers();
    if which(q).is_some() {
        let mut argv = vec![q.to_string()];
        argv.extend(args.iter().cloned());
        return crate::apps::spawn_detached(&argv);
    }
    Err(Error::NotFound(format!(
        "no installed application matches {q:?}"
    )))
}
