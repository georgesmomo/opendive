//! Windows Start-menu shortcuts (`.lnk`) and macOS `.app` bundles as [`DesktopEntry`] values, so
//! the human-name resolution of [`super::desktop::resolve`] is shared by every OS. Pure path
//! logic only (compiled and tested everywhere); the directory roots come from the backends.
#![cfg_attr(target_os = "linux", allow(dead_code))]

use super::desktop::DesktopEntry;
use std::path::{Path, PathBuf};

/// Shortcut names that are not applications.
fn is_noise(stem: &str) -> bool {
    let l = stem.to_lowercase();
    [
        "uninstall",
        "désinstaller",
        "deinstall",
        "readme",
        "read me",
        "release notes",
        "license",
        "documentation",
        "website",
        "help",
        "manual",
    ]
    .iter()
    .any(|w| l.contains(w))
}

/// Entry for one launchable file: `ext` = "lnk" (Windows) or "app" (macOS bundle directory).
/// `id` = full path (what `launch` opens), `name` = file stem.
pub fn entry_for(path: &Path, ext: &str) -> Option<DesktopEntry> {
    if !path
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case(ext))
    {
        return None;
    }
    let stem = path.file_stem()?.to_string_lossy().trim().to_string();
    if stem.is_empty() || stem.starts_with('.') || is_noise(&stem) {
        return None;
    }
    Some(DesktopEntry {
        id: path.to_string_lossy().into_owned(),
        path: path.to_path_buf(),
        name: stem,
        ..Default::default()
    })
}

/// Walk `roots` (depth-limited) collecting `*.ext` entries; for `.app` bundles the bundle itself
/// is not descended into. Later duplicates (same lower-case name) are dropped, so put the
/// preferred root first.
pub fn scan(roots: &[PathBuf], ext: &str, max_depth: usize) -> Vec<DesktopEntry> {
    let mut out: Vec<DesktopEntry> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut stack: Vec<(PathBuf, usize)> = roots.iter().rev().map(|r| (r.clone(), 0)).collect();
    while let Some((dir, depth)) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else {
            continue;
        };
        let mut items: Vec<PathBuf> = rd.flatten().map(|e| e.path()).collect();
        items.sort();
        let mut subdirs = Vec::new();
        for p in items {
            if let Some(e) = entry_for(&p, ext) {
                if seen.insert(e.name.to_lowercase()) {
                    out.push(e);
                }
            } else if p.is_dir() && depth < max_depth {
                subdirs.push((p, depth + 1));
            }
        }
        stack.extend(subdirs.into_iter().rev());
    }
    out
}

/// Does `q` name a file rather than an app ("C:\\x.exe", "/Applications/X.app", "~/doc.pdf")?
pub fn looks_like_path(q: &str) -> bool {
    q.contains('/')
        || q.contains('\\')
        || q.starts_with('~')
        || (q.len() > 2 && q.as_bytes()[1] == b':')
}

/// Quote one argument for a Windows command line (`CommandLineToArgvW` rules).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn win_quote_arg(a: &str) -> String {
    if !a.is_empty() && !a.contains([' ', '\t', '"']) {
        return a.to_string();
    }
    let mut out = String::from("\"");
    let mut backslashes = 0;
    for c in a.chars() {
        match c {
            '\\' => backslashes += 1,
            '"' => {
                out.push_str(&"\\".repeat(backslashes * 2 + 1));
                out.push('"');
                backslashes = 0;
            }
            _ => {
                out.push_str(&"\\".repeat(backslashes));
                out.push(c);
                backslashes = 0;
            }
        }
    }
    out.push_str(&"\\".repeat(backslashes * 2));
    out.push('"');
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::apps::desktop::resolve;

    #[test]
    fn entries_from_names() {
        let e = entry_for(
            Path::new("/x/Start Menu/Programs/Mozilla Firefox.lnk"),
            "lnk",
        )
        .unwrap();
        assert_eq!(e.name, "Mozilla Firefox");
        assert!(e.id.ends_with("Mozilla Firefox.lnk"));
        assert!(entry_for(Path::new("/x/Uninstall Firefox.lnk"), "lnk").is_none());
        assert!(entry_for(Path::new("/x/notes.txt"), "lnk").is_none());
        assert!(entry_for(Path::new("/Applications/Safari.app"), "app").is_some());
        assert!(entry_for(Path::new("/Applications/Safari.APP"), "app").is_some());
    }

    #[test]
    fn resolve_shortcuts_by_human_name() {
        let entries: Vec<DesktopEntry> = [
            "/s/Mozilla Firefox.lnk",
            "/s/Google Chrome.lnk",
            "/s/Accessories/Notepad.lnk",
            "/s/Microsoft Edge.lnk",
            "/s/Visual Studio Code.lnk",
        ]
        .iter()
        .filter_map(|p| entry_for(Path::new(p), "lnk"))
        .collect();
        let r = |q: &str| resolve(&entries, q).map(|e| e.name.clone());
        assert_eq!(r("firefox").as_deref(), Some("Mozilla Firefox"));
        assert_eq!(r("Notepad").as_deref(), Some("Notepad"));
        assert_eq!(r("chrome").as_deref(), Some("Google Chrome"));
        assert_eq!(r("edge").as_deref(), Some("Microsoft Edge"));
        assert_eq!(r("visual studio").as_deref(), Some("Visual Studio Code"));
        assert_eq!(r("nonexistent"), None);
    }

    #[test]
    fn scan_dirs_depth_and_dedupe() {
        let base = std::env::temp_dir().join(format!("od-shortcuts-{}", std::process::id()));
        let a = base.join("a");
        let b = base.join("b");
        std::fs::create_dir_all(a.join("Sub/Deeper/TooDeep")).unwrap();
        std::fs::create_dir_all(b.join("Calc.app/Contents")).unwrap();
        for f in [
            "Calc.lnk",
            "Sub/Paint.lnk",
            "Sub/Deeper/Word.lnk",
            "Sub/Deeper/TooDeep/X.lnk",
        ] {
            std::fs::write(a.join(f), b"").unwrap();
        }
        std::fs::write(b.join("calc.lnk"), b"").unwrap();
        let names: Vec<String> = scan(&[a.clone(), b.clone()], "lnk", 2)
            .into_iter()
            .map(|e| e.name)
            .collect();
        assert_eq!(names, ["Calc", "Paint", "Word"]);
        let apps: Vec<String> = scan(&[b.clone()], "app", 1)
            .into_iter()
            .map(|e| e.name)
            .collect();
        assert_eq!(apps, ["Calc"]);
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn paths_and_quoting() {
        assert!(looks_like_path("C:\\Windows\\notepad.exe"));
        assert!(looks_like_path("/Applications/Safari.app"));
        assert!(looks_like_path("~/doc.pdf"));
        assert!(!looks_like_path("firefox"));
        assert!(!looks_like_path("Visual Studio Code"));
        assert_eq!(win_quote_arg("simple"), "simple");
        assert_eq!(win_quote_arg("two words"), "\"two words\"");
        assert_eq!(win_quote_arg(""), "\"\"");
        assert_eq!(win_quote_arg("say \"hi\""), "\"say \\\"hi\\\"\"");
        assert_eq!(
            win_quote_arg("C:\\dir with space\\"),
            "\"C:\\dir with space\\\\\""
        );
    }
}
