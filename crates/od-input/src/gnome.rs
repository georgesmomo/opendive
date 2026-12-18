//! GNOME Wayland input via Mutter RemoteDesktop (the session is shared with od-screen's
//! ScreenCast, see `od_screen::gnome::session`).
//!
//! - pointer: `NotifyPointerMotionAbsolute` on the primary-monitor stream (coordinates = that
//!   monitor, physical px, origin top-left — same space as od-screen's GNOME backend);
//! - keys/text: `NotifyKeyboardKeysym` (layout independent; Mutter adds Shift/AltGr levels);
//! - cursor position: from the ScreenCast stream's cursor metadata; right after our own
//!   injections, the position we injected (the metadata lags a frame or two). If Mutter never
//!   sends cursor metadata, the position is the last injected one, so the mouse takeover poller
//!   becomes a no-op instead of misfiring;
//! - keyboard takeover: impossible on Wayland (no global key events for clients).

use crate::backend::InputBackend;
use crate::keys::Key;
use crate::watch::Activity;
use crate::x11::{char_keysym, named_keysym};
use crate::xkb::{Layout, Stroke};
use crate::{Error, Modifier, MouseButton, Point, Result};
use od_screen::gnome::{MutterSession, with_session};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// After an injected motion, trust our own position this long (stream metadata lag).
const OWN_POSITION_TRUST: Duration = Duration::from_millis(400);

pub struct GnomeInput {
    last: Mutex<Option<(Point, Instant)>>,
}

impl GnomeInput {
    /// Cheap: checks Mutter is there; the session is created on first use.
    pub fn new() -> Result<Self> {
        if !od_screen::gnome::mutter_available() {
            return Err(Error::Unavailable(
                "Mutter RemoteDesktop D-Bus service not found (not a GNOME session?)".into(),
            ));
        }
        Ok(Self {
            last: Mutex::new(None),
        })
    }

    fn s<T>(&self, f: impl Fn(&Arc<MutterSession>) -> od_screen::Result<T>) -> Result<T> {
        Ok(with_session(f)?)
    }

    fn keysym(&self, ks: u32, down: bool) -> Result<()> {
        self.s(|s| s.keysym(ks, down))
    }

    fn stroke(&self, st: &Stroke) -> Result<()> {
        self.s(|s| {
            for m in &st.mods {
                s.keycode(*m, true)?;
            }
            s.keycode(st.key, true)?;
            s.keycode(st.key, false)?;
            for m in st.mods.iter().rev() {
                s.keycode(*m, false)?;
            }
            Ok(())
        })
    }
}

const KEY_LEFTCTRL: u32 = 29;
const PASTE_PAUSE: Duration = Duration::from_millis(50);

fn modifier_keysym(m: Modifier) -> u32 {
    match m {
        Modifier::Ctrl => 0xffe3,  // Control_L
        Modifier::Shift => 0xffe1, // Shift_L
        Modifier::Alt => 0xffe9,   // Alt_L
        Modifier::Meta => 0xffeb,  // Super_L
    }
}

impl InputBackend for GnomeInput {
    fn name(&self) -> &'static str {
        "gnome-wayland"
    }

    fn move_abs(&self, p: Point) -> Result<()> {
        self.s(|s| {
            let (w, h) = s.size();
            let x = (p.x.max(0) as f64).min(w.saturating_sub(1) as f64);
            let y = (p.y.max(0) as f64).min(h.saturating_sub(1) as f64);
            s.pointer_motion(x, y)
        })?;
        *self.last.lock().unwrap_or_else(|e| e.into_inner()) = Some((p, Instant::now()));
        Ok(())
    }

    fn button(&self, b: MouseButton, down: bool) -> Result<()> {
        let code = match b {
            MouseButton::Left => 0x110,
            MouseButton::Right => 0x111,
            MouseButton::Middle => 0x112,
        };
        self.s(|s| s.pointer_button(code, down))
    }

    fn scroll(&self, dx: i32, dy: i32) -> Result<()> {
        self.s(|s| {
            if dy != 0 {
                s.pointer_axis_discrete(0, dy)?;
            }
            if dx != 0 {
                s.pointer_axis_discrete(1, dx)?;
            }
            Ok(())
        })
    }

    fn key(&self, k: Key, down: bool) -> Result<()> {
        let ks = match k {
            Key::Mod(m) => modifier_keysym(m),
            Key::Named(n) => named_keysym(n),
            Key::Char(c) => char_keysym(c),
        };
        self.keysym(ks, down)
    }

    fn type_text(&self, text: &str, activity: &Activity) -> Result<()> {
        let text = text.replace("\r\n", "\n");
        // Mutter's NotifyKeyboardKeysym picks wrong levels for some AltGr symbols and drops
        // symbols missing from the layout: resolve each char ourselves with xkbcommon against
        // the current GNOME layout and send evdev keycodes; characters the layout cannot type
        // directly (emoji, CJK, dead-key-only letters…) are pasted: the run of such characters
        // becomes the clipboard content (RemoteDesktop clipboard API) and Ctrl+V is sent.
        // Limitations: this replaces the user's clipboard, and apps whose paste shortcut is not
        // Ctrl+V (terminals: Ctrl+Shift+V) will not receive those characters.
        let layout = Layout::current();
        if layout.is_none() {
            log::warn!("od-input gnome: could not compile the current xkb layout; using keysyms");
        }
        let chars: Vec<char> = text
            .chars()
            .filter(|c| !c.is_control() || matches!(c, '\n' | '\t' | '\u{8}' | '\u{1b}'))
            .collect();
        let mut i = 0;
        while i < chars.len() {
            activity.touch();
            let c = chars[i];
            let Some(l) = &layout else {
                let ks = char_keysym(c);
                self.keysym(ks, true)?;
                self.keysym(ks, false)?;
                i += 1;
                std::thread::sleep(Duration::from_millis(2));
                continue;
            };
            if let Some(st) = l.stroke_for_char(c) {
                self.stroke(st)?;
                i += 1;
                std::thread::sleep(Duration::from_millis(2));
                continue;
            }
            let mut j = i;
            while j < chars.len() && l.stroke_for_char(chars[j]).is_none() {
                j += 1;
            }
            let run: String = chars[i..j].iter().collect();
            let v = l.stroke('v' as u32).ok_or_else(|| {
                Error::Backend(format!("cannot type {run:?} with layout {}", l.description))
            })?;
            self.s(|s| s.set_clipboard_text(&run))?;
            std::thread::sleep(PASTE_PAUSE);
            self.s(|s| {
                s.keycode(KEY_LEFTCTRL, true)?;
                s.keycode(v.key, true)?;
                s.keycode(v.key, false)?;
                s.keycode(KEY_LEFTCTRL, false)
            })?;
            // the app fetches the clipboard asynchronously
            std::thread::sleep(PASTE_PAUSE * 3);
            i = j;
        }
        Ok(())
    }

    fn cursor_position(&self) -> Result<Point> {
        let last = *self.last.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((p, t)) = last {
            if t.elapsed() < OWN_POSITION_TRUST {
                return Ok(p);
            }
        }
        let meta = with_session(|s| Ok(s.cursor())).ok().flatten();
        match (meta, last) {
            (Some((x, y)), _) => Ok(Point::new(x, y)),
            (None, Some((p, _))) => Ok(p),
            (None, None) => Err(Error::Unsupported(
                "cursor position not known yet on GNOME Wayland".into(),
            )),
        }
    }

    fn cursor_readback_reliable(&self) -> bool {
        false
    }
}
