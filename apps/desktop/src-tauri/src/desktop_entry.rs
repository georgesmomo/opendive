//! Launcher integration for the AppImage (Linux).
//!
//! GNOME (and every freedesktop shell) shows the dock icon, the name and the Alt-Tab entry of a
//! window by matching its class (`opendive`, see `platform_env::APP_ID`) to an installed
//! `.desktop` file. The `.deb` ships `opendive.desktop`; an AppImage is just a file and ships
//! nothing the shell can see, so on start it installs a user-level launcher
//! (`$XDG_DATA_HOME/applications/opendive.desktop`, `Exec=` the AppImage itself) and the icons
//! (`$XDG_DATA_HOME/icons/hicolor/<n>x<n>/apps/opendive.png`). Idempotent; rewritten when the
//! AppImage moves; never overwrites a launcher it did not write; opt out with
//! `OPENDIVE_NO_DESKTOP_INTEGRATION=1`. `scripts/run-debug.sh` does the same for the dev build.

use std::path::{Path, PathBuf};

/// Marker line of the launchers written by this module (the dev script writes `=dev`).
pub const MARKER: &str = "X-OpenDive-Managed=appimage";

/// Launcher and icon name (`Icon=`, file stems).
const ID: &str = "opendive";

/// (size, PNG) pairs installed into the hicolor theme.
const ICONS: &[(u32, &[u8])] = &[
    (32, include_bytes!("../icons/32x32.png")),
    (48, include_bytes!("../icons/48x48.png")),
    (64, include_bytes!("../icons/64x64.png")),
    (128, include_bytes!("../icons/128x128.png")),
    (256, include_bytes!("../icons/128x128@2x.png")),
    (512, include_bytes!("../icons/icon.png")),
];

/// Quote one argument of an `Exec=` line (Desktop Entry spec: double quotes, with `"`, `` ` ``,
/// `$` and `\` backslash-escaped, and every backslash doubled again by the key-value parser).
pub fn quote_exec(arg: &str) -> String {
    let needs_quotes =
        arg.is_empty() || arg.chars().any(|c| " \t\n\"'\\><~|&;$*?#()`%".contains(c));
    if !needs_quotes {
        return arg.to_string();
    }
    let mut out = String::from("\"");
    for c in arg.chars() {
        match c {
            '"' | '`' | '$' => {
                out.push_str("\\\\");
                out.push(c);
            }
            '\\' => out.push_str("\\\\\\\\"),
            '%' => out.push_str("%%"),
            _ => out.push(c),
        }
    }
    out.push('"');
    out
}

/// The launcher file for `exec` (already quoted, e.g. the AppImage path).
/// The texts come from the `launcher` object of `src/locales/<lang>/common.json`: English as the
/// plain key, every other language that has the text as `Key[xx_YY]=` (`crate::i18n`).
pub fn desktop_file(exec: &str) -> String {
    let line = |name: &str, key: &str| {
        let mut s = format!("{name}={}\n", crate::i18n::text("en", key));
        for (lang, v) in crate::i18n::translations(key) {
            s.push_str(&format!(
                "{name}[{}]={v}\n",
                crate::i18n::desktop_locale(lang)
            ));
        }
        s
    };
    format!(
        "[Desktop Entry]\n\
Type=Application\n\
Name=OpenDive\n\
{generic}{comment}Exec={exec}\n\
Icon={ID}\n\
Terminal=false\n\
Categories=Office;\n\
{keywords}StartupWMClass={ID}\n\
Actions=toggle;settings;stop;\n\
{MARKER}\n\
\n\
[Desktop Action toggle]\n\
{toggle}Exec={exec} --toggle\n\
\n\
[Desktop Action settings]\n\
{settings}Exec={exec} --settings\n\
\n\
[Desktop Action stop]\n\
{stop}Exec={exec} --stop\n",
        generic = line("GenericName", "launcher.genericName"),
        comment = line("Comment", "launcher.comment"),
        keywords = line("Keywords", "launcher.keywords"),
        toggle = line("Name", "launcher.actionToggle"),
        settings = line("Name", "launcher.actionSettings"),
        stop = line("Name", "launcher.actionStop"),
    )
}

fn write_if_changed(path: &Path, bytes: &[u8]) -> std::io::Result<bool> {
    if std::fs::read(path).is_ok_and(|cur| cur == bytes) {
        return Ok(false);
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    // Write next to the target then rename: the shell never reads a half-written launcher.
    let tmp = path.with_extension("tmp-opendive");
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(&tmp, path)?;
    Ok(true)
}

/// Install the launcher + icons for `appimage` under `data_home` (`~/.local/share`).
/// Returns `Ok(true)` when something was written.
pub fn integrate(data_home: &Path, appimage: &Path) -> std::io::Result<bool> {
    let desktop = data_home.join("applications").join(format!("{ID}.desktop"));
    if let Ok(existing) = std::fs::read_to_string(&desktop)
        && !existing.contains(MARKER)
    {
        // A launcher somebody else wrote (dev script, the user): leave it alone.
        log::debug!(
            "desktop integration: {} is not ours, skipped",
            desktop.display()
        );
        return Ok(false);
    }
    let exec = quote_exec(&appimage.to_string_lossy());
    let mut changed = write_if_changed(&desktop, desktop_file(&exec).as_bytes())?;
    for (size, png) in ICONS {
        let p = data_home
            .join("icons/hicolor")
            .join(format!("{size}x{size}/apps/{ID}.png"));
        changed |= write_if_changed(&p, png)?;
    }
    Ok(changed)
}

fn data_home() -> Option<PathBuf> {
    std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share")))
}

/// Called once at startup (any thread). No-op unless running from an AppImage.
pub fn integrate_appimage_at_startup() {
    if std::env::var_os("OPENDIVE_NO_DESKTOP_INTEGRATION").is_some() {
        return;
    }
    let Some(appimage) = std::env::var_os("APPIMAGE").map(PathBuf::from) else {
        return;
    };
    if !appimage.is_absolute() || !appimage.is_file() {
        return;
    }
    let Some(data) = data_home() else { return };
    match integrate(&data, &appimage) {
        Ok(true) => log::info!(
            "desktop integration: launcher and icons installed under {}",
            data.display()
        ),
        Ok(false) => {}
        Err(e) => log::warn!("desktop integration failed: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exec_quoting_follows_the_desktop_entry_spec() {
        assert_eq!(
            quote_exec("/opt/OpenDive.AppImage"),
            "/opt/OpenDive.AppImage"
        );
        assert_eq!(
            quote_exec("/home/a b/x.AppImage"),
            "\"/home/a b/x.AppImage\""
        );
        assert_eq!(quote_exec("/tmp/we\"ird$"), "\"/tmp/we\\\\\"ird\\\\$\"");
        assert_eq!(quote_exec("/tmp/100%"), "\"/tmp/100%%\"");
    }

    #[test]
    fn launcher_matches_the_window_class() {
        let d = desktop_file("/x/OpenDive.AppImage");
        assert!(d.contains("StartupWMClass=opendive\n"));
        assert!(d.contains("Icon=opendive\n"));
        assert!(d.contains("Exec=/x/OpenDive.AppImage\n"));
        assert!(d.contains("Exec=/x/OpenDive.AppImage --toggle\n"));
        assert!(d.contains(MARKER));
        // texts from the locale files: English plain, other languages as Key[xx]=
        assert!(d.contains("GenericName=Computer-use agent\n"));
        assert!(d.contains("GenericName[fr]=Agent qui utilise l'ordinateur\n"));
        assert!(d.contains("Name=Show/Hide panel\nName[fr]=Afficher ou masquer le panneau\n"));
        // every shipped language, with the registry code as a desktop-entry locale
        assert!(d.contains("\nName[pt_BR]="));
        assert!(d.contains("\nName[ja]="));
        assert_eq!(crate::platform_env::APP_ID, "opendive");
    }

    #[test]
    fn integration_is_idempotent_and_respects_foreign_launchers() {
        let dir = tempfile::tempdir().unwrap();
        let img = dir.path().join("OpenDive.AppImage");
        std::fs::write(&img, b"x").unwrap();
        let data = dir.path().join("share");
        assert!(integrate(&data, &img).unwrap());
        let desktop = data.join("applications/opendive.desktop");
        assert!(desktop.is_file());
        assert!(
            data.join("icons/hicolor/512x512/apps/opendive.png")
                .is_file()
        );
        assert!(data.join("icons/hicolor/32x32/apps/opendive.png").is_file());
        // Second run: nothing to do.
        assert!(!integrate(&data, &img).unwrap());
        // The AppImage moved: the launcher follows.
        let moved = dir.path().join("Moved.AppImage");
        std::fs::write(&moved, b"x").unwrap();
        assert!(integrate(&data, &moved).unwrap());
        assert!(
            std::fs::read_to_string(&desktop)
                .unwrap()
                .contains("Moved.AppImage")
        );
        // A launcher without our marker is never touched.
        std::fs::write(&desktop, "[Desktop Entry]\nExec=/custom\n").unwrap();
        assert!(!integrate(&data, &img).unwrap());
        assert!(
            std::fs::read_to_string(&desktop)
                .unwrap()
                .contains("/custom")
        );
    }
}
