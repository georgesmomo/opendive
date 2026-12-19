//! Global shortcuts → event `od://system/shortcut` `{ id, phase }`.
//!
//! Backends:
//! 1. `tauri-plugin-global-shortcut` (X11 key grabs, Carbon hot keys,
//!    RegisterHotKey): pressed *and* released phases (push-to-talk).
//! 2. GNOME/KDE Wayland: X11 grabs made through XWayland only fire while an
//!    XWayland window has focus. The xdg-desktop-portal `GlobalShortcuts`
//!    interface works for native Wayland windows too, but binding shows a
//!    desktop dialog, so it is only done when the user asks for it
//!    (`system_bind_portal_shortcuts`), and afterwards automatically on start.
//! 3. CLI flags through the single-instance plugin (`cli.rs`): any desktop
//!    environment can bind a custom shortcut to `opendive --toggle` etc.

use crate::error::{CmdError, CmdResult};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, Runtime};

pub const SHORTCUT_EVENT: &str = "od://system/shortcut";
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
const PORTAL_MARKER: &str = "portal-shortcuts-approved";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Pressed,
    Released,
}

#[derive(Debug, Clone, Serialize)]
pub struct ShortcutPayload {
    pub id: String,
    pub phase: Phase,
}

#[derive(Default)]
pub struct ShortcutState {
    /// id -> accelerator currently requested by the UI.
    requested: Mutex<BTreeMap<String, String>>,
    last: Mutex<HashMap<(String, Phase), Instant>>,
    /// Events produced before the webview listens (CLI flags on first launch).
    early: ReplayQueue<ShortcutPayload>,
    /// Shortcuts this module registered with the plugin, unregistered one by one (see `register_all`).
    registered: Mutex<Vec<tauri_plugin_global_shortcut::Shortcut>>,
    #[cfg(target_os = "linux")]
    pub portal: Mutex<PortalStatus>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortalStatus {
    pub available: bool,
    pub version: u32,
    pub bound: Vec<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutsStatus {
    /// `global-hotkey` everywhere; plus `portal` once bound on Wayland.
    pub backends: Vec<&'static str>,
    pub session_type: Option<&'static str>,
    /// On Wayland: key grabs only fire while an OpenDive (XWayland) window is focused.
    pub grabs_limited_to_xwayland: bool,
    pub portal: Option<PortalStatus>,
    pub cli_hint: &'static str,
}

/// Emit a shortcut event, dropping exact duplicates produced by two backends at once.
pub fn emit<R: Runtime>(app: &AppHandle<R>, id: &str, phase: Phase) {
    let st = app.state::<ShortcutState>();
    {
        let mut last = st.last.lock().unwrap_or_else(|p| p.into_inner());
        let key = (id.to_string(), phase);
        let now = Instant::now();
        if last
            .get(&key)
            .is_some_and(|t| now.duration_since(*t) < Duration::from_millis(40))
        {
            return;
        }
        last.insert(key, now);
    }
    let payload = ShortcutPayload {
        id: id.to_string(),
        phase,
    };
    // Before the webview says it listens, the event is only queued (replayed once by
    // `system_shortcuts_ready`). It used to be queued AND emitted: when the panel's listener was
    // already registered but its "ready" call not yet handled, the event arrived twice — an early
    // `opendive --shortcut voiceToggle` then started a turn and stopped it ~150 ms later.
    if let Some(p) = st.early.pass(payload) {
        let _ = app.emit(SHORTCUT_EVENT, p);
    }
}

/// Holds events until the consumer is ready, then lets them through. Each event is delivered
/// exactly once: queued (before `open`) or passed (after), never both.
pub struct ReplayQueue<T> {
    inner: Mutex<(bool, Vec<T>)>,
}

impl<T> Default for ReplayQueue<T> {
    fn default() -> Self {
        Self {
            inner: Mutex::new((false, Vec::new())),
        }
    }
}

impl<T> ReplayQueue<T> {
    /// `Some(item)`: deliver it now. `None`: queued until `open`.
    pub fn pass(&self, item: T) -> Option<T> {
        let mut g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        if g.0 {
            Some(item)
        } else {
            g.1.push(item);
            None
        }
    }

    /// Marks the consumer ready and replays the queue, in order, through `deliver` — under the
    /// lock, so an event passed concurrently cannot overtake the replayed ones. Idempotent.
    pub fn open(&self, mut deliver: impl FnMut(T)) {
        let mut g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        g.0 = true;
        for item in std::mem::take(&mut g.1) {
            deliver(item);
        }
    }
}

/// Normalise accelerator spelling the plugin does not accept.
pub fn normalize_accelerator(accel: &str) -> String {
    accel
        .split('+')
        .map(|p| match p.trim().to_ascii_lowercase().as_str() {
            "cmdorctrl" | "commandorcontrol" | "mod" => "CmdOrCtrl".to_string(),
            "meta" | "win" | "logo" | "cmd" | "command" => "Super".to_string(),
            "option" => "Alt".to_string(),
            "esc" => "Escape".to_string(),
            _ => p.trim().to_string(),
        })
        .collect::<Vec<_>>()
        .join("+")
}

fn register_all<R: Runtime>(app: &AppHandle<R>, map: &BTreeMap<String, String>) -> Vec<String> {
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState as KeyState};
    let gs = app.global_shortcut();
    // Never `unregister_all()`: the plugin holds its shortcut-map lock while it waits for the
    // X11 hotkey thread to unregister, and that same thread delivers key events through a handler
    // that takes the lock. A shortcut press or release arriving during the call (Linux X11 /
    // XWayland) deadlocked the main thread: the whole app froze (self-test hung after
    // `system.default-shortcuts`, whose Stop release came while the shortcuts were reset).
    // `unregister(one)` waits for the hotkey thread WITHOUT holding the lock.
    let st = app.state::<ShortcutState>();
    let previous = std::mem::take(&mut *st.registered.lock().unwrap_or_else(|p| p.into_inner()));
    for sc in previous {
        if let Err(e) = gs.unregister(sc) {
            log::warn!("shortcut {sc:?}: cannot unregister: {e}");
        }
    }
    let mut failed = Vec::new();
    let mut taken: Vec<Shortcut> = Vec::new();
    for (id, accel) in map {
        if accel.trim().is_empty() {
            continue;
        }
        let parsed: Result<Shortcut, _> = normalize_accelerator(accel).parse();
        let Ok(sc) = parsed else {
            log::warn!("shortcut {id}: cannot parse {accel:?}");
            failed.push(id.clone());
            continue;
        };
        if taken.contains(&sc) {
            log::warn!("shortcut {id}: {accel:?} is already used by another action");
            failed.push(id.clone());
            continue;
        }
        let sid = id.clone();
        let res = gs.on_shortcut(sc, move |app, _s, ev| {
            let phase = match ev.state {
                KeyState::Pressed => Phase::Pressed,
                KeyState::Released => Phase::Released,
            };
            emit(app, &sid, phase);
        });
        match res {
            Ok(()) => {
                taken.push(sc);
                st.registered
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .push(sc);
            }
            Err(e) => {
                log::warn!("shortcut {id}: cannot register {accel:?}: {e}");
                failed.push(id.clone());
            }
        }
    }
    failed
}

// ───────────────────────────── portal (Linux) ─────────────────────────────

#[cfg(target_os = "linux")]
pub mod portal {
    use super::*;
    use ashpd::desktop::global_shortcuts::{GlobalShortcuts, NewShortcut};
    use futures_util::StreamExt;

    /// Accelerator -> XDG shortcut trigger (`CTRL+SHIFT+space`, `LOGO+a`).
    pub fn to_trigger(accel: &str) -> Option<String> {
        let mut out = Vec::new();
        for p in normalize_accelerator(accel).split('+') {
            let m = match p.to_ascii_lowercase().as_str() {
                "ctrl" | "control" | "cmdorctrl" => "CTRL".to_string(),
                "shift" => "SHIFT".to_string(),
                "alt" => "ALT".to_string(),
                "super" => "LOGO".to_string(),
                "space" => "space".to_string(),
                "escape" => "Escape".to_string(),
                "enter" | "return" => "Return".to_string(),
                "tab" => "Tab".to_string(),
                k if k.len() == 1 => k.to_string(),
                k if k.starts_with('f') && k[1..].parse::<u8>().is_ok() => k.to_ascii_uppercase(),
                k if k.starts_with("key") && k.len() == 4 => k[3..].to_string(),
                k if k.starts_with("digit") && k.len() == 6 => k[5..].to_string(),
                _ => p.to_string(),
            };
            out.push(m);
        }
        (!out.is_empty()).then(|| out.join("+"))
    }

    pub async fn probe() -> PortalStatus {
        match GlobalShortcuts::new().await {
            Ok(p) => PortalStatus {
                available: true,
                version: p.version(),
                ..Default::default()
            },
            Err(e) => PortalStatus {
                error: Some(e.to_string()),
                ..Default::default()
            },
        }
    }

    /// Bind through the portal (may show a desktop dialog) and forward
    /// Activated/Deactivated as pressed/released. Runs until the app exits.
    pub async fn bind<R: Runtime>(
        app: AppHandle<R>,
        map: BTreeMap<String, String>,
    ) -> CmdResult<Vec<String>> {
        let err = |e: ashpd::Error| CmdError::new("portal", format!("GlobalShortcuts portal: {e}"));
        let proxy = GlobalShortcuts::new().await.map_err(err)?;
        let session = proxy
            .create_session(Default::default())
            .await
            .map_err(err)?;
        let shortcuts: Vec<NewShortcut> = map
            .iter()
            .filter(|(_, a)| !a.trim().is_empty())
            .map(|(id, a)| {
                NewShortcut::new(id.clone(), format!("OpenDive: {id}"))
                    .preferred_trigger(to_trigger(a).as_deref())
            })
            .collect();
        let resp = proxy
            .bind_shortcuts(&session, &shortcuts, None, Default::default())
            .await
            .map_err(err)?
            .response()
            .map_err(err)?;
        let bound: Vec<String> = resp
            .shortcuts()
            .iter()
            .map(|s| s.id().to_string())
            .collect();
        let mut activated = proxy.receive_activated().await.map_err(err)?;
        let mut deactivated = proxy.receive_deactivated().await.map_err(err)?;
        let app2 = app.clone();
        tauri::async_runtime::spawn(async move {
            let _keep = (&proxy, &session);
            loop {
                tokio::select! {
                    Some(a) = activated.next() => emit(&app2, a.shortcut_id(), Phase::Pressed),
                    Some(d) = deactivated.next() => emit(&app2, d.shortcut_id(), Phase::Released),
                    else => break,
                }
            }
        });
        Ok(bound)
    }
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn marker_path<R: Runtime>(app: &AppHandle<R>) -> Option<std::path::PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|d| d.join(PORTAL_MARKER))
}

pub fn init<R: Runtime>(app: &AppHandle<R>) {
    app.manage(ShortcutState::default());
    #[cfg(target_os = "linux")]
    if crate::system::session_type() == Some("wayland") {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let st = portal::probe().await;
            log::info!("GlobalShortcuts portal: {st:?}");
            *app.state::<ShortcutState>()
                .portal
                .lock()
                .unwrap_or_else(|p| p.into_inner()) = st;
        });
    }
}

// ───────────────────────────── commands ─────────────────────────────

#[derive(Debug, Serialize)]
pub struct SetShortcutsResult {
    pub failed: Vec<String>,
}

#[tauri::command]
pub async fn system_set_shortcuts<R: Runtime>(
    app: AppHandle<R>,
    map: BTreeMap<String, String>,
) -> CmdResult<SetShortcutsResult> {
    // The plugin must be driven from the main thread on some platforms.
    let (tx, rx) = tokio::sync::oneshot::channel();
    let (app2, map2) = (app.clone(), map.clone());
    app.run_on_main_thread(move || {
        let _ = tx.send(register_all(&app2, &map2));
    })?;
    let failed = rx
        .await
        .map_err(|_| CmdError::internal("main thread did not answer"))?;
    *app.state::<ShortcutState>()
        .requested
        .lock()
        .unwrap_or_else(|p| p.into_inner()) = map.clone();

    // Wayland: re-bind through the portal if the user approved it before.
    #[cfg(target_os = "linux")]
    if crate::system::session_type() == Some("wayland")
        && marker_path(&app).is_some_and(|p| p.exists())
    {
        let app2 = app.clone();
        tauri::async_runtime::spawn(async move {
            match portal::bind(app2.clone(), map).await {
                Ok(bound) => {
                    app2.state::<ShortcutState>()
                        .portal
                        .lock()
                        .unwrap_or_else(|p| p.into_inner())
                        .bound = bound
                }
                Err(e) => log::warn!("portal shortcuts: {e}"),
            }
        });
    }
    Ok(SetShortcutsResult { failed })
}

/// Explicit user action ("Make shortcuts work everywhere" on Wayland): binds
/// the current shortcuts through the desktop portal. Shows a desktop dialog.
#[tauri::command]
pub async fn system_bind_portal_shortcuts<R: Runtime>(app: AppHandle<R>) -> CmdResult<Vec<String>> {
    #[cfg(target_os = "linux")]
    {
        let map = app
            .state::<ShortcutState>()
            .requested
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone();
        let bound = portal::bind(app.clone(), map).await?;
        if let Some(p) = marker_path(&app) {
            let _ = std::fs::create_dir_all(p.parent().unwrap_or(&p));
            let _ = std::fs::write(p, "1");
        }
        app.state::<ShortcutState>()
            .portal
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .bound = bound.clone();
        Ok(bound)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = app;
        Err(CmdError::unsupported(
            "desktop portal shortcuts only exist on Linux",
        ))
    }
}

#[tauri::command]
pub fn system_shortcuts_status<R: Runtime>(app: AppHandle<R>) -> ShortcutsStatus {
    let session_type = crate::system::session_type();
    #[cfg(target_os = "linux")]
    let portal = Some(
        app.state::<ShortcutState>()
            .portal
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone(),
    );
    #[cfg(not(target_os = "linux"))]
    let portal: Option<PortalStatus> = {
        let _ = &app;
        None
    };
    let mut backends = vec!["global-hotkey"];
    if portal.as_ref().is_some_and(|p| !p.bound.is_empty()) {
        backends.push("portal");
    }
    ShortcutsStatus {
        backends,
        session_type,
        grabs_limited_to_xwayland: session_type == Some("wayland"),
        portal,
        cli_hint: "Bind a desktop shortcut to: opendive --toggle | --show | --hide | --settings [page] | --stop | --new | --ptt-down | --ptt-up",
    }
}

/// Accelerator the UI currently requests for `id` (e.g. `togglePanel`), if any.
pub fn requested_accelerator<R: Runtime>(app: &AppHandle<R>, id: &str) -> Option<String> {
    app.try_state::<ShortcutState>()?
        .requested
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .get(id)
        .filter(|a| !a.is_empty())
        .cloned()
}

/// Called by the TS bridge once it listens to `od://system/shortcut`: replays
/// events produced before (e.g. `opendive --ptt-down` on first launch).
#[tauri::command]
pub fn system_shortcuts_ready<R: Runtime>(app: AppHandle<R>) {
    let st = app.state::<ShortcutState>();
    st.early.open(|p| {
        let _ = app.emit(SHORTCUT_EVENT, p);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accelerators_are_normalised() {
        assert_eq!(normalize_accelerator("Meta+Space"), "Super+Space");
        assert_eq!(
            normalize_accelerator("cmdOrCtrl+Shift+K"),
            "CmdOrCtrl+Shift+K"
        );
        assert_eq!(normalize_accelerator("Ctrl+Esc"), "Ctrl+Escape");
        for a in [
            "Ctrl+Space",
            "Alt+Shift+O",
            "CmdOrCtrl+Shift+Escape",
            "Super+F9",
        ] {
            assert!(
                normalize_accelerator(a)
                    .parse::<tauri_plugin_global_shortcut::Shortcut>()
                    .is_ok(),
                "{a}"
            );
        }
    }

    /// The failing sequence of the release regression: `--shortcut voiceToggle` (pressed +
    /// released) arrives while the panel listens but has not said "ready" yet. Each phase must be
    /// delivered once (replayed), not live and then replayed (= two mic clicks).
    #[test]
    fn early_shortcut_is_delivered_once() {
        let q = ReplayQueue::<&str>::default();
        let mut live = Vec::new();
        for e in ["voiceToggle:pressed", "voiceToggle:released"] {
            live.extend(q.pass(e));
        }
        assert!(live.is_empty(), "nothing goes out before ready: {live:?}");
        let mut replayed = Vec::new();
        q.open(|e| replayed.push(e));
        assert_eq!(replayed, ["voiceToggle:pressed", "voiceToggle:released"]);
        // a second "ready" (another listener) replays nothing again
        q.open(|e| replayed.push(e));
        assert_eq!(replayed.len(), 2);
        // after ready: delivered live, once
        assert_eq!(q.pass("voiceToggle:pressed"), Some("voiceToggle:pressed"));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn portal_triggers() {
        assert_eq!(
            portal::to_trigger("Ctrl+Shift+Space").as_deref(),
            Some("CTRL+SHIFT+space")
        );
        assert_eq!(portal::to_trigger("Super+KeyA").as_deref(), Some("LOGO+a"));
        assert_eq!(portal::to_trigger("Alt+F9").as_deref(), Some("ALT+F9"));
    }
}
