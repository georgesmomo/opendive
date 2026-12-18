//! Key-combo parser: "Enter", "ctrl+c", "ctrl+shift+t", "alt+Tab", "meta", "cmdOrCtrl+s", "F5", "ctrl++".

use crate::{Error, Modifier, Result};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum NamedKey {
    Enter,
    Tab,
    Escape,
    Backspace,
    Delete,
    Insert,
    Home,
    End,
    PageUp,
    PageDown,
    Up,
    Down,
    Left,
    Right,
    Space,
    /// F1..F24
    F(u8),
    CapsLock,
    PrintScreen,
    Menu,
    NumLock,
    ScrollLock,
    Pause,
    VolumeUp,
    VolumeDown,
    VolumeMute,
    MediaPlayPause,
    MediaNext,
    MediaPrev,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Key {
    /// A printable character (letters normalised to lower case in combos).
    Char(char),
    Named(NamedKey),
    /// A modifier pressed on its own ("meta", "shift").
    Mod(Modifier),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeyCombo {
    /// Held in this order, released in reverse.
    pub modifiers: Vec<Modifier>,
    pub key: Key,
}

/// `cmdOrCtrl` → Meta (⌘) on macOS, Ctrl elsewhere.
pub fn cmd_or_ctrl() -> Modifier {
    if cfg!(target_os = "macos") {
        Modifier::Meta
    } else {
        Modifier::Ctrl
    }
}

fn modifier(name: &str) -> Option<Modifier> {
    Some(match name {
        "ctrl" | "control" | "ctl" | "strg" => Modifier::Ctrl,
        "shift" => Modifier::Shift,
        "alt" | "option" | "opt" | "menu_alt" => Modifier::Alt,
        "meta" | "super" | "win" | "windows" | "cmd" | "command" | "logo" | "os" | "⌘" => {
            Modifier::Meta
        }
        "cmdorctrl" | "commandorcontrol" | "cmdorcontrol" | "commandorctrl" | "mod" | "primary" => {
            cmd_or_ctrl()
        }
        _ => return None,
    })
}

fn named(name: &str) -> Option<Key> {
    use NamedKey::*;
    let k = match name {
        "enter" | "return" | "ret" => Enter,
        "tab" => Tab,
        "esc" | "escape" => Escape,
        "backspace" | "back" | "bksp" => Backspace,
        "delete" | "del" => Delete,
        "insert" | "ins" => Insert,
        "home" => Home,
        "end" => End,
        "pageup" | "pgup" | "page_up" | "prior" => PageUp,
        "pagedown" | "pgdn" | "page_down" | "next" => PageDown,
        "up" | "arrowup" | "uparrow" | "arrow_up" => Up,
        "down" | "arrowdown" | "downarrow" | "arrow_down" => Down,
        "left" | "arrowleft" | "leftarrow" | "arrow_left" => Left,
        "right" | "arrowright" | "rightarrow" | "arrow_right" => Right,
        "space" | "spacebar" => Space,
        "capslock" | "caps_lock" | "caps" => CapsLock,
        "printscreen" | "print" | "prtsc" | "prtscn" | "print_screen" => PrintScreen,
        "contextmenu" | "apps" | "application" => Menu,
        "numlock" | "num_lock" => NumLock,
        "scrolllock" | "scroll_lock" => ScrollLock,
        "pause" | "break" => Pause,
        "volumeup" | "audiovolumeup" => VolumeUp,
        "volumedown" | "audiovolumedown" => VolumeDown,
        "volumemute" | "mute" | "audiovolumemute" => VolumeMute,
        "mediaplaypause" | "playpause" | "play" => MediaPlayPause,
        "medianexttrack" | "medianext" | "nexttrack" => MediaNext,
        "mediaprevioustrack" | "mediaprev" | "prevtrack" => MediaPrev,
        "plus" => return Some(Key::Char('+')),
        "minus" => return Some(Key::Char('-')),
        "comma" => return Some(Key::Char(',')),
        "period" | "dot" => return Some(Key::Char('.')),
        "slash" => return Some(Key::Char('/')),
        "backslash" => return Some(Key::Char('\\')),
        "semicolon" => return Some(Key::Char(';')),
        "equal" | "equals" => return Some(Key::Char('=')),
        _ => {
            if let Some(n) = name.strip_prefix('f').and_then(|n| n.parse::<u8>().ok()) {
                if (1..=24).contains(&n) {
                    return Some(Key::Named(F(n)));
                }
            }
            return None;
        }
    };
    Some(Key::Named(k))
}

/// Parse a combo. Modifiers may appear in any order; the last token is the key (it may itself be
/// a modifier, e.g. "meta"). Names are case-insensitive; letters are normalised to lower case.
pub fn parse_combo(combo: &str) -> Result<KeyCombo> {
    let s = combo.trim();
    if s.is_empty() {
        return Err(Error::InvalidArgument("empty key combo".into()));
    }
    // The key is the last '+'-separated token; a trailing '+' means the '+' key ("ctrl++", "+").
    let (mods_part, last) = if let Some(rest) = s.strip_suffix('+') {
        let rest = rest.trim_end();
        (rest.strip_suffix('+').unwrap_or(rest), "+")
    } else {
        match s.rsplit_once('+') {
            Some((a, b)) => (a, b.trim()),
            None => ("", s),
        }
    };
    if last.is_empty() {
        return Err(Error::InvalidArgument(format!("bad key combo {combo:?}")));
    }
    let mods: Vec<&str> = mods_part
        .split('+')
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .collect();
    let mut modifiers = Vec::new();
    for m in &mods {
        let mm = modifier(&m.to_lowercase()).ok_or_else(|| {
            Error::InvalidArgument(format!("unknown modifier {m:?} in {combo:?}"))
        })?;
        if !modifiers.contains(&mm) {
            modifiers.push(mm);
        }
    }
    let lower = last.to_lowercase();
    let key = if let Some(m) = modifier(&lower) {
        Key::Mod(m)
    } else if let Some(k) = named(&lower) {
        k
    } else {
        let mut it = last.chars();
        match (it.next(), it.next()) {
            (Some(c), None) => Key::Char(if c.is_alphabetic() {
                c.to_lowercase().next().unwrap_or(c)
            } else {
                c
            }),
            _ => {
                return Err(Error::InvalidArgument(format!(
                    "unknown key {last:?} in {combo:?}"
                )));
            }
        }
    };
    if let Key::Mod(m) = key {
        modifiers.retain(|x| *x != m);
    }
    Ok(KeyCombo { modifiers, key })
}

#[cfg(test)]
mod tests {
    use super::*;
    use Modifier::*;

    fn p(s: &str) -> (Vec<Modifier>, Key) {
        let c = parse_combo(s).unwrap();
        (c.modifiers, c.key)
    }

    #[test]
    fn simple_keys() {
        assert_eq!(p("Enter"), (vec![], Key::Named(NamedKey::Enter)));
        assert_eq!(p("return"), (vec![], Key::Named(NamedKey::Enter)));
        assert_eq!(p("Esc"), (vec![], Key::Named(NamedKey::Escape)));
        assert_eq!(p("F5"), (vec![], Key::Named(NamedKey::F(5))));
        assert_eq!(p("f12"), (vec![], Key::Named(NamedKey::F(12))));
        assert_eq!(p("ArrowLeft"), (vec![], Key::Named(NamedKey::Left)));
        assert_eq!(p("PageDown"), (vec![], Key::Named(NamedKey::PageDown)));
        assert_eq!(p("a"), (vec![], Key::Char('a')));
        assert_eq!(p("é"), (vec![], Key::Char('é')));
        assert_eq!(p("space"), (vec![], Key::Named(NamedKey::Space)));
    }

    #[test]
    fn combos() {
        assert_eq!(p("ctrl+c"), (vec![Ctrl], Key::Char('c')));
        assert_eq!(p("ctrl+C"), (vec![Ctrl], Key::Char('c')));
        assert_eq!(p("ctrl+shift+t"), (vec![Ctrl, Shift], Key::Char('t')));
        assert_eq!(p("Shift + Ctrl + T"), (vec![Shift, Ctrl], Key::Char('t')));
        assert_eq!(p("alt+Tab"), (vec![Alt], Key::Named(NamedKey::Tab)));
        assert_eq!(p("super+e"), (vec![Meta], Key::Char('e')));
        assert_eq!(
            p("ctrl+alt+Delete"),
            (vec![Ctrl, Alt], Key::Named(NamedKey::Delete))
        );
        assert_eq!(p("ctrl+F4"), (vec![Ctrl], Key::Named(NamedKey::F(4))));
        assert_eq!(p("ctrl+ctrl+a"), (vec![Ctrl], Key::Char('a')));
    }

    #[test]
    fn modifier_alone() {
        assert_eq!(p("meta"), (vec![], Key::Mod(Meta)));
        assert_eq!(p("Shift"), (vec![], Key::Mod(Shift)));
        assert_eq!(p("ctrl+shift"), (vec![Ctrl], Key::Mod(Shift)));
    }

    #[test]
    fn cmd_or_ctrl_maps_per_os() {
        let want = if cfg!(target_os = "macos") {
            Meta
        } else {
            Ctrl
        };
        assert_eq!(p("cmdOrCtrl+s"), (vec![want], Key::Char('s')));
        assert_eq!(
            p("CommandOrControl+Shift+Z"),
            (vec![want, Shift], Key::Char('z'))
        );
    }

    #[test]
    fn plus_key() {
        assert_eq!(p("ctrl++"), (vec![Ctrl], Key::Char('+')));
        assert_eq!(p("+"), (vec![], Key::Char('+')));
        assert_eq!(p("ctrl+plus"), (vec![Ctrl], Key::Char('+')));
        assert_eq!(p("ctrl+-"), (vec![Ctrl], Key::Char('-')));
    }

    #[test]
    fn errors() {
        assert!(parse_combo("").is_err());
        assert!(parse_combo("hyper+x").is_err());
        assert!(parse_combo("ctrl+nosuchkey").is_err());
        assert!(parse_combo("F25").is_err());
    }
}
