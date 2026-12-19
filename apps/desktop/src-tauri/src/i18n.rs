//! Native-side strings (tray menu, launcher) and the interface language, from the same files as the
//! web UI: the registry `packages/core/src/i18n/languages.json` and each
//! `apps/desktop/src/locales/<code>/common.json`, embedded at build time (`build.rs`). English is the
//! fallback of any missing string. Adding a language needs no change here.

use std::collections::HashMap;
use std::sync::OnceLock;

include!(concat!(env!("OUT_DIR"), "/locales.rs"));

/// One registry entry (only what the native side needs).
#[derive(Debug, Clone)]
pub struct Language {
    pub code: &'static str,
    pub complete: bool,
    pub pseudo: bool,
}

struct Tables {
    languages: Vec<Language>,
    /// lang → "tray.hide" → text
    strings: HashMap<&'static str, HashMap<String, &'static str>>,
}

fn leak(s: &str) -> &'static str {
    Box::leak(s.to_owned().into_boxed_str())
}

fn flatten(prefix: &str, v: &serde_json::Value, out: &mut HashMap<String, &'static str>) {
    match v {
        serde_json::Value::Object(m) => {
            for (k, v) in m {
                let key = if prefix.is_empty() {
                    k.clone()
                } else {
                    format!("{prefix}.{k}")
                };
                flatten(&key, v, out);
            }
        }
        serde_json::Value::String(s) if !s.trim().is_empty() => {
            out.insert(prefix.to_owned(), leak(s));
        }
        _ => {}
    }
}

fn tables() -> &'static Tables {
    static T: OnceLock<Tables> = OnceLock::new();
    T.get_or_init(|| {
        let reg: serde_json::Value = serde_json::from_str(LANGUAGE_REGISTRY).unwrap_or_default();
        let languages = reg["languages"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(|l| {
                        Some(Language {
                            code: leak(l["code"].as_str()?),
                            complete: l["complete"].as_bool().unwrap_or(false),
                            pseudo: l["pseudo"].as_bool().unwrap_or(false),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        let mut strings = HashMap::new();
        for (lang, json) in COMMON_LOCALES {
            let mut m = HashMap::new();
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(json) {
                flatten("", &v, &mut m);
            }
            strings.insert(*lang, m);
        }
        Tables { languages, strings }
    })
}

/// The registered languages, in registry order.
pub fn languages() -> &'static [Language] {
    &tables().languages
}

/// The registry spelling of a code ("pt_br" → "pt-BR"), or None when it is not registered.
pub fn canonical(code: &str) -> Option<&'static str> {
    let c = code.trim().replace('_', "-").to_ascii_lowercase();
    languages()
        .iter()
        .find(|l| l.code.to_ascii_lowercase() == c)
        .map(|l| l.code)
}

/// A string of `common.json` ("tray.hide") in `lang`, English when that language does not have it.
pub fn text(lang: &str, key: &str) -> &'static str {
    let t = tables();
    t.strings
        .get(lang)
        .and_then(|m| m.get(key))
        .or_else(|| t.strings.get("en").and_then(|m| m.get(key)))
        .copied()
        .unwrap_or("")
}

/// The translations of a `common.json` key in every shipped language (translation marked
/// complete) that has one, English excluded (registry order): the localized lines of the launcher
/// file. A language still held back (`complete: false`) does not appear in the desktop's menus.
pub fn translations(key: &str) -> Vec<(&'static str, &'static str)> {
    let t = tables();
    languages()
        .iter()
        .filter(|l| l.code != "en" && !l.pseudo && l.complete)
        .filter_map(|l| {
            t.strings
                .get(l.code)
                .and_then(|m| m.get(key))
                .map(|s| (l.code, *s))
        })
        .collect()
}

/// The registered language (translation complete, not a pseudo-locale) matching a desktop locale
/// variable ("fr_FR.UTF-8", "pt_PT", "zh_TW"…): exact tag, else the same base language; Chinese in
/// Traditional characters never maps to Simplified.
pub fn match_locale(locale: &str) -> Option<&'static str> {
    let tag = locale
        .split(['.', '@'])
        .next()
        .unwrap_or("")
        .replace('_', "-")
        .to_ascii_lowercase();
    if tag.is_empty() || tag == "c" || tag == "posix" {
        return None;
    }
    let mut parts = tag.split('-');
    let base = parts.next().unwrap_or("");
    let rest: Vec<&str> = parts.collect();
    let pool: Vec<&Language> = languages()
        .iter()
        .filter(|l| l.complete && !l.pseudo)
        .collect();
    if let Some(l) = pool.iter().find(|l| l.code.to_ascii_lowercase() == tag) {
        return Some(l.code);
    }
    if base == "zh" && rest.iter().any(|p| ["hant", "tw", "hk", "mo"].contains(p)) {
        return None;
    }
    pool.iter()
        .find(|l| l.code.to_ascii_lowercase().split('-').next() == Some(base))
        .map(|l| l.code)
}

/// A desktop-entry locale suffix for a registry code ("pt-BR" → "pt_BR").
pub fn desktop_locale(code: &str) -> String {
    code.replace('-', "_")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_and_strings_are_embedded() {
        assert!(languages().iter().any(|l| l.code == "en" && l.complete));
        assert!(languages().iter().any(|l| l.code == "ar"));
        assert_eq!(canonical("pt_br"), Some("pt-BR"));
        assert_eq!(canonical("xx"), None);
        assert_eq!(text("en", "tray.hide"), "Hide");
        assert_eq!(text("fr", "tray.settings"), "Réglages…");
        // a language without the string: English
        assert_eq!(text("zz", "tray.quit"), "Quit OpenDive");
        // every embedded language has every tray label or falls back to English (never empty)
        for (lang, _) in COMMON_LOCALES {
            for k in [
                "hide",
                "show",
                "alwaysOnTop",
                "mode",
                "act",
                "guide",
                "ask",
                "pause",
                "resume",
                "stop",
                "settings",
                "quit",
            ] {
                assert!(
                    !text(lang, &format!("tray.{k}")).is_empty(),
                    "{lang} tray.{k}"
                );
            }
        }
        assert_eq!(text("en", "tray.nope"), "");
    }

    #[test]
    fn desktop_locales_map_to_registered_languages() {
        assert_eq!(match_locale("fr_FR.UTF-8"), Some("fr"));
        assert_eq!(match_locale("fr_CA"), Some("fr"));
        assert_eq!(match_locale("en_GB.UTF-8"), Some("en"));
        assert_eq!(match_locale("C.UTF-8"), None);
        assert_eq!(match_locale("zh_TW.UTF-8"), None);
        // incomplete translations are not picked for "follow the system"
        for l in languages().iter().filter(|l| !l.complete) {
            let loc = format!("{}.UTF-8", desktop_locale(l.code));
            assert_ne!(match_locale(&loc), Some(l.code), "{loc}");
        }
        assert_eq!(desktop_locale("pt-BR"), "pt_BR");
    }
}
