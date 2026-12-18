//! Apps & windows: list / focus windows, launch apps by human name, list installed apps.
//!
//! * Linux: `.desktop` entries (XDG dirs + Flatpak/Snap exports, localized `Name[xx]`), windows via
//!   EWMH. On GNOME Wayland only XWayland windows are visible (Mutter exposes no window list to
//!   unprivileged clients and `org.gnome.Shell.Introspect.GetWindows` is denied), so `windows()`
//!   and `active_window()` are partial there and `focus()` only works for XWayland windows.
//! * Windows: Start-menu shortcuts (`.lnk`), `ShellExecuteW` (also resolves App Paths / PATH
//!   names); windows via xcap `EnumWindows` + Win32 focus.
//! * macOS: `.app` bundles in the Applications folders, `open -a`; windows via xcap (CGWindowList),
//!   focus by activating the owning app.

#[allow(dead_code)]
pub mod desktop;
pub mod gettext;
pub(crate) mod shortcuts;

use crate::{Error, Result, WindowInfo};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledApp {
    pub name: String,
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exec: Option<String>,
}

struct Inner {
    #[cfg(target_os = "linux")]
    wm: Option<od_screen::x11::wm::Wm>,
    #[cfg(target_os = "linux")]
    wayland: bool,
}

/// Apps & windows handle (cheap `Clone`, `Send + Sync`; calls block).
#[derive(Clone)]
pub struct Apps {
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    inner: Arc<Inner>,
}

fn which(name: &str) -> Option<PathBuf> {
    if name.contains(std::path::MAIN_SEPARATOR) {
        return None;
    }
    let path = std::env::var_os("PATH")?;
    for d in std::env::split_paths(&path) {
        let p = d.join(name);
        if p.is_file() {
            return Some(p);
        }
        #[cfg(windows)]
        for ext in ["exe", "bat", "cmd"] {
            let p = d.join(format!("{name}.{ext}"));
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

fn expand_home(s: &str) -> PathBuf {
    if let Some(rest) = s.strip_prefix("~/") {
        if let Some(h) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
            return PathBuf::from(h).join(rest);
        }
    }
    PathBuf::from(s)
}

/// Spawn detached (own process group, null stdio, reaped by a background thread).
#[cfg_attr(windows, allow(dead_code))]
pub(crate) fn spawn_detached(argv: &[String]) -> Result<()> {
    let (prog, rest) = argv
        .split_first()
        .ok_or_else(|| Error::InvalidArgument("empty command".into()))?;
    let mut c = Command::new(prog);
    c.args(rest)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        c.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        c.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
    }
    if let Some(h) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        c.current_dir(h);
    }
    let mut child = c.spawn().map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => Error::NotFound(format!("{prog}: {e}")),
        std::io::ErrorKind::PermissionDenied => Error::PermissionDenied(format!("{prog}: {e}")),
        _ => Error::Backend(format!("spawn {prog}: {e}")),
    })?;
    log::info!("od-input: launched {argv:?} (pid {})", child.id());
    std::thread::Builder::new()
        .name("od-input-reaper".into())
        .spawn(move || {
            let _ = child.wait();
        })
        .ok();
    Ok(())
}

impl Apps {
    pub fn new() -> Result<Self> {
        #[cfg(target_os = "linux")]
        {
            // On a Wayland session (GNOME backend, or an unsupported compositor) the XWayland
            // window list would only show X11 apps, in a different coordinate space: don't use
            // it. `windows()` is then empty, `active_window()` None, `focus()` an error;
            // `launch()` / `installed()` work everywhere.
            let wayland = !matches!(
                od_screen::linux_backend("OPENDIVE_INPUT_BACKEND"),
                Ok(od_screen::LinuxBackend::X11)
            );
            let wm = if !wayland && std::env::var_os("DISPLAY").is_some() {
                match od_screen::x11::wm::Wm::connect() {
                    Ok(w) => Some(w),
                    Err(e) if wayland => {
                        log::warn!(
                            "od-input apps: no XWayland connection ({e}); window list unavailable"
                        );
                        None
                    }
                    Err(e) => return Err(e.into()),
                }
            } else {
                None
            };
            Ok(Self {
                inner: Arc::new(Inner { wm, wayland }),
            })
        }
        #[cfg(not(target_os = "linux"))]
        {
            Ok(Self {
                inner: Arc::new(Inner {}),
            })
        }
    }

    /// Visible top-level windows, top-most first.
    pub fn windows(&self) -> Result<Vec<WindowInfo>> {
        #[cfg(target_os = "linux")]
        {
            match &self.inner.wm {
                Some(wm) => Ok(wm.windows()?),
                None if self.inner.wayland => Ok(vec![]), // not listable by a Wayland client
                None => Err(Error::Unsupported(
                    "window list unavailable (no X display)".into(),
                )),
            }
        }
        #[cfg(any(target_os = "windows", target_os = "macos"))]
        {
            Ok(od_screen::native_windows()?)
        }
        #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
        Err(Error::Unsupported("windows".into()))
    }

    /// Focused window, `None` if unknown (or a Wayland-native window on GNOME Wayland).
    pub fn active_window(&self) -> Result<Option<WindowInfo>> {
        #[cfg(target_os = "linux")]
        {
            match &self.inner.wm {
                Some(wm) => Ok(wm.active_window(&od_screen::Exclusion::default())?),
                None => Ok(None),
            }
        }
        #[cfg(any(target_os = "windows", target_os = "macos"))]
        {
            Ok(od_screen::native_windows()?.into_iter().find(|w| w.focused))
        }
        #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
        Err(Error::Unsupported("windows".into()))
    }

    /// Raise and focus a window by [`WindowInfo::id`]. Waits until the WM confirms (X11).
    pub fn focus(&self, window_id: &str) -> Result<()> {
        #[cfg(target_os = "linux")]
        {
            let id: u32 = window_id
                .parse()
                .map_err(|_| Error::InvalidArgument(format!("bad window id {window_id:?}")))?;
            match &self.inner.wm {
                Some(wm) => Ok(wm.focus(id)?),
                None => Err(Error::Unsupported(
                    "focusing a window by id is not possible on GNOME Wayland (clients cannot list or activate other windows); \
                     click on the window, use the dash / Alt+Tab, or launch the app again (GNOME raises a running instance)"
                        .into(),
                )),
            }
        }
        #[cfg(any(target_os = "windows", target_os = "macos"))]
        {
            crate::native::focus_window(window_id)
        }
        #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
        Err(Error::Unsupported("focus".into()))
    }

    /// Launch by human name ("Firefox", "Éditeur de texte"), desktop id / bundle / shortcut, command
    /// on PATH, or path. Returns once the process is spawned (detached).
    pub fn launch(&self, name_or_path: &str, args: &[String]) -> Result<()> {
        let q = name_or_path.trim();
        if q.is_empty() {
            return Err(Error::InvalidArgument("empty app name".into()));
        }
        #[cfg(target_os = "linux")]
        {
            launch_linux(q, args)
        }
        #[cfg(any(target_os = "windows", target_os = "macos"))]
        {
            crate::native::launch(q, args)
        }
        #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
        Err(Error::Unsupported("launch".into()))
    }

    /// Installed applications meant to be shown in menus, sorted by name.
    pub fn installed(&self) -> Result<Vec<InstalledApp>> {
        #[cfg(target_os = "linux")]
        let mut v: Vec<InstalledApp> = desktop::scan()
            .into_iter()
            .filter(|e| !e.no_display)
            .map(|e| InstalledApp {
                name: e.name,
                id: e.id,
                exec: e.exec,
            })
            .collect();
        #[cfg(any(target_os = "windows", target_os = "macos"))]
        let mut v = crate::native::installed()?;
        #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
        let mut v: Vec<InstalledApp> = vec![];
        v.sort_by_key(|a| a.name.to_lowercase());
        Ok(v)
    }

    /// True when windows can only be partially listed (GNOME Wayland).
    pub fn windows_partial(&self) -> bool {
        #[cfg(target_os = "linux")]
        {
            self.inner.wayland
        }
        #[cfg(not(target_os = "linux"))]
        false
    }
}

#[cfg(target_os = "linux")]
fn terminal_prefix() -> Vec<String> {
    if let Ok(t) = std::env::var("TERMINAL") {
        if which(&t).is_some() {
            return vec![t, "-e".into()];
        }
    }
    for (t, flag) in [
        ("x-terminal-emulator", "-e"),
        ("gnome-terminal", "--"),
        ("konsole", "-e"),
        ("xterm", "-e"),
    ] {
        if which(t).is_some() {
            return vec![t.into(), flag.into()];
        }
    }
    vec!["xterm".into(), "-e".into()]
}

#[cfg(target_os = "linux")]
fn launch_entry(e: &desktop::DesktopEntry, args: &[String]) -> Result<()> {
    let exec = e
        .exec
        .as_deref()
        .ok_or_else(|| Error::NotFound(format!("{} has no Exec line", e.id)))?;
    let mut argv = desktop::exec_argv(exec, args, Some(e));
    if e.terminal {
        let mut t = terminal_prefix();
        t.append(&mut argv);
        argv = t;
    }
    spawn_detached(&argv)
}

#[cfg(target_os = "linux")]
fn launch_linux(q: &str, args: &[String]) -> Result<()> {
    let looks_like_path = q.contains('/') || q.starts_with('~');
    if looks_like_path {
        let p = expand_home(q);
        if !p.exists() {
            return Err(Error::NotFound(format!("{} does not exist", p.display())));
        }
        if p.extension().is_some_and(|x| x == "desktop") {
            let c = std::fs::read_to_string(&p).map_err(|e| Error::Backend(e.to_string()))?;
            let id = p
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            let e = desktop::parse(&c, &id, &p, &desktop::current_locales()).ok_or_else(|| {
                Error::InvalidArgument(format!("{} is not an application entry", p.display()))
            })?;
            return launch_entry(&e, args);
        }
        if is_executable(&p) {
            let mut argv = vec![p.to_string_lossy().into_owned()];
            argv.extend(args.iter().cloned());
            return spawn_detached(&argv);
        }
        // a document: open it with the default app
        return spawn_detached(&["xdg-open".to_string(), p.to_string_lossy().into_owned()]);
    }
    let entries = desktop::scan();
    if let Some(e) = desktop::resolve(&entries, q) {
        return launch_entry(e, args);
    }
    if which(q).is_some() {
        let mut argv = vec![q.to_string()];
        argv.extend(args.iter().cloned());
        return spawn_detached(&argv);
    }
    Err(Error::NotFound(format!(
        "no installed application matches {q:?}"
    )))
}

#[cfg(unix)]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn is_executable(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    p.is_file()
        && p.metadata()
            .is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
}
#[cfg(not(unix))]
#[allow(dead_code)]
fn is_executable(p: &Path) -> bool {
    p.is_file()
}

#[allow(dead_code)]
pub(crate) fn path_helpers() -> (fn(&str) -> Option<PathBuf>, fn(&str) -> PathBuf) {
    (which, expand_home)
}
