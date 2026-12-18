// Shared helpers for the examples (included with `#[path]`).
#![allow(dead_code)]
use std::path::PathBuf;

/// `OPENDIVE_MODELS_DIR` or `~/.cache/opendive/models`.
pub fn models_dir() -> PathBuf {
    if let Some(d) = std::env::var_os("OPENDIVE_MODELS_DIR") {
        return PathBuf::from(d);
    }
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    home.join(".cache/opendive/models")
}

/// `--name value` from argv.
pub fn flag(args: &[String], name: &str) -> Option<String> {
    args.iter()
        .position(|a| a == name)
        .and_then(|i| args.get(i + 1).cloned())
}

/// Positional args (skips `--flag value` pairs).
pub fn positional(args: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < args.len() {
        if args[i].starts_with("--") {
            i += 2;
        } else {
            out.push(args[i].clone());
            i += 1;
        }
    }
    out
}
