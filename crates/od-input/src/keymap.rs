//! Pure key tables for the Windows and macOS backends (compiled and unit-tested on every OS).
//!
//! * Windows: virtual-key codes (`VK_*`) and the "extended key" flag `SendInput` needs.
//! * macOS: `kVK_*` virtual key codes (HIToolbox `Events.h`, ANSI layout positions for named
//!   keys; printable characters go through the layout-aware path of the backend instead).
#![allow(dead_code)] // each OS uses its own half

use crate::Modifier;
use crate::keys::NamedKey;

/// Windows virtual-key code of a named key.
pub fn win_vk(k: NamedKey) -> u16 {
    use NamedKey::*;
    match k {
        Enter => 0x0D,
        Tab => 0x09,
        Escape => 0x1B,
        Backspace => 0x08,
        Delete => 0x2E,
        Insert => 0x2D,
        Home => 0x24,
        End => 0x23,
        PageUp => 0x21,
        PageDown => 0x22,
        Up => 0x26,
        Down => 0x28,
        Left => 0x25,
        Right => 0x27,
        Space => 0x20,
        F(n) => 0x70 + (n.clamp(1, 24) as u16 - 1), // VK_F1 .. VK_F24
        CapsLock => 0x14,
        PrintScreen => 0x2C,
        Menu => 0x5D, // VK_APPS
        NumLock => 0x90,
        ScrollLock => 0x91,
        Pause => 0x13,
        VolumeUp => 0xAF,
        VolumeDown => 0xAE,
        VolumeMute => 0xAD,
        MediaPlayPause => 0xB3,
        MediaNext => 0xB0,
        MediaPrev => 0xB1,
    }
}

/// Windows virtual-key code of a modifier (`meta` = left Windows key).
pub fn win_vk_modifier(m: Modifier) -> u16 {
    match m {
        Modifier::Ctrl => 0x11,  // VK_CONTROL
        Modifier::Shift => 0x10, // VK_SHIFT
        Modifier::Alt => 0x12,   // VK_MENU
        Modifier::Meta => 0x5B,  // VK_LWIN
    }
}

/// Keys that need `KEYEVENTF_EXTENDEDKEY` (navigation cluster, Windows/menu keys, …); without
/// it, e.g. an arrow is read as the numeric keypad arrow when NumLock is off.
pub fn win_is_extended(vk: u16) -> bool {
    matches!(
        vk,
        0x21..=0x28 // PageUp, PageDown, End, Home, arrows
            | 0x2C // PrintScreen
            | 0x2D | 0x2E // Insert, Delete
            | 0x5B | 0x5C | 0x5D // LWin, RWin, Apps
            | 0x6F // Divide
            | 0x90 // NumLock
            | 0xA3 | 0xA5 // RControl, RMenu
            | 0xAD..=0xB3 // volume / media
    )
}

/// macOS `kVK_*` code of a named key; `None` when Mac keyboards have no such key (or it is a
/// volume / media key, which the backend posts as a system-defined event instead).
pub fn mac_keycode(k: NamedKey) -> Option<u16> {
    use NamedKey::*;
    Some(match k {
        Enter => 0x24,
        Tab => 0x30,
        Space => 0x31,
        Backspace => 0x33, // kVK_Delete
        Escape => 0x35,
        Delete => 0x75, // kVK_ForwardDelete
        Insert => 0x72, // kVK_Help sits where Insert is
        Home => 0x73,
        End => 0x77,
        PageUp => 0x74,
        PageDown => 0x79,
        Left => 0x7B,
        Right => 0x7C,
        Down => 0x7D,
        Up => 0x7E,
        CapsLock => 0x39,
        F(n) => match n {
            1 => 0x7A,
            2 => 0x78,
            3 => 0x63,
            4 => 0x76,
            5 => 0x60,
            6 => 0x61,
            7 => 0x62,
            8 => 0x64,
            9 => 0x65,
            10 => 0x6D,
            11 => 0x67,
            12 => 0x6F,
            13 => 0x69,
            14 => 0x6B,
            15 => 0x71,
            16 => 0x6A,
            17 => 0x40,
            18 => 0x4F,
            19 => 0x50,
            20 => 0x5A,
            _ => return None,
        },
        PrintScreen | Menu | NumLock | ScrollLock | Pause => return None,
        VolumeUp | VolumeDown | VolumeMute | MediaPlayPause | MediaNext | MediaPrev => return None,
    })
}

/// macOS `kVK_*` code of a modifier (`meta` = ⌘ Command, `alt` = ⌥ Option).
pub fn mac_keycode_modifier(m: Modifier) -> u16 {
    match m {
        Modifier::Meta => 0x37,
        Modifier::Shift => 0x38,
        Modifier::Alt => 0x3A,
        Modifier::Ctrl => 0x3B,
    }
}

/// UTF-16 units for `KEYEVENTF_UNICODE` typing; `\n` / `\t` become real Enter / Tab presses and
/// `\r` is dropped (so "\r\n" is one Enter).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TypeUnit {
    Utf16(u16),
    Vk(u16),
}

pub fn win_type_units(text: &str) -> Vec<TypeUnit> {
    let mut out = Vec::with_capacity(text.len());
    let mut buf = [0u16; 2];
    for c in text.chars() {
        match c {
            '\r' => {}
            '\n' => out.push(TypeUnit::Vk(0x0D)),
            '\t' => out.push(TypeUnit::Vk(0x09)),
            _ => out.extend(c.encode_utf16(&mut buf).iter().map(|u| TypeUnit::Utf16(*u))),
        }
    }
    out
}

/// Scroll notches → `mouseData` for `MOUSEEVENTF_WHEEL` (`dy`, +down) and
/// `MOUSEEVENTF_HWHEEL` (`dx`, +right). Windows: positive wheel = away from the user (up).
pub fn win_wheel_data(dx: i32, dy: i32) -> (i32, i32) {
    const WHEEL_DELTA: i32 = 120;
    (
        dx.saturating_mul(WHEEL_DELTA),
        dy.saturating_mul(-WHEEL_DELTA),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keys::{Key, parse_combo};

    fn named(s: &str) -> NamedKey {
        match parse_combo(s).unwrap().key {
            Key::Named(n) => n,
            k => panic!("{s}: {k:?}"),
        }
    }

    #[test]
    fn windows_vk() {
        assert_eq!(win_vk(named("Enter")), 0x0D);
        assert_eq!(win_vk(named("F1")), 0x70);
        assert_eq!(win_vk(named("F12")), 0x7B);
        assert_eq!(win_vk(named("F24")), 0x87);
        assert_eq!(win_vk(named("ArrowLeft")), 0x25);
        assert_eq!(win_vk(named("PageDown")), 0x22);
        assert_eq!(win_vk_modifier(Modifier::Meta), 0x5B);
        assert!(win_is_extended(win_vk(named("Up"))));
        assert!(win_is_extended(win_vk(named("Delete"))));
        assert!(win_is_extended(win_vk_modifier(Modifier::Meta)));
        assert!(!win_is_extended(win_vk(named("Enter"))));
        assert!(!win_is_extended(win_vk_modifier(Modifier::Ctrl)));
    }

    #[test]
    fn mac_keycodes() {
        assert_eq!(mac_keycode(named("Enter")), Some(0x24));
        assert_eq!(mac_keycode(named("Backspace")), Some(0x33));
        assert_eq!(mac_keycode(named("Delete")), Some(0x75));
        assert_eq!(mac_keycode(named("F1")), Some(0x7A));
        assert_eq!(mac_keycode(named("F20")), Some(0x5A));
        assert_eq!(mac_keycode(named("F21")), None);
        assert_eq!(mac_keycode(named("PrintScreen")), None);
        assert_eq!(mac_keycode_modifier(Modifier::Meta), 0x37);
        // every F key 1..=20 has a distinct code
        let mut v: Vec<u16> = (1..=20)
            .map(|n| mac_keycode(NamedKey::F(n)).unwrap())
            .collect();
        v.sort();
        v.dedup();
        assert_eq!(v.len(), 20);
    }

    #[test]
    fn cmd_or_ctrl_and_meta_per_os() {
        let c = parse_combo("cmdOrCtrl+s").unwrap();
        if cfg!(target_os = "macos") {
            assert_eq!(mac_keycode_modifier(c.modifiers[0]), 0x37);
        } else {
            assert_eq!(win_vk_modifier(c.modifiers[0]), 0x11);
        }
        let m = parse_combo("meta").unwrap();
        assert_eq!(m.key, Key::Mod(Modifier::Meta));
    }

    #[test]
    fn type_units() {
        assert_eq!(
            win_type_units("a\r\nb\t👋"),
            vec![
                TypeUnit::Utf16(97),
                TypeUnit::Vk(0x0D),
                TypeUnit::Utf16(98),
                TypeUnit::Vk(0x09),
                TypeUnit::Utf16(0xD83D),
                TypeUnit::Utf16(0xDC4B)
            ]
        );
        assert_eq!(win_type_units("é"), vec![TypeUnit::Utf16(0xE9)]);
    }

    #[test]
    fn wheel_data() {
        assert_eq!(win_wheel_data(0, 1), (0, -120)); // +dy = down = negative wheel
        assert_eq!(win_wheel_data(-2, -1), (-240, 120));
    }
}
