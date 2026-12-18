//! X11 input: XTest injection, Unicode typing through temporarily remapped spare keycodes
//! (independent of the active layout), XInput2 raw events for takeover detection.

use crate::backend::{InputBackend, StopFn};
use crate::keys::{Key, NamedKey};
use crate::watch::Activity;
use crate::{ActivityKind, Error, Modifier, MouseButton, Point, Result};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use x11rb::connection::{Connection, RequestConnection};
use x11rb::protocol::Event;
use x11rb::protocol::xinput::{self, ConnectionExt as _};
use x11rb::protocol::xproto::{self, ConnectionExt as _};
use x11rb::protocol::xtest::ConnectionExt as _;
use x11rb::rust_connection::RustConnection;

fn xerr<E: std::fmt::Display>(e: E) -> Error {
    Error::Backend(format!("X11: {e}"))
}

/// Keysym of a character (Latin-1 direct, otherwise the Unicode keysym range).
pub fn char_keysym(c: char) -> u32 {
    match c {
        '\n' | '\r' => 0xff0d,
        '\t' => 0xff09,
        '\u{8}' => 0xff08,
        '\u{1b}' => 0xff1b,
        c if (' '..='~').contains(&c) || ('\u{a0}'..='\u{ff}').contains(&c) => c as u32,
        c => 0x0100_0000 + c as u32,
    }
}

pub fn named_keysym(k: NamedKey) -> u32 {
    use NamedKey::*;
    match k {
        Enter => 0xff0d,
        Tab => 0xff09,
        Escape => 0xff1b,
        Backspace => 0xff08,
        Delete => 0xffff,
        Insert => 0xff63,
        Home => 0xff50,
        End => 0xff57,
        PageUp => 0xff55,
        PageDown => 0xff56,
        Left => 0xff51,
        Up => 0xff52,
        Right => 0xff53,
        Down => 0xff54,
        Space => 0x20,
        F(n) => 0xffbe + (n as u32 - 1),
        CapsLock => 0xffe5,
        PrintScreen => 0xff61,
        Menu => 0xff67,
        NumLock => 0xff7f,
        ScrollLock => 0xff14,
        Pause => 0xff13,
        VolumeUp => 0x1008ff13,
        VolumeDown => 0x1008ff11,
        VolumeMute => 0x1008ff12,
        MediaPlayPause => 0x1008ff14,
        MediaNext => 0x1008ff17,
        MediaPrev => 0x1008ff16,
    }
}

fn modifier_keysyms(m: Modifier) -> &'static [u32] {
    match m {
        Modifier::Ctrl => &[0xffe3, 0xffe4],
        Modifier::Shift => &[0xffe1, 0xffe2],
        Modifier::Alt => &[0xffe9, 0xffea, 0xff7e],
        Modifier::Meta => &[0xffeb, 0xffec, 0xffe7],
    }
}

const SHIFT_L: u32 = 0xffe1;

/// Snapshot of the core keyboard mapping.
#[derive(Clone, Debug, Default)]
pub(crate) struct Keymap {
    pub min: u8,
    pub per: u8,
    pub syms: Vec<u32>,
}

impl Keymap {
    fn count(&self) -> usize {
        if self.per == 0 {
            0
        } else {
            self.syms.len() / self.per as usize
        }
    }
    fn at(&self, idx: usize, level: usize) -> u32 {
        self.syms[idx * self.per as usize + level]
    }
    /// (keycode, needs_shift) for a keysym reachable on level 0 or 1 of a key.
    pub fn lookup(&self, ks: u32) -> Option<(u8, bool)> {
        let lv = (self.per as usize).min(2);
        for level in 0..lv {
            for i in 0..self.count() {
                if self.at(i, level) == ks {
                    // a key whose level 0 is also its level 1 (e.g. remapped) needs no shift
                    let shift = level == 1 && self.at(i, 0) != ks;
                    return Some((self.min + i as u8, shift));
                }
            }
        }
        None
    }
    /// Keycodes with no keysym at all (safe to borrow temporarily).
    pub fn free_keycodes(&self) -> Vec<u8> {
        (0..self.count())
            .filter(|i| (0..self.per as usize).all(|l| self.at(*i, l) == 0))
            .map(|i| self.min + i as u8)
            .filter(|kc| *kc > 8)
            .rev() // high keycodes first: least likely to be physical keys
            .collect()
    }
}

pub struct X11Input {
    conn: Arc<RustConnection>,
    root: u32,
    /// Keysym → scratch keycode currently borrowed by a `key` press (restored on release).
    key_scratch: Mutex<HashMap<u32, u8>>,
    /// Shift auto-pressed for a key (keysym) that lives on level 1.
    auto_shift: Mutex<Vec<u32>>,
}

impl X11Input {
    pub fn new() -> Result<Self> {
        let (conn, screen) = x11rb::connect(None)
            .map_err(|e| Error::Unavailable(format!("cannot connect to X display: {e}")))?;
        if conn
            .extension_information(x11rb::protocol::xtest::X11_EXTENSION_NAME)
            .map_err(xerr)?
            .is_none()
        {
            return Err(Error::Unavailable(
                "the X server has no XTEST extension".into(),
            ));
        }
        conn.xtest_get_version(2, 2)
            .map_err(xerr)?
            .reply()
            .map_err(xerr)?;
        let root = conn.setup().roots[screen].root;
        Ok(Self {
            conn: Arc::new(conn),
            root,
            key_scratch: Mutex::new(HashMap::new()),
            auto_shift: Mutex::new(vec![]),
        })
    }

    fn keymap(&self) -> Result<Keymap> {
        let s = self.conn.setup();
        let (min, max) = (s.min_keycode, s.max_keycode);
        let r = self
            .conn
            .get_keyboard_mapping(min, max - min + 1)
            .map_err(xerr)?
            .reply()
            .map_err(xerr)?;
        Ok(Keymap {
            min,
            per: r.keysyms_per_keycode,
            syms: r.keysyms,
        })
    }

    fn fake_key(&self, kc: u8, down: bool) -> Result<()> {
        let t = if down {
            xproto::KEY_PRESS_EVENT
        } else {
            xproto::KEY_RELEASE_EVENT
        };
        self.conn
            .xtest_fake_input(t, kc, 0, x11rb::NONE, 0, 0, 0)
            .map_err(xerr)?;
        Ok(())
    }

    fn sync(&self) -> Result<()> {
        self.conn
            .get_input_focus()
            .map_err(xerr)?
            .reply()
            .map_err(xerr)?;
        Ok(())
    }

    fn focus(&self) -> Result<u32> {
        Ok(self
            .conn
            .get_input_focus()
            .map_err(xerr)?
            .reply()
            .map_err(xerr)?
            .focus)
    }

    /// Give borrowed scratch keycodes back (best effort).
    fn restore_scratch(&self, assign: &HashMap<u32, u8>, per: u8) {
        for kc in assign.values() {
            let _ = self.set_mapping(per, *kc, 0);
        }
        let _ = self.sync();
    }

    fn set_mapping(&self, per: u8, kc: u8, ks: u32) -> Result<()> {
        let mut syms = vec![0u32; per as usize];
        if ks != 0 {
            syms[0] = ks;
            if per > 1 {
                syms[1] = ks;
            }
        }
        self.conn
            .change_keyboard_mapping(1, kc, per, &syms)
            .map_err(xerr)?;
        Ok(())
    }

    /// Press/release a keysym, borrowing a spare keycode if the layout lacks it.
    fn keysym(&self, ks: u32, down: bool, km: Option<&Keymap>) -> Result<()> {
        if !down {
            if let Some(kc) = self
                .key_scratch
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&ks)
            {
                self.fake_key(kc, false)?;
                self.sync()?;
                std::thread::sleep(Duration::from_millis(30));
                let per = self.keymap()?.per;
                self.set_mapping(per, kc, 0)?;
                return Ok(());
            }
        }
        let owned;
        let km = match km {
            Some(k) => k,
            None => {
                owned = self.keymap()?;
                &owned
            }
        };
        match km.lookup(ks) {
            Some((kc, shift)) => {
                let mut auto = self.auto_shift.lock().unwrap_or_else(|e| e.into_inner());
                if down {
                    if shift {
                        if let Some((skc, _)) = km.lookup(SHIFT_L) {
                            self.fake_key(skc, true)?;
                            auto.push(ks);
                        }
                    }
                    self.fake_key(kc, true)
                } else {
                    self.fake_key(kc, false)?;
                    if let Some(i) = auto.iter().position(|k| *k == ks) {
                        auto.remove(i);
                        if let Some((skc, _)) = km.lookup(SHIFT_L) {
                            self.fake_key(skc, false)?;
                        }
                    }
                    Ok(())
                }
            }
            None if down => {
                let kc = *km
                    .free_keycodes()
                    .first()
                    .ok_or_else(|| Error::Backend("no spare keycode to map this key".into()))?;
                self.set_mapping(km.per, kc, ks)?;
                self.sync()?;
                std::thread::sleep(Duration::from_millis(30));
                self.key_scratch
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(ks, kc);
                self.fake_key(kc, true)
            }
            None => Ok(()),
        }
    }
}

/// One step of typing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TypeStep {
    Existing { kc: u8, shift: bool },
    Scratch(u32),
}

/// Plan the key strokes for `text`. Characters missing from the layout (or only reachable
/// with AltGr) become `Scratch(keysym)`.
pub(crate) fn plan_typing(km: &Keymap, text: &str) -> Vec<TypeStep> {
    let text = text.replace("\r\n", "\n");
    text.chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t' | '\u{8}' | '\u{1b}'))
        .map(|c| {
            let ks = char_keysym(c);
            match km.lookup(ks) {
                Some((kc, shift)) => TypeStep::Existing { kc, shift },
                None => TypeStep::Scratch(ks),
            }
        })
        .collect()
}

/// Split a plan into chunks whose scratch keysyms fit in `pool` keycodes.
pub(crate) fn chunk_plan(
    plan: &[TypeStep],
    pool: usize,
) -> Vec<(std::ops::Range<usize>, Vec<u32>)> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < plan.len() {
        let mut syms: Vec<u32> = Vec::new();
        let mut j = i;
        while j < plan.len() {
            if let TypeStep::Scratch(ks) = plan[j] {
                if !syms.contains(&ks) {
                    if syms.len() == pool {
                        break;
                    }
                    syms.push(ks);
                }
            }
            j += 1;
        }
        if j == i {
            break; // pool == 0: cannot make progress
        }
        out.push((i..j, syms));
        i = j;
    }
    out
}

impl InputBackend for X11Input {
    fn name(&self) -> &'static str {
        "x11"
    }

    fn move_abs(&self, p: Point) -> Result<()> {
        let x = p.x.clamp(i16::MIN as i32, i16::MAX as i32) as i16;
        let y = p.y.clamp(i16::MIN as i32, i16::MAX as i32) as i16;
        self.conn
            .xtest_fake_input(xproto::MOTION_NOTIFY_EVENT, 0, 0, self.root, x, y, 0)
            .map_err(xerr)?;
        Ok(())
    }

    fn button(&self, b: MouseButton, down: bool) -> Result<()> {
        let detail = match b {
            MouseButton::Left => 1,
            MouseButton::Middle => 2,
            MouseButton::Right => 3,
        };
        let t = if down {
            xproto::BUTTON_PRESS_EVENT
        } else {
            xproto::BUTTON_RELEASE_EVENT
        };
        self.conn
            .xtest_fake_input(t, detail, 0, x11rb::NONE, 0, 0, 0)
            .map_err(xerr)?;
        Ok(())
    }

    fn scroll(&self, dx: i32, dy: i32) -> Result<()> {
        let press = |btn: u8, n: i32| -> Result<()> {
            for _ in 0..n {
                self.conn
                    .xtest_fake_input(xproto::BUTTON_PRESS_EVENT, btn, 0, x11rb::NONE, 0, 0, 0)
                    .map_err(xerr)?;
                self.conn
                    .xtest_fake_input(xproto::BUTTON_RELEASE_EVENT, btn, 0, x11rb::NONE, 0, 0, 0)
                    .map_err(xerr)?;
            }
            Ok(())
        };
        if dy != 0 {
            press(if dy > 0 { 5 } else { 4 }, dy.abs())?;
        }
        if dx != 0 {
            press(if dx > 0 { 7 } else { 6 }, dx.abs())?;
        }
        Ok(())
    }

    fn key(&self, k: Key, down: bool) -> Result<()> {
        match k {
            Key::Mod(m) => {
                let km = self.keymap()?;
                let kc = modifier_keysyms(m)
                    .iter()
                    .find_map(|ks| km.lookup(*ks))
                    .ok_or_else(|| Error::Backend(format!("no keycode for modifier {m:?}")))?
                    .0;
                self.fake_key(kc, down)
            }
            Key::Named(n) => self.keysym(named_keysym(n), down, None),
            Key::Char(c) => self.keysym(char_keysym(c), down, None),
        }
    }

    fn type_text(&self, text: &str, activity: &Activity) -> Result<()> {
        let km = self.keymap()?;
        let plan = plan_typing(&km, text);
        let pool = km.free_keycodes();
        let shift_kc = km.lookup(SHIFT_L).map(|x| x.0);
        let chunks = chunk_plan(&plan, pool.len());
        if chunks.iter().map(|c| c.0.len()).sum::<usize>() < plan.len() {
            return Err(Error::Backend(
                "no spare keycode available to type non-layout characters".into(),
            ));
        }
        // Keystrokes go to whatever has the focus *when the server processes them*. If another
        // window grabs the focus mid-typing (an app window popping up, a notification…), the rest
        // would silently land there: detect it and fail loudly instead of reporting success.
        let focus0 = self.focus()?;
        let mut typed = 0usize;
        for (range, syms) in chunks {
            let assign: HashMap<u32, u8> = syms.iter().copied().zip(pool.iter().copied()).collect();
            if !assign.is_empty() {
                for (ks, kc) in &assign {
                    self.set_mapping(km.per, *kc, *ks)?;
                }
                self.sync()?;
                // clients refetch the keymap on MappingNotify; give them time before the keys
                std::thread::sleep(Duration::from_millis(40));
            }
            for step in &plan[range] {
                activity.touch();
                let (kc, shift) = match *step {
                    TypeStep::Existing { kc, shift } => (kc, shift),
                    TypeStep::Scratch(ks) => (assign[&ks], false),
                };
                if shift {
                    if let Some(s) = shift_kc {
                        self.fake_key(s, true)?;
                    }
                }
                self.fake_key(kc, true)?;
                self.fake_key(kc, false)?;
                if shift {
                    if let Some(s) = shift_kc {
                        self.fake_key(s, false)?;
                    }
                }
                // round trip = the server has processed this key (and paces us to the server)
                let f = self.focus()?;
                typed += 1;
                if f != focus0 {
                    self.restore_scratch(&assign, km.per);
                    return Err(Error::Backend(format!(
                        "keyboard focus changed while typing (window 0x{focus0:x} -> 0x{f:x}) after {typed} of {} characters",
                        plan.len()
                    )));
                }
                std::thread::sleep(Duration::from_millis(3));
            }
            if !assign.is_empty() {
                std::thread::sleep(Duration::from_millis(80));
                self.restore_scratch(&assign, km.per);
            }
        }
        self.sync()
    }

    fn cursor_position(&self) -> Result<Point> {
        let r = self
            .conn
            .query_pointer(self.root)
            .map_err(xerr)?
            .reply()
            .map_err(xerr)?;
        Ok(Point::new(r.root_x as i32, r.root_y as i32))
    }

    fn flush(&self) -> Result<()> {
        // round trip (XSync): when `perform` returns, the server has processed every event
        self.sync()
    }

    fn keyboard_detection(&self) -> bool {
        true
    }

    fn start_activity_source(&self, a: Arc<Activity>) -> Result<Option<StopFn>> {
        let (conn, screen) =
            x11rb::connect(None).map_err(|e| Error::Unavailable(format!("X connect: {e}")))?;
        if conn
            .extension_information(xinput::X11_EXTENSION_NAME)
            .map_err(xerr)?
            .is_none()
        {
            log::warn!("od-input x11: no XInputExtension, keyboard takeover detection disabled");
            return Ok(None);
        }
        let v = conn
            .xinput_xi_query_version(2, 2)
            .map_err(xerr)?
            .reply()
            .map_err(xerr)?;
        if v.major_version < 2 {
            log::warn!(
                "od-input x11: XInput {}.{} < 2.0, keyboard takeover detection disabled",
                v.major_version,
                v.minor_version
            );
            return Ok(None);
        }
        let devs = conn
            .xinput_xi_query_device(xinput::Device::ALL)
            .map_err(xerr)?
            .reply()
            .map_err(xerr)?;
        let xtest: Vec<u16> = devs
            .infos
            .iter()
            .filter(|d| String::from_utf8_lossy(&d.name).contains("XTEST"))
            .map(|d| d.deviceid)
            .collect();
        let root = conn.setup().roots[screen].root;
        let mask = xinput::XIEventMask::RAW_KEY_PRESS
            | xinput::XIEventMask::RAW_BUTTON_PRESS
            | xinput::XIEventMask::RAW_MOTION;
        conn.xinput_xi_select_events(
            root,
            &[xinput::EventMask {
                deviceid: xinput::Device::ALL_MASTER.into(),
                mask: vec![mask],
            }],
        )
        .map_err(xerr)?
        .check()
        .map_err(xerr)?;
        let stop = Arc::new(AtomicBool::new(false));
        let s = stop.clone();
        let h = std::thread::Builder::new()
            .name("od-input-xi2".into())
            .spawn(move || {
                while !s.load(Ordering::SeqCst) {
                    let ev = match conn.poll_for_event() {
                        Ok(Some(ev)) => ev,
                        Ok(None) => {
                            std::thread::sleep(Duration::from_millis(10));
                            continue;
                        }
                        Err(e) => {
                            log::warn!("od-input x11: XI2 watcher stopped: {e}");
                            return;
                        }
                    };
                    let (kind, source) = match ev {
                        Event::XinputRawKeyPress(e) => (ActivityKind::Keyboard, e.sourceid),
                        Event::XinputRawButtonPress(e) => (ActivityKind::Mouse, e.sourceid),
                        Event::XinputRawMotion(e) => (ActivityKind::Mouse, e.sourceid),
                        _ => continue,
                    };
                    // Real devices always count; XTEST (us, xdotool, VNC…) only outside our injections.
                    if xtest.contains(&source) && a.agent_busy() {
                        continue;
                    }
                    a.emit(kind);
                }
            })
            .map_err(|e| Error::Backend(format!("spawn: {e}")))?;
        Ok(Some(Box::new(move || {
            stop.store(true, Ordering::SeqCst);
            let _ = h.join();
        })))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn us_like() -> Keymap {
        // keycodes 10..=15, 2 levels: a/A, b/B, 1/!, Shift_L, (free), é only on level 2 → n/a
        let syms = vec![
            'a' as u32, 'A' as u32, //
            'b' as u32, 'B' as u32, //
            '1' as u32, '!' as u32, //
            SHIFT_L, 0, //
            0, 0, //
            0, 0,
        ];
        Keymap {
            min: 10,
            per: 2,
            syms,
        }
    }

    #[test]
    fn keysyms() {
        assert_eq!(char_keysym('a'), 0x61);
        assert_eq!(char_keysym('é'), 0xe9);
        assert_eq!(char_keysym('€'), 0x0100_20ac);
        assert_eq!(char_keysym('👋'), 0x0101_f44b);
        assert_eq!(char_keysym('\n'), 0xff0d);
        assert_eq!(named_keysym(NamedKey::F(1)), 0xffbe);
        assert_eq!(named_keysym(NamedKey::F(12)), 0xffc9);
    }

    #[test]
    fn lookup_and_free() {
        let km = us_like();
        assert_eq!(km.lookup('a' as u32), Some((10, false)));
        assert_eq!(km.lookup('B' as u32), Some((11, true)));
        assert_eq!(km.lookup('!' as u32), Some((12, true)));
        assert_eq!(km.lookup(0xe9), None);
        assert_eq!(km.free_keycodes(), vec![15, 14]);
    }

    #[test]
    fn typing_plan_and_chunks() {
        let km = us_like();
        let p = plan_typing(&km, "aB\r\né€é👋");
        assert_eq!(
            p[0],
            TypeStep::Existing {
                kc: 10,
                shift: false
            }
        );
        assert_eq!(
            p[1],
            TypeStep::Existing {
                kc: 11,
                shift: true
            }
        );
        assert_eq!(p[2], TypeStep::Scratch(0xff0d)); // no Return key in this tiny map
        assert_eq!(p.len(), 7);
        // pool of 2: [a B ⏎ é] (⏎, é) then [€ é 👋]? é must be re-mapped in chunk 2
        let c = chunk_plan(&p, 2);
        assert_eq!(c[0], (0..4, vec![0xff0d, 0xe9]));
        assert_eq!(c[1], (4..6, vec![0x0100_20ac, 0xe9]));
        assert_eq!(c[2], (6..7, vec![0x0101_f44b]));
        // no pool: no progress past the first scratch char
        let c = chunk_plan(&p, 0);
        assert_eq!(c, vec![(0..2, vec![])]);
        // a plain ASCII text never needs scratch codes
        assert!(
            chunk_plan(&plan_typing(&km, "abba1!"), 0)
                .iter()
                .all(|c| c.1.is_empty())
        );
    }
}
