//! Minimal libxkbcommon FFI: compile the user's current GNOME layout and find, for a keysym,
//! the evdev keycode + modifiers that produce it (used by the GNOME Wayland backend, whose
//! `NotifyKeyboardKeysym` mishandles AltGr / level-3+ symbols on some layouts).

use std::collections::HashMap;
use std::ffi::{CString, c_char, c_int, c_void};

#[repr(C)]
struct RuleNames {
    rules: *const c_char,
    model: *const c_char,
    layout: *const c_char,
    variant: *const c_char,
    options: *const c_char,
}

#[link(name = "xkbcommon")]
unsafe extern "C" {
    fn xkb_context_new(flags: c_int) -> *mut c_void;
    fn xkb_context_unref(ctx: *mut c_void);
    fn xkb_keymap_new_from_names(
        ctx: *mut c_void,
        names: *const RuleNames,
        flags: c_int,
    ) -> *mut c_void;
    fn xkb_keymap_unref(km: *mut c_void);
    fn xkb_keymap_min_keycode(km: *mut c_void) -> u32;
    fn xkb_keymap_max_keycode(km: *mut c_void) -> u32;
    fn xkb_keymap_num_levels_for_key(km: *mut c_void, kc: u32, layout: u32) -> u32;
    fn xkb_keymap_key_get_syms_by_level(
        km: *mut c_void,
        kc: u32,
        layout: u32,
        level: u32,
        syms: *mut *const u32,
    ) -> c_int;
    fn xkb_keymap_key_get_mods_for_level(
        km: *mut c_void,
        kc: u32,
        layout: u32,
        level: u32,
        masks: *mut u32,
        n: usize,
    ) -> usize;
    fn xkb_keymap_mod_get_index(km: *mut c_void, name: *const c_char) -> u32;
    fn xkb_utf32_to_keysym(ucs: u32) -> u32;
}

/// Canonical keysym of a character (legacy keysyms like `oe`, `EuroSign` where they exist).
pub fn char_to_keysym(c: char) -> u32 {
    match c {
        '\n' | '\r' => 0xff0d,
        '\t' => 0xff09,
        '\u{8}' => 0xff08,
        '\u{1b}' => 0xff1b,
        // SAFETY: pure function
        c => unsafe { xkb_utf32_to_keysym(c as u32) },
    }
}

/// How to produce one keysym: evdev keycodes of the modifiers to hold, then the key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stroke {
    pub mods: Vec<u32>,
    pub key: u32,
}

pub struct Layout {
    /// keysym → best stroke (fewest modifiers)
    map: HashMap<u32, Stroke>,
    pub description: String,
}

const SHIFT_L: u32 = 0xffe1;
const LEVEL3: u32 = 0xfe03; // ISO_Level3_Shift (AltGr)

impl Layout {
    /// Current GNOME input source (gsettings), e.g. `fr+latin9` → layout fr, variant latin9.
    pub fn current() -> Option<Self> {
        let (layout, variant, options) = gnome_input_source()?;
        Self::compile(&layout, &variant, &options)
    }

    pub fn compile(layout: &str, variant: &str, options: &str) -> Option<Self> {
        let (rules, model) = (CString::new("evdev").ok()?, CString::new("pc105").ok()?);
        let (l, v, o) = (
            CString::new(layout).ok()?,
            CString::new(variant).ok()?,
            CString::new(options).ok()?,
        );
        let names = RuleNames {
            rules: rules.as_ptr(),
            model: model.as_ptr(),
            layout: l.as_ptr(),
            variant: v.as_ptr(),
            options: o.as_ptr(),
        };
        // SAFETY: plain libxkbcommon calls; all pointers live for the duration of the calls.
        unsafe {
            let ctx = xkb_context_new(0);
            if ctx.is_null() {
                return None;
            }
            let km = xkb_keymap_new_from_names(ctx, &names, 0);
            xkb_context_unref(ctx);
            if km.is_null() {
                return None;
            }
            let shift_bit = xkb_keymap_mod_get_index(km, c"Shift".as_ptr());
            let mod5_bit = xkb_keymap_mod_get_index(km, c"Mod5".as_ptr());
            let (min, max) = (xkb_keymap_min_keycode(km), xkb_keymap_max_keycode(km));
            // first pass: all (keysym, kc, level mask)
            let mut entries: Vec<(u32, u32, u32)> = vec![];
            for kc in min..=max {
                for level in 0..xkb_keymap_num_levels_for_key(km, kc, 0) {
                    let mut syms: *const u32 = std::ptr::null();
                    let n = xkb_keymap_key_get_syms_by_level(km, kc, 0, level, &mut syms);
                    if n != 1 || syms.is_null() {
                        continue;
                    }
                    let ks = *syms;
                    let mut masks = [0u32; 8];
                    let m = xkb_keymap_key_get_mods_for_level(
                        km,
                        kc,
                        0,
                        level,
                        masks.as_mut_ptr(),
                        masks.len(),
                    );
                    for mask in &masks[..m.min(masks.len())] {
                        entries.push((ks, kc, *mask));
                    }
                }
            }
            xkb_keymap_unref(km);
            let find_plain = |ks: u32| {
                entries
                    .iter()
                    .find(|e| e.0 == ks && e.2 == 0)
                    .map(|e| e.1 - 8)
            };
            let shift_kc = find_plain(SHIFT_L);
            // prefer the real AltGr key (RALT) over the virtual <LVL3> keycode
            let l3_kc = entries
                .iter()
                .rev()
                .find(|e| e.0 == LEVEL3 && e.2 == 0)
                .map(|e| e.1 - 8);
            let mut map: HashMap<u32, Stroke> = HashMap::new();
            for &(ks, kc, mask) in &entries {
                let mut mods = vec![];
                let mut rest = mask;
                if shift_bit < 32 && mask & (1 << shift_bit) != 0 {
                    let Some(s) = shift_kc else { continue };
                    mods.push(s);
                    rest &= !(1 << shift_bit);
                }
                if mod5_bit < 32 && mask & (1 << mod5_bit) != 0 {
                    let Some(s) = l3_kc else { continue };
                    mods.push(s);
                    rest &= !(1 << mod5_bit);
                }
                if rest != 0 {
                    continue; // Lock / NumLock / Ctrl levels: not reproducible reliably
                }
                let st = Stroke { mods, key: kc - 8 };
                match map.get(&ks) {
                    Some(old) if old.mods.len() <= st.mods.len() => {}
                    _ => {
                        map.insert(ks, st);
                    }
                }
            }
            Some(Self {
                map,
                description: format!(
                    "{layout}{}{variant}",
                    if variant.is_empty() { "" } else { "+" }
                ),
            })
        }
    }

    pub fn stroke(&self, keysym: u32) -> Option<&Stroke> {
        self.map.get(&keysym)
    }

    /// Stroke typing `c` (canonical keysym first, then the Unicode keysym).
    pub fn stroke_for_char(&self, c: char) -> Option<&Stroke> {
        self.stroke(char_to_keysym(c))
            .or_else(|| self.stroke(0x0100_0000 + c as u32))
    }
}

/// (layout, variant, options) of the current GNOME xkb input source.
fn gnome_input_source() -> Option<(String, String, String)> {
    let get = |key: &str| -> Option<String> {
        let o = std::process::Command::new("gsettings")
            .args(["get", "org.gnome.desktop.input-sources", key])
            .output()
            .ok()?;
        o.status
            .success()
            .then(|| String::from_utf8_lossy(&o.stdout).into_owned())
    };
    let parse = |s: &str| -> Vec<(String, String)> {
        // [('xkb', 'fr+latin9'), ('ibus', 'anthy')]
        let mut v = vec![];
        for part in s.split("('").skip(1) {
            let mut it = part.split('\'');
            let ty = it.next().unwrap_or_default().to_string();
            let id = it.nth(1).unwrap_or_default().to_string();
            v.push((ty, id));
        }
        v
    };
    let sources = parse(&get("sources").unwrap_or_default());
    let mru = parse(&get("mru-sources").unwrap_or_default());
    let cur = mru
        .iter()
        .find(|m| m.0 == "xkb" && sources.contains(m))
        .or_else(|| sources.iter().find(|s| s.0 == "xkb"))
        .map(|s| s.1.clone())
        .unwrap_or_else(|| "us".into());
    let (layout, variant) = cur
        .split_once('+')
        .map(|(a, b)| (a.to_string(), b.to_string()))
        .unwrap_or((cur, String::new()));
    let options = get("xkb-options")
        .map(|s| parse_str_list(&s).join(","))
        .unwrap_or_default();
    Some((layout, variant, options))
}

fn parse_str_list(s: &str) -> Vec<String> {
    s.split('\'')
        .enumerate()
        .filter(|(i, _)| i % 2 == 1)
        .map(|(_, x)| x.to_string())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn us_and_fr() {
        let us = Layout::compile("us", "", "").expect("us keymap");
        assert_eq!(
            us.stroke('a' as u32),
            Some(&Stroke {
                mods: vec![],
                key: 30
            })
        ); // KEY_A
        assert_eq!(us.stroke('A' as u32).unwrap().mods, vec![42]); // KEY_LEFTSHIFT
        assert!(us.stroke(0xe9).is_none()); // é
        let fr = Layout::compile("fr", "", "").expect("fr keymap");
        assert_eq!(fr.stroke('a' as u32).unwrap().key, 16); // azerty: a on KEY_Q
        assert_eq!(fr.stroke(0xe9).unwrap().mods, Vec::<u32>::new()); // é on level 1
        assert_eq!(fr.stroke('@' as u32).unwrap().mods, vec![100]); // AltGr = KEY_RIGHTALT
        let l9 = Layout::compile("fr", "latin9", "").expect("fr latin9");
        for c in [
            'œ', 'Œ', 'æ', 'ß', '€', '£', 'ë', '<', '`', 'u', '1', 'f', ' ',
        ] {
            eprintln!("{c:?} -> {:?}", l9.stroke_for_char(c));
        }
        assert!(l9.stroke_for_char('œ').is_some() && l9.stroke_for_char('€').is_some());
        assert_eq!(
            parse_str_list("['compose:ralt', 'caps:none']"),
            vec!["compose:ralt", "caps:none"]
        );
    }
}
