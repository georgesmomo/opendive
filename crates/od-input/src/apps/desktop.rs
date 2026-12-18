//! freedesktop.org `.desktop` entries: scan, localized names, human-name resolution, Exec parsing.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct DesktopEntry {
    /// Desktop file id, e.g. "org.gnome.TextEditor.desktop".
    pub id: String,
    pub path: PathBuf,
    /// Best localized Name for the current locale.
    pub name: String,
    /// Every Name / GenericName variant (all locales), for matching.
    pub all_names: Vec<String>,
    pub keywords: Vec<String>,
    pub exec: Option<String>,
    pub startup_wm_class: Option<String>,
    pub terminal: bool,
    pub no_display: bool,
    pub hidden: bool,
}

/// Locale candidates in priority order: "fr_FR.UTF-8@euro" → ["fr_FR@euro", "fr_FR", "fr@euro", "fr"].
pub fn locale_candidates(locale: &str) -> Vec<String> {
    let l = locale.split('.').next().unwrap_or("");
    let (base, modifier) = match locale.split_once('@') {
        Some((_, m)) => (l.split('@').next().unwrap_or(l), Some(m)),
        None => (l, None),
    };
    if base.is_empty() || base == "C" || base == "POSIX" {
        return vec![];
    }
    let lang = base.split('_').next().unwrap_or(base);
    let mut out = Vec::new();
    if let Some(m) = modifier {
        out.push(format!("{base}@{m}"));
    }
    out.push(base.to_string());
    if lang != base {
        if let Some(m) = modifier {
            out.push(format!("{lang}@{m}"));
        }
        out.push(lang.to_string());
    }
    out
}

pub fn current_locales() -> Vec<String> {
    let mut out = Vec::new();
    if let Ok(l) = std::env::var("LANGUAGE") {
        for part in l.split(':').filter(|s| !s.is_empty()) {
            out.extend(locale_candidates(part));
        }
    }
    for var in ["LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(v) = std::env::var(var) {
            if !v.is_empty() {
                out.extend(locale_candidates(&v));
                break;
            }
        }
    }
    let mut seen = std::collections::HashSet::new();
    out.retain(|x| seen.insert(x.clone()));
    out
}

/// Parse the `[Desktop Entry]` group. `None` for non-Application entries.
pub fn parse(content: &str, id: &str, path: &Path, locales: &[String]) -> Option<DesktopEntry> {
    parse_with_catalogs(content, id, path, locales, None)
}

/// [`parse`] with the directories searched for gettext catalogues (`None` = the system ones,
/// see [`super::gettext::locale_dirs`]): entries that keep their translations outside the file
/// (`X-Ubuntu-Gettext-Domain`, `X-GNOME-Gettext-Domain`) get them from there.
pub fn parse_with_catalogs(
    content: &str,
    id: &str,
    path: &Path,
    locales: &[String],
    catalog_dirs: Option<&[PathBuf]>,
) -> Option<DesktopEntry> {
    let mut in_main = false;
    let mut kv: HashMap<String, String> = HashMap::new();
    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') {
            in_main = line == "[Desktop Entry]";
            continue;
        }
        if !in_main {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            kv.entry(k.trim().to_string())
                .or_insert_with(|| unescape(v.trim()));
        }
    }
    if kv.get("Type").map(String::as_str).unwrap_or("Application") != "Application" {
        return None;
    }
    // Translations kept in a gettext catalogue (Ubuntu strips `Name[xx]` from the files it ships).
    let domain = kv
        .get("X-Ubuntu-Gettext-Domain")
        .or_else(|| kv.get("X-GNOME-Gettext-Domain"))
        .filter(|d| !d.is_empty() && !locales.is_empty());
    let system_dirs;
    let dirs: &[PathBuf] = match (domain, catalog_dirs) {
        (None, _) => &[],
        (Some(_), Some(d)) => d,
        (Some(_), None) => {
            system_dirs = super::gettext::locale_dirs();
            &system_dirs
        }
    };
    let translated = |key: &str| -> Option<String> {
        let d = domain?;
        super::gettext::translate(dirs, d, locales, kv.get(key)?)
    };
    let localized = |key: &str| -> Option<String> {
        locales
            .iter()
            .find_map(|l| kv.get(&format!("{key}[{l}]")).cloned())
            .or_else(|| translated(key))
            .or_else(|| kv.get(key).cloned())
    };
    let name = localized("Name")?;
    let mut all_names: Vec<String> = kv
        .iter()
        .filter(|(k, _)| {
            k.as_str() == "Name"
                || k.starts_with("Name[")
                || k.as_str() == "GenericName"
                || k.starts_with("GenericName[")
        })
        .map(|(_, v)| v.clone())
        .chain(translated("Name"))
        .chain(translated("GenericName"))
        .collect();
    all_names.sort();
    all_names.dedup();
    let split = |k: &str| -> Vec<String> {
        k.split(';')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .collect()
    };
    // The current locale's keywords first, then every other variant (a French user may still
    // type "calculation"): keywords only serve matching.
    let mut keywords: Vec<String> = localized("Keywords").map(|k| split(&k)).unwrap_or_default();
    let mut other: Vec<&String> = kv
        .iter()
        .filter(|(k, _)| k.as_str() == "Keywords" || k.starts_with("Keywords["))
        .map(|(_, v)| v)
        .collect();
    other.sort();
    for k in other.into_iter().flat_map(|v| split(v)) {
        if !keywords.contains(&k) {
            keywords.push(k);
        }
    }
    let b = |k: &str| kv.get(k).is_some_and(|v| v.eq_ignore_ascii_case("true"));
    Some(DesktopEntry {
        id: id.to_string(),
        path: path.to_path_buf(),
        name,
        all_names,
        keywords,
        exec: kv.get("Exec").cloned(),
        startup_wm_class: kv.get("StartupWMClass").cloned(),
        terminal: b("Terminal"),
        no_display: b("NoDisplay"),
        hidden: b("Hidden"),
    })
}

fn unescape(v: &str) -> String {
    let mut out = String::with_capacity(v.len());
    let mut it = v.chars();
    while let Some(c) = it.next() {
        if c == '\\' {
            match it.next() {
                Some('s') => out.push(' '),
                Some('n') => out.push('\n'),
                Some('t') => out.push('\t'),
                Some('r') => out.push('\r'),
                Some('\\') => out.push('\\'),
                Some(o) => {
                    out.push('\\');
                    out.push(o);
                }
                None => out.push('\\'),
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// `$XDG_DATA_HOME/applications` first, then `$XDG_DATA_DIRS/*/applications` (+ Flatpak/Snap exports).
pub fn application_dirs() -> Vec<PathBuf> {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_default();
    let data_home = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".local/share"));
    let mut dirs = vec![data_home.join("applications")];
    let data_dirs = std::env::var("XDG_DATA_DIRS")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "/usr/local/share:/usr/share".into());
    dirs.extend(
        data_dirs
            .split(':')
            .filter(|s| !s.is_empty())
            .map(|d| PathBuf::from(d).join("applications")),
    );
    dirs.push(home.join(".local/share/flatpak/exports/share/applications"));
    dirs.push(PathBuf::from("/var/lib/flatpak/exports/share/applications"));
    dirs.push(PathBuf::from("/var/lib/snapd/desktop/applications"));
    let mut seen = std::collections::HashSet::new();
    dirs.retain(|d| seen.insert(d.clone()));
    dirs
}

/// All entries (first directory wins for a given id, Hidden ones dropped).
pub fn scan_dirs(dirs: &[PathBuf], locales: &[String]) -> Vec<DesktopEntry> {
    let mut by_id: HashMap<String, Option<DesktopEntry>> = HashMap::new();
    let mut order = Vec::new();
    for d in dirs {
        let mut stack = vec![d.clone()];
        while let Some(dir) = stack.pop() {
            let Ok(rd) = std::fs::read_dir(&dir) else {
                continue;
            };
            for e in rd.flatten() {
                let p = e.path();
                if p.is_dir() {
                    stack.push(p);
                    continue;
                }
                if p.extension().and_then(|x| x.to_str()) != Some("desktop") {
                    continue;
                }
                let rel = p.strip_prefix(d).unwrap_or(&p);
                // Desktop file id: path components below the data dir joined with '-' (spec), whatever
                // the host's separator is.
                let id = rel
                    .components()
                    .map(|c| c.as_os_str().to_string_lossy())
                    .collect::<Vec<_>>()
                    .join("-");
                if by_id.contains_key(&id) {
                    continue;
                }
                let entry = std::fs::read_to_string(&p)
                    .ok()
                    .and_then(|c| parse(&c, &id, &p, locales));
                order.push(id.clone());
                by_id.insert(id, entry);
            }
        }
    }
    order
        .into_iter()
        .filter_map(|id| by_id.remove(&id).flatten())
        .filter(|e| !e.hidden)
        .collect()
}

pub fn scan() -> Vec<DesktopEntry> {
    scan_dirs(&application_dirs(), &current_locales())
}

/// Lower-case, accents folded, punctuation collapsed to single spaces.
pub fn normalize(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars().flat_map(char::to_lowercase) {
        let f = match c {
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' => "a",
            'ç' | 'ć' | 'č' => "c",
            'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ę' | 'ě' => "e",
            'ì' | 'í' | 'î' | 'ï' => "i",
            'ñ' | 'ń' | 'ň' => "n",
            'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' => "o",
            'ù' | 'ú' | 'û' | 'ü' | 'ů' => "u",
            'ý' | 'ÿ' => "y",
            'š' | 'ś' => "s",
            'ž' | 'ź' | 'ż' => "z",
            'ł' => "l",
            'ß' => "ss",
            'æ' => "ae",
            'œ' => "oe",
            c if c.is_alphanumeric() => {
                out.push(c);
                continue;
            }
            _ => " ",
        };
        out.push_str(f);
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn exec_basename(exec: &str) -> Option<String> {
    let argv = split_exec(exec);
    let mut it = argv.iter();
    let mut first = it.next()?;
    // "env VAR=1 prog", "flatpak run org.x.Y" → skip wrappers
    if first == "env" {
        first = it.find(|a| !a.contains('='))?;
    }
    if first.ends_with("flatpak") {
        return argv
            .iter()
            .rev()
            .find(|a| !a.starts_with('-') && !a.starts_with('%'))
            .map(|s| s.to_lowercase());
    }
    Some(
        Path::new(first)
            .file_name()?
            .to_string_lossy()
            .to_lowercase(),
    )
}

/// Find the entry a human means. Scores: exact id / name / exec > prefix > word > keyword.
pub fn resolve<'a>(entries: &'a [DesktopEntry], query: &str) -> Option<&'a DesktopEntry> {
    let q = normalize(query.trim_end_matches(".desktop"));
    if q.is_empty() {
        return None;
    }
    let qid = query.trim_end_matches(".desktop").to_lowercase();
    let mut best: Option<(u32, &DesktopEntry)> = None;
    for e in entries {
        let id_stem = e.id.trim_end_matches(".desktop").to_lowercase();
        let names: Vec<String> = std::iter::once(&e.name)
            .chain(&e.all_names)
            .map(|n| normalize(n))
            .collect();
        let exec = e
            .exec
            .as_deref()
            .and_then(exec_basename)
            .map(|x| normalize(&x));
        let wmclass = e.startup_wm_class.as_deref().map(normalize);
        let last_id_part = id_stem.rsplit('.').next().unwrap_or(&id_stem).to_string();
        let mut score = if id_stem == qid {
            100
        } else if normalize(&e.name) == q {
            95
        } else if names.iter().any(|n| *n == q) {
            90
        } else if exec.as_deref() == Some(q.as_str()) || wmclass.as_deref() == Some(q.as_str()) {
            85
        } else if normalize(&last_id_part) == q {
            80
        } else if names.iter().any(|n| n.starts_with(&q)) {
            60
        } else if names.iter().any(|n| n.split(' ').any(|w| w == q)) {
            50
        } else if q.len() >= 3 && names.iter().any(|n| n.contains(&q)) {
            40
        } else if e.keywords.iter().any(|k| normalize(k) == q) {
            30
        } else {
            0
        };
        if score == 0 {
            continue;
        }
        if !e.no_display {
            score += 5; // prefer entries meant to be shown
        }
        if best.is_none_or(|(s, _)| score > s) {
            best = Some((score, e));
        }
    }
    best.map(|(_, e)| e)
}

/// Split an Exec value with the spec's quoting rules.
pub fn split_exec(exec: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_q = false;
    let mut has = false;
    let mut it = exec.chars().peekable();
    while let Some(c) = it.next() {
        match c {
            '"' => {
                in_q = !in_q;
                has = true;
            }
            '\\' if in_q => {
                if let Some(n) = it.next() {
                    cur.push(n);
                }
            }
            c if c.is_whitespace() && !in_q => {
                if has || !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                    has = false;
                }
            }
            c => cur.push(c),
        }
    }
    if has || !cur.is_empty() {
        out.push(cur);
    }
    out
}

/// argv for launching `exec` with user `args` (field codes expanded per the spec).
pub fn exec_argv(exec: &str, args: &[String], entry: Option<&DesktopEntry>) -> Vec<String> {
    let mut out = Vec::new();
    let mut used_args = false;
    for tok in split_exec(exec) {
        match tok.as_str() {
            "%f" | "%u" => {
                if let Some(a) = args.first() {
                    out.push(a.clone());
                }
                used_args = true;
            }
            "%F" | "%U" => {
                out.extend(args.iter().cloned());
                used_args = true;
            }
            "%i" | "%c" | "%k" | "%d" | "%D" | "%n" | "%N" | "%v" | "%m" => {
                if tok == "%c" {
                    if let Some(e) = entry {
                        out.push(e.name.clone());
                    }
                } else if tok == "%k" {
                    if let Some(e) = entry {
                        out.push(e.path.to_string_lossy().into_owned());
                    }
                }
            }
            _ => out.push(tok.replace("%%", "%")),
        }
    }
    if !used_args {
        out.extend(args.iter().cloned());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const EDITOR: &str = "[Desktop Entry]
Name=Text Editor
Name[fr]=Éditeur de texte
Name[de]=Texteditor
GenericName=Text Editor
Comment=Edit text files
Keywords=text;plaintext;write;
Keywords[fr]=texte;écrire;
Exec=gnome-text-editor %U
Terminal=false
Type=Application
StartupWMClass=gnome-text-editor

[Desktop Action new-window]
Name=New Window
Exec=gnome-text-editor --new-window
";
    const FIREFOX: &str = "[Desktop Entry]\nName=Firefox Web Browser\nName[fr]=Navigateur Web Firefox\nGenericName=Web Browser\nExec=env MOZ_X=1 /usr/lib/firefox/firefox %u\nType=Application\n";
    const HIDDEN: &str = "[Desktop Entry]\nName=Gone\nExec=gone\nType=Application\nHidden=true\n";
    const NODISPLAY: &str =
        "[Desktop Entry]\nName=Text Editor\nExec=other-editor\nType=Application\nNoDisplay=true\n";
    const LINK: &str = "[Desktop Entry]\nName=Docs\nType=Link\nURL=https://x\n";
    const XTERM: &str = "[Desktop Entry]\nName=XTerm\nGenericName=Terminal\nExec=xterm\nTerminal=false\nType=Application\n";

    fn entries(loc: &[&str]) -> Vec<DesktopEntry> {
        let l: Vec<String> = loc.iter().map(|s| s.to_string()).collect();
        let p = Path::new("/x");
        [
            ("org.gnome.TextEditor.desktop", EDITOR),
            ("firefox.desktop", FIREFOX),
            ("gone.desktop", HIDDEN),
            ("other.desktop", NODISPLAY),
            ("docs.desktop", LINK),
            ("xterm.desktop", XTERM),
        ]
        .iter()
        .filter_map(|(id, c)| parse(c, id, p, &l))
        .filter(|e| !e.hidden)
        .collect()
    }

    #[test]
    fn locales() {
        assert_eq!(locale_candidates("fr_FR.UTF-8"), vec!["fr_FR", "fr"]);
        assert_eq!(
            locale_candidates("sr_RS@latin"),
            vec!["sr_RS@latin", "sr_RS", "sr@latin", "sr"]
        );
        assert_eq!(locale_candidates("de"), vec!["de"]);
        assert!(locale_candidates("C.UTF-8").is_empty());
    }

    #[test]
    fn parse_localized() {
        let fr = entries(&["fr_FR", "fr"]);
        let ed = fr
            .iter()
            .find(|e| e.id == "org.gnome.TextEditor.desktop")
            .unwrap();
        assert_eq!(ed.name, "Éditeur de texte");
        // the current locale's keywords first, then the other variants (matching only)
        assert_eq!(
            ed.keywords,
            vec!["texte", "écrire", "text", "plaintext", "write"]
        );
        assert_eq!(ed.exec.as_deref(), Some("gnome-text-editor %U"));
        assert!(!ed.terminal);
        let en = entries(&[]);
        assert_eq!(
            en.iter()
                .find(|e| e.id.starts_with("org.gnome"))
                .unwrap()
                .name,
            "Text Editor"
        );
        // Link entries and hidden entries are dropped; Desktop Action groups ignored
        assert!(
            en.iter()
                .all(|e| e.id != "docs.desktop" && e.id != "gone.desktop")
        );
    }

    #[test]
    fn resolve_human_names() {
        let fr = entries(&["fr_FR", "fr"]);
        let r = |q: &str| resolve(&fr, q).map(|e| e.id.as_str());
        assert_eq!(r("Text Editor"), Some("org.gnome.TextEditor.desktop")); // visible beats NoDisplay
        assert_eq!(r("éditeur de texte"), Some("org.gnome.TextEditor.desktop"));
        assert_eq!(r("Editeur de texte"), Some("org.gnome.TextEditor.desktop")); // accent-insensitive
        assert_eq!(r("texteditor"), Some("org.gnome.TextEditor.desktop")); // last id part / de name
        assert_eq!(r("gnome-text-editor"), Some("org.gnome.TextEditor.desktop")); // exec
        assert_eq!(r("firefox"), Some("firefox.desktop"));
        assert_eq!(r("Firefox"), Some("firefox.desktop"));
        assert_eq!(r("navigateur"), Some("firefox.desktop"));
        assert_eq!(r("web browser"), Some("firefox.desktop"));
        assert_eq!(r("firefox.desktop"), Some("firefox.desktop"));
        assert_eq!(r("xterm"), Some("xterm.desktop"));
        assert_eq!(r("terminal"), Some("xterm.desktop"));
        assert_eq!(r("écrire"), Some("org.gnome.TextEditor.desktop")); // keyword
        assert_eq!(r("Gone"), None);
        assert_eq!(r("libreoffice"), None);
        assert_eq!(r(""), None);
    }

    /// Ubuntu's gnome-calculator entry: no `Name[fr]`, translations in a gettext catalogue.
    const CALCULATOR: &str = "[Desktop Entry]\nName=Calculator\nComment=Perform arithmetic\nKeywords=calculation;arithmetic;scientific;financial;\nExec=gnome-calculator\nType=Application\nX-Ubuntu-Gettext-Domain=gnome-calculator\n";
    const LO_CALC: &str = "[Desktop Entry]\nName=LibreOffice Calc\nGenericName=Spreadsheet\nGenericName[fr]=Classeur\nExec=libreoffice --calc %U\nType=Application\n";

    #[test]
    fn names_from_gettext_catalogues() {
        let tmp = std::env::temp_dir().join(format!("od-input-desktop-mo-{}", std::process::id()));
        let fr = tmp.join("fr/LC_MESSAGES");
        std::fs::create_dir_all(&fr).unwrap();
        std::fs::write(
            fr.join("gnome-calculator.mo"),
            super::super::gettext::tests_support::mo(&[
                ("Calculator", "Calculatrice"),
                (
                    "calculation;arithmetic;scientific;financial;",
                    "calcul;arithmétique;scientifique;financier;",
                ),
            ]),
        )
        .unwrap();
        let dirs = vec![tmp.clone()];
        let p = Path::new("/x");
        let fr_loc = vec!["fr_FR".to_string(), "fr".to_string()];
        let mk = |loc: &[String]| -> Vec<DesktopEntry> {
            [
                ("org.gnome.Calculator.desktop", CALCULATOR),
                ("libreoffice-calc.desktop", LO_CALC),
                ("org.gnome.TextEditor.desktop", EDITOR),
            ]
            .iter()
            .filter_map(|(id, c)| parse_with_catalogs(c, id, p, loc, Some(&dirs)))
            .collect()
        };
        let fr_entries = mk(&fr_loc);
        let calc = &fr_entries[0];
        assert_eq!(calc.name, "Calculatrice");
        assert!(calc.all_names.contains(&"Calculator".to_string()));
        let r = |q: &str| resolve(&fr_entries, q).map(|e| e.id.as_str());
        for q in [
            "Calculatrice",
            "calculatrice",
            "CALCULATRICE",
            "Calculator",
            "calculator",
        ] {
            assert_eq!(r(q), Some("org.gnome.Calculator.desktop"), "{q}");
        }
        assert_eq!(r("arithmétique"), Some("org.gnome.Calculator.desktop")); // translated keyword
        assert_eq!(r("arithmetique"), Some("org.gnome.Calculator.desktop")); // accents folded
        assert_eq!(r("arithmetic"), Some("org.gnome.Calculator.desktop")); // original keyword
        assert_eq!(r("classeur"), Some("libreoffice-calc.desktop")); // GenericName[fr]
        assert_eq!(r("LibreOffice Calc"), Some("libreoffice-calc.desktop")); // exact name unchanged
        assert_eq!(r("Éditeur de texte"), Some("org.gnome.TextEditor.desktop"));
        // An English session keeps the English name and never reads the catalogue.
        let en = mk(&[]);
        assert_eq!(en[0].name, "Calculator");
        assert!(!en[0].all_names.contains(&"Calculatrice".to_string()));
        std::fs::remove_dir_all(&tmp).unwrap();
    }

    #[test]
    fn exec_parsing() {
        assert_eq!(
            split_exec(r#"foo "a b" c\ d"#),
            vec!["foo", "a b", r"c\", "d"]
        );
        assert_eq!(
            split_exec(r#"sh -c "echo \"hi\"""#),
            vec!["sh", "-c", r#"echo "hi""#]
        );
        let a = |e: &str, args: &[&str]| {
            exec_argv(
                e,
                &args.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
                None,
            )
        };
        assert_eq!(
            a("gnome-text-editor %U", &["/tmp/a", "/tmp/b"]),
            vec!["gnome-text-editor", "/tmp/a", "/tmp/b"]
        );
        assert_eq!(
            a("firefox %u", &["https://x", "y"]),
            vec!["firefox", "https://x"]
        );
        assert_eq!(a("xterm", &["-e", "top"]), vec!["xterm", "-e", "top"]);
        assert_eq!(a("app --icon %i %F", &[]), vec!["app", "--icon"]);
        assert_eq!(a("printf 100%%", &[]), vec!["printf", "100%"]);
        assert_eq!(
            exec_basename("env MOZ_X=1 /usr/lib/firefox/firefox %u").as_deref(),
            Some("firefox")
        );
        assert_eq!(
            exec_basename("/usr/bin/flatpak run --branch=stable org.gimp.GIMP %U").as_deref(),
            Some("org.gimp.gimp")
        );
    }

    #[test]
    fn normalize_text() {
        assert_eq!(normalize("  Éditeur  de—Texte! "), "editeur de texte");
        assert_eq!(normalize("Straße"), "strasse");
    }

    #[test]
    fn scan_tree_first_dir_wins() {
        let tmp = std::env::temp_dir().join(format!("od-input-desktop-{}", std::process::id()));
        let (a, b) = (tmp.join("a"), tmp.join("b"));
        std::fs::create_dir_all(a.join("kde")).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        std::fs::write(a.join("xterm.desktop"), XTERM.replace("XTerm", "My XTerm")).unwrap();
        std::fs::write(b.join("xterm.desktop"), XTERM).unwrap();
        std::fs::write(
            a.join("kde/konsole.desktop"),
            "[Desktop Entry]\nName=Konsole\nExec=konsole\nType=Application\n",
        )
        .unwrap();
        std::fs::write(b.join("gone.desktop"), HIDDEN).unwrap();
        let v = scan_dirs(&[a.clone(), b.clone()], &[]);
        let mut ids: Vec<_> = v.iter().map(|e| (e.id.clone(), e.name.clone())).collect();
        ids.sort();
        assert_eq!(
            ids,
            vec![
                ("kde-konsole.desktop".into(), "Konsole".into()),
                ("xterm.desktop".to_string(), "My XTerm".to_string())
            ]
        );
        std::fs::remove_dir_all(&tmp).unwrap();
    }
}
