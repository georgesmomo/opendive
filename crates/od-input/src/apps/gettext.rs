//! Translations of `.desktop` entries kept outside the file.
//!
//! Ubuntu (and some other distributions) strip the `Name[xx]=` lines from the `.desktop` files they
//! ship and put the translations in a gettext catalogue instead: the entry carries
//! `X-Ubuntu-Gettext-Domain=gnome-calculator` (or `X-GNOME-Gettext-Domain`) and the shell looks
//! `Name=Calculator` up in `/usr/share/locale-langpack/fr/LC_MESSAGES/gnome-calculator.mo`. Without
//! this, "Calculatrice" (what a French desktop shows) matches nothing.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

type Catalog = HashMap<String, String>;

/// Parse a GNU `.mo` file into msgid → msgstr (first plural form; entries with a context are
/// keyed without it). `None` when the bytes are not a `.mo` catalogue.
pub fn parse_mo(b: &[u8]) -> Option<Catalog> {
    let rd = |off: usize, le: bool| -> Option<u32> {
        let s: [u8; 4] = b.get(off..off + 4)?.try_into().ok()?;
        Some(if le {
            u32::from_le_bytes(s)
        } else {
            u32::from_be_bytes(s)
        })
    };
    let le = match rd(0, true)? {
        0x9504_12de => true,
        0xde12_0495 => false,
        _ => return None,
    };
    let n = rd(8, le)? as usize;
    let orig = rd(12, le)? as usize;
    let trans = rd(16, le)? as usize;
    let string = |table: usize, i: usize| -> Option<&[u8]> {
        let len = rd(table + i * 8, le)? as usize;
        let off = rd(table + i * 8 + 4, le)? as usize;
        b.get(off..off.checked_add(len)?)
    };
    let mut out = HashMap::with_capacity(n.min(100_000));
    for i in 0..n.min(1_000_000) {
        let (Some(k), Some(v)) = (string(orig, i), string(trans, i)) else {
            break;
        };
        if k.is_empty() {
            continue; // the catalogue header
        }
        // "context\u{4}msgid" and "singular\0plural": keep the msgid / first form only
        let k = k.rsplit(|&c| c == 4).next().unwrap_or(k);
        let k = k.split(|&c| c == 0).next().unwrap_or(k);
        let v = v.split(|&c| c == 0).next().unwrap_or(v);
        if v.is_empty() {
            continue;
        }
        if let (Ok(k), Ok(v)) = (std::str::from_utf8(k), std::str::from_utf8(v)) {
            out.entry(k.to_string()).or_insert_with(|| v.to_string());
        }
    }
    Some(out)
}

/// Directories that hold `<locale>/LC_MESSAGES/<domain>.mo`, most specific first.
pub fn locale_dirs() -> Vec<PathBuf> {
    let mut v = vec![PathBuf::from("/usr/share/locale-langpack")];
    let data_dirs = std::env::var("XDG_DATA_DIRS")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "/usr/local/share:/usr/share".into());
    v.extend(
        data_dirs
            .split(':')
            .filter(|s| !s.is_empty())
            .map(|d| PathBuf::from(d).join("locale")),
    );
    v.push(PathBuf::from("/usr/share/locale"));
    let mut seen = std::collections::HashSet::new();
    v.retain(|d| seen.insert(d.clone()));
    v
}

fn cache() -> &'static Mutex<HashMap<PathBuf, Option<Catalog>>> {
    static C: OnceLock<Mutex<HashMap<PathBuf, Option<Catalog>>>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(HashMap::new()))
}

fn load(path: &Path) -> Option<Catalog> {
    let mut c = cache().lock().unwrap_or_else(|p| p.into_inner());
    if let Some(hit) = c.get(path) {
        return hit.clone();
    }
    let cat = std::fs::read(path).ok().and_then(|b| parse_mo(&b));
    c.insert(path.to_path_buf(), cat.clone());
    cat
}

/// Translation of `msgid` in `domain` for the first locale (in priority order) that has one.
pub fn translate(
    dirs: &[PathBuf],
    domain: &str,
    locales: &[String],
    msgid: &str,
) -> Option<String> {
    if domain.is_empty() || domain.contains('/') || msgid.is_empty() {
        return None;
    }
    for l in locales {
        for d in dirs {
            let p = d.join(l).join("LC_MESSAGES").join(format!("{domain}.mo"));
            if let Some(t) = load(&p).and_then(|c| c.get(msgid).cloned()) {
                return Some(t);
            }
        }
    }
    None
}

#[cfg(test)]
pub(crate) mod tests_support {
    /// A little-endian `.mo` with the given (msgid, msgstr) pairs (sorted, as msgfmt writes them).
    pub(crate) fn mo(pairs: &[(&str, &str)]) -> Vec<u8> {
        let mut pairs: Vec<(&str, &str)> = pairs.to_vec();
        pairs.sort();
        let n = pairs.len() as u32;
        let (orig, trans) = (28u32, 28 + 8 * n);
        let mut strings = Vec::new();
        let mut otab = Vec::new();
        let mut ttab = Vec::new();
        let base = 28 + 16 * n;
        for (k, _) in &pairs {
            otab.push((k.len() as u32, base + strings.len() as u32));
            strings.extend_from_slice(k.as_bytes());
            strings.push(0);
        }
        for (_, v) in &pairs {
            ttab.push((v.len() as u32, base + strings.len() as u32));
            strings.extend_from_slice(v.as_bytes());
            strings.push(0);
        }
        let mut b = Vec::new();
        for x in [0x9504_12de_u32, 0, n, orig, trans, 0, 0] {
            b.extend_from_slice(&x.to_le_bytes());
        }
        for (l, o) in otab.iter().chain(&ttab) {
            b.extend_from_slice(&l.to_le_bytes());
            b.extend_from_slice(&o.to_le_bytes());
        }
        b.extend_from_slice(&strings);
        b
    }
}

#[cfg(test)]
mod tests {
    use super::tests_support::mo as build_mo;
    use super::*;

    #[test]
    fn reads_a_mo_catalogue() {
        let b = build_mo(&[
            ("", "Content-Type: text/plain; charset=UTF-8\n"),
            ("Calculator", "Calculatrice"),
            ("ctx\u{4}Undo", "Annuler"),
            ("%d file\0%d files", "%d fichier\0%d fichiers"),
            ("untranslated", ""),
        ]);
        let c = parse_mo(&b).unwrap();
        assert_eq!(
            c.get("Calculator").map(String::as_str),
            Some("Calculatrice")
        );
        assert_eq!(c.get("Undo").map(String::as_str), Some("Annuler"));
        assert_eq!(c.get("%d file").map(String::as_str), Some("%d fichier"));
        assert!(!c.contains_key("untranslated") && !c.contains_key(""));
        assert!(parse_mo(b"not a catalogue").is_none());
        assert!(parse_mo(&b[..20]).is_none() || parse_mo(&b[..20]).unwrap().is_empty());
    }

    #[test]
    fn translates_through_the_locale_tree() {
        let tmp = std::env::temp_dir().join(format!("od-input-gettext-{}", std::process::id()));
        let fr = tmp.join("fr/LC_MESSAGES");
        std::fs::create_dir_all(&fr).unwrap();
        std::fs::write(
            fr.join("calc.mo"),
            build_mo(&[("Calculator", "Calculatrice")]),
        )
        .unwrap();
        let dirs = vec![tmp.join("missing"), tmp.clone()];
        let loc = |l: &[&str]| l.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(
            translate(&dirs, "calc", &loc(&["fr_FR", "fr"]), "Calculator").as_deref(),
            Some("Calculatrice")
        );
        assert_eq!(translate(&dirs, "calc", &loc(&["de"]), "Calculator"), None);
        assert_eq!(
            translate(&dirs, "../calc", &loc(&["fr"]), "Calculator"),
            None
        );
        std::fs::remove_dir_all(&tmp).unwrap();
    }
}
