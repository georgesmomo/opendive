//! GNOME custom keyboard shortcut that runs `opendive --toggle` (Settings > Keyboard > Custom
//! Shortcuts). On GNOME Wayland, OpenDive's own key grabs only fire while an XWayland window has
//! the focus; a custom keybinding is handled by gnome-settings-daemon and works everywhere.
//!
//! Written with the `gsettings` CLI (`org.gnome.settings-daemon.plugins.media-keys
//! custom-keybindings` + the relocatable `…custom-keybinding:<path>` schema), under our own path
//! `…/custom-keybindings/opendive-toggle/`, so installing is idempotent and removing only touches
//! our entry. Only on explicit user action (the UI calls `system_gnome_shortcut`).
//! Push-to-talk cannot be bound this way: GNOME custom shortcuts only report the key press.
//! Honours `GSETTINGS_BACKEND` (tests use `keyfile` with an isolated `XDG_CONFIG_HOME`).

use crate::error::{CmdError, CmdResult, blocking};
use serde::Serialize;
use std::process::Command;

const SCHEMA: &str = "org.gnome.settings-daemon.plugins.media-keys";
const KEY: &str = "custom-keybindings";
const ENTRY_SCHEMA: &str = "org.gnome.settings-daemon.plugins.media-keys.custom-keybinding";
pub const TOGGLE_PATH: &str =
    "/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/opendive-toggle/";

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GnomeShortcutStatus {
    pub installed: bool,
    /// GNOME spelling, e.g. `<Control>space`.
    pub binding: Option<String>,
    pub command: Option<String>,
}

fn gsettings(args: &[&str]) -> CmdResult<String> {
    let out = Command::new("gsettings")
        .args(args)
        .output()
        .map_err(|e| CmdError::unsupported(format!("gsettings not available: {e}")))?;
    if !out.status.success() {
        return Err(CmdError::internal(format!(
            "gsettings {}: {}",
            args.join(" "),
            String::from_utf8_lossy(&out.stderr).trim()
        )));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// Parse a GVariant string array as printed by gsettings (`@as []`, `['/a/', '/b/']`).
pub fn parse_list(s: &str) -> Vec<String> {
    let s = s.trim().trim_start_matches("@as").trim();
    let inner = s.trim_start_matches('[').trim_end_matches(']');
    inner
        .split(',')
        .map(|p| p.trim().trim_matches('\'').trim_matches('"').to_string())
        .filter(|p| !p.is_empty())
        .collect()
}

pub fn format_list(items: &[String]) -> String {
    let parts: Vec<String> = items.iter().map(|p| format!("'{p}'")).collect();
    format!("[{}]", parts.join(", "))
}

/// GVariant string literal.
fn quote(s: &str) -> String {
    format!("'{}'", s.replace('\\', "\\\\").replace('\'', "\\'"))
}

/// `Ctrl+Shift+Space` → `<Control><Shift>space`.
pub fn to_gnome_binding(accel: &str) -> String {
    let norm = crate::shortcuts::normalize_accelerator(accel);
    let mut mods = String::new();
    let mut key = String::new();
    for p in norm.split('+') {
        match p.to_ascii_lowercase().as_str() {
            "ctrl" | "control" | "cmdorctrl" | "commandorcontrol" => mods.push_str("<Control>"),
            "shift" => mods.push_str("<Shift>"),
            "alt" | "option" => mods.push_str("<Alt>"),
            "super" | "meta" | "cmd" | "command" => mods.push_str("<Super>"),
            "space" => key = "space".into(),
            "escape" => key = "Escape".into(),
            "enter" | "return" => key = "Return".into(),
            "tab" => key = "Tab".into(),
            k if k.starts_with("key") && k.len() == 4 => key = k[3..].to_string(),
            k if k.starts_with("digit") && k.len() == 6 => key = k[5..].to_string(),
            k if k.starts_with('f') && k[1..].parse::<u8>().is_ok() => key = k.to_ascii_uppercase(),
            k if k.len() == 1 => key = k.to_string(),
            _ => key = p.to_string(),
        }
    }
    format!("{mods}{key}")
}

/// Command line of this executable: the launcher written by `install.sh` (`$OPENDIVE_LAUNCHER`,
/// which also works when the AppImage runs unpacked without FUSE), else `$APPIMAGE` when running
/// from an AppImage, else the binary itself.
fn self_command(flag: &str) -> String {
    let exe = std::env::var("OPENDIVE_LAUNCHER")
        .ok()
        .filter(|s| !s.is_empty() && std::path::Path::new(s).is_absolute())
        .or_else(|| std::env::var("APPIMAGE").ok())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            std::env::current_exe()
                .ok()
                .map(|p| p.to_string_lossy().into_owned())
        })
        .unwrap_or_else(|| "opendive".into());
    if exe.contains(' ') {
        format!("\"{exe}\" {flag}")
    } else {
        format!("{exe} {flag}")
    }
}

fn entry(path: &str) -> String {
    format!("{ENTRY_SCHEMA}:{path}")
}

pub fn status() -> CmdResult<GnomeShortcutStatus> {
    let list = parse_list(&gsettings(&["get", SCHEMA, KEY])?);
    if !list.iter().any(|p| p == TOGGLE_PATH) {
        return Ok(GnomeShortcutStatus {
            installed: false,
            binding: None,
            command: None,
        });
    }
    let e = entry(TOGGLE_PATH);
    let get = |k: &str| {
        gsettings(&["get", &e, k])
            .ok()
            .map(|v| v.trim_matches('\'').to_string())
    };
    Ok(GnomeShortcutStatus {
        installed: true,
        binding: get("binding"),
        command: get("command"),
    })
}

pub fn install(accelerator: &str) -> CmdResult<GnomeShortcutStatus> {
    let e = entry(TOGGLE_PATH);
    gsettings(&["set", &e, "name", &quote("OpenDive: show/hide the panel")])?;
    gsettings(&["set", &e, "command", &quote(&self_command("--toggle"))])?;
    gsettings(&["set", &e, "binding", &quote(&to_gnome_binding(accelerator))])?;
    let mut list = parse_list(&gsettings(&["get", SCHEMA, KEY])?);
    if !list.iter().any(|p| p == TOGGLE_PATH) {
        list.push(TOGGLE_PATH.into());
        gsettings(&["set", SCHEMA, KEY, &format_list(&list)])?;
    }
    status()
}

pub fn remove() -> CmdResult<GnomeShortcutStatus> {
    let mut list = parse_list(&gsettings(&["get", SCHEMA, KEY])?);
    let before = list.len();
    list.retain(|p| p != TOGGLE_PATH);
    if list.len() != before {
        gsettings(&["set", SCHEMA, KEY, &format_list(&list)])?;
    }
    let e = entry(TOGGLE_PATH);
    for k in ["name", "command", "binding"] {
        let _ = gsettings(&["reset", &e, k]);
    }
    status()
}

/// `action`: `"status"` | `"install"` | `"remove"`. `accelerator` (install): Tauri spelling
/// (`Ctrl+Space`); default = the panel toggle shortcut currently registered by the UI, else
/// `Ctrl+Space`. Writes the user's GNOME settings: call only on explicit user action.
#[tauri::command]
pub async fn system_gnome_shortcut<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    action: String,
    accelerator: Option<String>,
) -> CmdResult<GnomeShortcutStatus> {
    let accel = accelerator
        .or_else(|| crate::shortcuts::requested_accelerator(&app, "togglePanel"))
        .unwrap_or_else(|| "Ctrl+Space".into());
    blocking(move || match action.as_str() {
        "status" => status(),
        "install" => install(&accel),
        "remove" => remove(),
        o => Err(CmdError::invalid(format!(
            "unknown action {o:?} (status|install|remove)"
        ))),
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_round_trip() {
        assert!(parse_list("@as []").is_empty());
        let l = parse_list("['/a/', '/b/']");
        assert_eq!(l, vec!["/a/".to_string(), "/b/".to_string()]);
        assert_eq!(format_list(&l), "['/a/', '/b/']");
    }

    #[test]
    fn bindings_use_gnome_spelling() {
        assert_eq!(to_gnome_binding("Ctrl+Space"), "<Control>space");
        assert_eq!(to_gnome_binding("Ctrl+Shift+KeyK"), "<Control><Shift>k");
        assert_eq!(to_gnome_binding("Super+F5"), "<Super>F5");
    }

    /// Install/remove against an isolated keyfile GSettings backend (never the user's dconf).
    /// Opt-in: `OPENDIVE_TEST_GSETTINGS=1 cargo test -p opendive gnome_keys`.
    #[test]
    fn install_remove_in_isolated_keyfile_backend() {
        if std::env::var("OPENDIVE_TEST_GSETTINGS").as_deref() != Ok("1") {
            return;
        }
        assert_eq!(
            std::env::var("GSETTINGS_BACKEND").as_deref(),
            Ok("keyfile"),
            "refusing to touch real settings: run with GSETTINGS_BACKEND=keyfile and a temp XDG_CONFIG_HOME"
        );
        let cfg = std::env::var("XDG_CONFIG_HOME").expect("isolated XDG_CONFIG_HOME");
        assert!(
            cfg.starts_with("/tmp"),
            "XDG_CONFIG_HOME must be a temp dir"
        );
        gsettings(&[
            "set",
            SCHEMA,
            KEY,
            "['/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/custom0/']",
        ])
        .unwrap();
        let s = install("Ctrl+Alt+O").unwrap();
        assert!(s.installed);
        assert_eq!(s.binding.as_deref(), Some("<Control><Alt>o"));
        assert!(s.command.unwrap().ends_with(" --toggle"));
        install("Ctrl+Alt+O").unwrap(); // idempotent
        let l = parse_list(&gsettings(&["get", SCHEMA, KEY]).unwrap());
        assert_eq!(l.len(), 2);
        let s = remove().unwrap();
        assert!(!s.installed);
        let l = parse_list(&gsettings(&["get", SCHEMA, KEY]).unwrap());
        assert_eq!(
            l,
            vec![
                "/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/custom0/"
                    .to_string()
            ]
        );
    }
}
