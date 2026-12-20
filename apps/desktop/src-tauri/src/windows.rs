//! Windows (panel, overlay, settings), tray menu and launch-at-login.
//!
//! Events emitted here:
//! - `od://panel/visibility` `{ visible }`           (to all windows)
//! - `od://nav/settings`     `{ page?: string }`      (to the settings window)
//! - `od://overlay/geometry` `OverlayGeometry`        (to the overlay window)
//! - `od://tray/action`      `{ action: 'mode'|'pause'|'resume'|'stop', mode? }` (to the panel)

use crate::error::{CmdError, CmdResult};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, Monitor, PhysicalPosition, PhysicalSize, Runtime,
    WebviewWindow,
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::TrayIconBuilder,
};

pub const PANEL: &str = "panel";
pub const OVERLAY: &str = "overlay";
pub const SETTINGS: &str = "settings";

/// Initial panel size (logical px). Keep in sync with tauri.conf.json.
pub const PANEL_SIZE: (f64, f64) = (440.0, 180.0);

pub const EV_PANEL_VISIBILITY: &str = "od://panel/visibility";
pub const EV_NAV_SETTINGS: &str = "od://nav/settings";
pub const EV_OVERLAY_GEOMETRY: &str = "od://overlay/geometry";
pub const EV_TRAY_ACTION: &str = "od://tray/action";

// ───────────────────────────── persisted window state ─────────────────────────────

#[derive(Debug, Default, Clone, Serialize, Deserialize, PartialEq)]
struct WindowStateFile {
    /// monitor key -> panel position (physical px).
    #[serde(default)]
    panel: BTreeMap<String, (i32, i32)>,
}

#[derive(Default)]
pub struct WindowsState {
    file: Mutex<Option<WindowStateFile>>,
    path: Mutex<Option<PathBuf>>,
    overlay: Mutex<Option<OverlayGeometry>>,
    /// Suppress "moved" bookkeeping while we position the panel ourselves.
    placing: std::sync::atomic::AtomicBool,
    tray: Mutex<Option<TrayItems>>,
    /// Where the panel was before it dodged an action target (physical px); `Some` while dodged.
    dodge: Mutex<Option<(i32, i32)>>,
    /// `general.window` of the settings (always on top / in the taskbar), as last applied.
    prefs: Mutex<WindowPrefs>,
    /// A coalesced "keep the panel on screen" check is scheduled (see `on_panel_resized`).
    clamp_pending: std::sync::atomic::AtomicBool,
    /// Last spot the clamp moved the panel to (cleared once the panel is inside the work area).
    clamp_target: Mutex<Option<(i32, i32)>>,
}

/// `general.window` of the settings file. Defaults match the settings schema.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowPrefs {
    /// Keep the panel above other windows and on every workspace (otherwise a plain window).
    pub always_on_top: bool,
    /// Show the panel in the dock / taskbar / Alt-Tab list.
    pub show_in_taskbar: bool,
}

impl Default for WindowPrefs {
    fn default() -> Self {
        Self {
            always_on_top: true,
            show_in_taskbar: true,
        }
    }
}

struct TrayItems {
    toggle: MenuItem<tauri::Wry>,
    always_on_top: CheckMenuItem<tauri::Wry>,
    mode_menu: Submenu<tauri::Wry>,
    modes: Vec<(String, CheckMenuItem<tauri::Wry>)>,
    autonomy_menu: Submenu<tauri::Wry>,
    autonomies: Vec<(String, CheckMenuItem<tauri::Wry>)>,
    pause: MenuItem<tauri::Wry>,
    stop: MenuItem<tauri::Wry>,
    settings: MenuItem<tauri::Wry>,
    quit: MenuItem<tauri::Wry>,
    /// Language of the labels ("en" / "fr"), the panel shown, a task paused (label state).
    lang: &'static str,
    panel_visible: bool,
    paused: bool,
    /// Autonomy level the panel reported ("supervised" / "semi" / "full").
    autonomy: String,
}

/// Tray menu labels in the interface language (`general.language`; `system` = the desktop's): the
/// `tray` object of `src/locales/<lang>/common.json`, English when missing (`crate::i18n`).
pub fn tray_label(lang: &str, key: &str) -> &'static str {
    let k = match key {
        "always_on_top" => "alwaysOnTop",
        other => other,
    };
    crate::i18n::text(lang, &format!("tray.{k}"))
}

/// The interface language (a registry code, `crate::i18n`) from a `general.language` value, its
/// `general.languageSet` marker and the desktop locale variables (in the order gettext reads them).
/// English unless the user chose otherwise: no setting, an unregistered code, or a `system` saved
/// without the marker (the pre-0.4.2 default, migrated to English by the settings parser), is
/// English; a chosen `system` follows the desktop when it has a complete translation.
pub fn ui_language(setting: Option<&str>, chosen: bool, env: &[Option<String>]) -> &'static str {
    match setting {
        Some("system") if chosen => {}
        Some(s) => return crate::i18n::canonical(s).unwrap_or("en"),
        None => return "en",
    }
    for v in env.iter().flatten() {
        if v.is_empty() || v == "C" || v.starts_with("C.") || v == "POSIX" {
            continue;
        }
        // LANGUAGE is a list of preferences ("fr_FR:fr"): the first registered one wins
        return v
            .split(':')
            .find_map(crate::i18n::match_locale)
            .unwrap_or("en");
    }
    "en"
}

fn current_ui_language<R: Runtime>(app: &AppHandle<R>) -> &'static str {
    let saved = app
        .path()
        .app_data_dir()
        .ok()
        .and_then(|d| std::fs::read(d.join("settings.json")).ok())
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok());
    let general = saved.as_ref().and_then(|v| v.pointer("/settings/general"));
    let setting = general
        .and_then(|g| g.get("language"))
        .and_then(|l| l.as_str());
    let chosen = general
        .and_then(|g| g.get("languageSet"))
        .and_then(|b| b.as_bool())
        .unwrap_or(false);
    let env: Vec<Option<String>> = ["LANGUAGE", "LC_ALL", "LC_MESSAGES", "LANG"]
        .iter()
        .map(|k| std::env::var(k).ok())
        .collect();
    ui_language(setting, chosen, &env)
}

/// Re-label the tray menu in the interface language (startup, and whenever the settings change).
pub fn tray_sync_language<R: Runtime>(app: &AppHandle<R>) {
    let lang = current_ui_language(app);
    let st = state(app);
    let mut guard = st.tray.lock().unwrap_or_else(|p| p.into_inner());
    let Some(t) = guard.as_mut() else {
        return;
    };
    if t.lang == lang {
        return;
    }
    t.lang = lang;
    log::info!("tray menu language: {lang}");
    let _ = t.toggle.set_text(tray_label(
        lang,
        if t.panel_visible { "hide" } else { "show" },
    ));
    let _ = t.always_on_top.set_text(tray_label(lang, "always_on_top"));
    let _ = t.mode_menu.set_text(tray_label(lang, "mode"));
    for (id, item) in &t.modes {
        let _ = item.set_text(tray_label(lang, id));
    }
    let _ = t.autonomy_menu.set_text(tray_label(lang, "autonomy"));
    for (id, item) in &t.autonomies {
        let _ = item.set_text(tray_label(lang, id));
    }
    let _ = t
        .pause
        .set_text(tray_label(lang, if t.paused { "resume" } else { "pause" }));
    let _ = t.stop.set_text(tray_label(lang, "stop"));
    let _ = t.settings.set_text(tray_label(lang, "settings"));
    let _ = t.quit.set_text(tray_label(lang, "quit"));
}

fn monitor_key(m: &Monitor) -> String {
    format!(
        "{}@{},{}:{}x{}",
        m.name().map(String::as_str).unwrap_or("?"),
        m.position().x,
        m.position().y,
        m.size().width,
        m.size().height
    )
}

fn state<R: Runtime>(app: &AppHandle<R>) -> tauri::State<'_, WindowsState> {
    app.state::<WindowsState>()
}

fn load_state<R: Runtime>(app: &AppHandle<R>) -> WindowStateFile {
    let st = state(app);
    let mut f = st.file.lock().unwrap_or_else(|p| p.into_inner());
    if f.is_none() {
        let path = app
            .path()
            .app_config_dir()
            .ok()
            .map(|d| d.join("window-state.json"));
        let loaded = path
            .as_ref()
            .and_then(|p| std::fs::read(p).ok())
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        *st.path.lock().unwrap_or_else(|p| p.into_inner()) = path;
        *f = Some(loaded);
    }
    f.clone().unwrap_or_default()
}

fn save_panel_position<R: Runtime>(app: &AppHandle<R>, key: String, pos: (i32, i32)) {
    let mut cur = load_state(app);
    if cur.panel.get(&key) == Some(&pos) {
        return;
    }
    cur.panel.insert(key, pos);
    let st = state(app);
    *st.file.lock().unwrap_or_else(|p| p.into_inner()) = Some(cur.clone());
    if let Some(p) = st.path.lock().unwrap_or_else(|p| p.into_inner()).clone() {
        let _ = std::fs::create_dir_all(p.parent().unwrap_or(&p));
        if let Ok(s) = serde_json::to_vec_pretty(&cur) {
            let _ = std::fs::write(p, s);
        }
    }
}

// ───────────────────────────── geometry helpers ─────────────────────────────

/// Clamp a rectangle (x, y, w, h) so it lies inside `area` (x, y, w, h).
pub fn clamp_into(pos: (i32, i32), size: (u32, u32), area: (i32, i32, u32, u32)) -> (i32, i32) {
    let (ax, ay, aw, ah) = area;
    let max_x = ax + aw as i32 - size.0.min(aw) as i32;
    let max_y = ay + ah as i32 - size.1.min(ah) as i32;
    (
        pos.0.clamp(ax, max_x.max(ax)),
        pos.1.clamp(ay, max_y.max(ay)),
    )
}

fn work_area(m: &Monitor) -> (i32, i32, u32, u32) {
    let a = m.work_area();
    (a.position.x, a.position.y, a.size.width, a.size.height)
}

/// Monitor under the cursor, else the window's, else primary.
fn target_monitor<R: Runtime>(w: &WebviewWindow<R>) -> Option<Monitor> {
    if let Ok(p) = w.cursor_position()
        && let Ok(Some(m)) = w.monitor_from_point(p.x, p.y)
    {
        return Some(m);
    }
    w.current_monitor()
        .ok()
        .flatten()
        .or_else(|| w.primary_monitor().ok().flatten())
}

/// Put the panel at its remembered position on the target monitor, or top-center; always on screen.
pub fn place_panel<R: Runtime>(w: &WebviewWindow<R>) -> tauri::Result<()> {
    let Some(m) = target_monitor(w) else {
        return Ok(());
    };
    let app = w.app_handle();
    let area = work_area(&m);
    // outer_size() is unreliable before the first map on X11; frameless so inner == outer.
    let size = w.inner_size()?;
    let remembered = load_state(app).panel.get(&monitor_key(&m)).copied();
    let pos = remembered.unwrap_or_else(|| {
        (
            area.0 + (area.2 as i32 - size.width as i32) / 2,
            area.1 + (24.0 * m.scale_factor()) as i32,
        )
    });
    let (x, y) = clamp_into(pos, (size.width, size.height), area);
    let st = state(app);
    st.placing.store(true, std::sync::atomic::Ordering::SeqCst);
    let r = w.set_position(PhysicalPosition::new(x, y));
    st.placing.store(false, std::sync::atomic::Ordering::SeqCst);
    r
}

/// Like [`clamp_into`], and when the area is smaller than the rectangle, shrink the rectangle to
/// the area first (the panel keeps its top-left inside the work area and never hangs off it).
pub fn fit_into(
    pos: (i32, i32),
    size: (u32, u32),
    area: (i32, i32, u32, u32),
) -> ((i32, i32), (u32, u32)) {
    let size = (size.0.min(area.2.max(1)), size.1.min(area.3.max(1)));
    (clamp_into(pos, size, area), size)
}

/// Called on `WindowEvent::Resized` of the panel (it grows to the expanded size, possibly
/// downwards from a spot the dodge or a saved position picked for the collapsed size): keep the
/// real rectangle inside the work area of its monitor, moving it up / left, or shrinking it when
/// the monitor is smaller than the panel.
///
/// Resize events come in bursts (the page resizes the panel while the user types, and every move
/// of ours produces another configure event), so the check is coalesced: one run ~120 ms after
/// the first event, on the settled geometry.
pub fn on_panel_resized<R: Runtime>(app: &AppHandle<R>) {
    use std::sync::atomic::Ordering;
    if state(app).clamp_pending.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    let _ = std::thread::Builder::new()
        .name("od-panel-clamp".into())
        .spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(120));
            state(&app).clamp_pending.store(false, Ordering::SeqCst);
            clamp_panel(&app);
        });
}

fn clamp_panel<R: Runtime>(app: &AppHandle<R>) {
    let st = state(app);
    let Some(w) = app.get_webview_window(PANEL) else {
        return;
    };
    if st.placing.load(std::sync::atomic::Ordering::SeqCst)
        || !w.is_visible().unwrap_or(false)
        || w.is_minimized().unwrap_or(false)
    {
        return;
    }
    let (Ok(pos), Ok(size)) = (w.outer_position(), w.inner_size()) else {
        return;
    };
    let Ok(Some(m)) = w
        .monitor_from_point(pos.x as f64 + 1.0, pos.y as f64 + 1.0)
        .map(|m| m.or_else(|| w.current_monitor().ok().flatten()))
    else {
        return;
    };
    let (npos, nsize) = fit_into((pos.x, pos.y), (size.width, size.height), work_area(&m));
    if nsize != (size.width, size.height) {
        let _ = w.set_size(PhysicalSize::new(nsize.0, nsize.1));
    }
    let mut last = st.clamp_target.lock().unwrap_or_else(|p| p.into_inner());
    if npos == (pos.x, pos.y) {
        *last = None;
    } else if *last != Some(npos) {
        // Never ask twice for the same spot: if the window manager did not honour it, retrying
        // every settle would only make the panel jitter.
        *last = Some(npos);
        log::debug!("panel kept on screen: ({}, {}) -> {:?}", pos.x, pos.y, npos);
        st.placing.store(true, std::sync::atomic::Ordering::SeqCst);
        let _ = w.set_position(PhysicalPosition::new(npos.0, npos.1));
        st.placing.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

/// Called on `WindowEvent::Moved` of the panel: remember where the user put it.
pub fn on_panel_moved<R: Runtime>(w: &tauri::Window<R>, pos: PhysicalPosition<i32>) {
    let app = w.app_handle();
    let st = state(app);
    if st.placing.load(std::sync::atomic::Ordering::SeqCst)
        || !w.is_visible().unwrap_or(false)
        || w.is_minimized().unwrap_or(false)
        || st.dodge.lock().unwrap_or_else(|p| p.into_inner()).is_some()
    {
        return;
    }
    if let Ok(Some(m)) = w.monitor_from_point(pos.x as f64 + 1.0, pos.y as f64 + 1.0) {
        save_panel_position(app, monitor_key(&m), (pos.x, pos.y));
    }
}

// ───────────────────────────── panel dodge ─────────────────────────────

/// Decide whether the panel (x, y, w, h) hides one of the action `points` (inflated by `margin`)
/// and, if so, where to move it inside `area`: the opposite side of the screen first (same
/// column), then the corners. `None` = no move needed (or nowhere better to go).
pub fn dodge_position(
    panel: (i32, i32, u32, u32),
    area: (i32, i32, u32, u32),
    points: &[(i32, i32)],
    margin: i32,
    gap: i32,
) -> Option<(i32, i32)> {
    let hits = |r: (i32, i32, u32, u32), m: i32| {
        points.iter().any(|&(px, py)| {
            px >= r.0 - m && px < r.0 + r.2 as i32 + m && py >= r.1 - m && py < r.1 + r.3 as i32 + m
        })
    };
    if points.is_empty() || !hits(panel, margin) {
        return None;
    }
    let (pw, ph) = (panel.2, panel.3);
    let (ax, ay, aw, ah) = area;
    let top = ay + gap;
    let bottom = ay + ah as i32 - ph as i32 - gap;
    let left = ax + gap;
    let right = ax + aw as i32 - pw as i32 - gap;
    let in_upper_half = panel.1 + (ph as i32) / 2 < ay + ah as i32 / 2;
    let (far, near) = if in_upper_half {
        (bottom, top)
    } else {
        (top, bottom)
    };
    let candidates = [
        (panel.0, far),
        (left, far),
        (right, far),
        (left, near),
        (right, near),
    ];
    candidates
        .into_iter()
        .map(|c| clamp_into(c, (pw, ph), area))
        .find(|&(x, y)| !hits((x, y, pw, ph), margin))
}

fn action_points(action: &od_input::InputAction) -> Vec<(i32, i32)> {
    use od_input::InputAction::*;
    match action {
        Move { to } => vec![(to.x, to.y)],
        Click { at: Some(p), .. } | Scroll { at: Some(p), .. } => vec![(p.x, p.y)],
        Drag { from, to, .. } => vec![(from.x, from.y), (to.x, to.y)],
        _ => Vec::new(),
    }
}

/// Before a pointer action: if the panel lies over its target, move the panel to the other side
/// of the screen and wait until the move is in effect. Stays there until `restore_panel_dodge`.
pub fn dodge_panel_for_action<R: Runtime>(app: &AppHandle<R>, action: &od_input::InputAction) {
    let points = action_points(action);
    if points.is_empty() {
        return;
    }
    let Some(w) = app.get_webview_window(PANEL) else {
        return;
    };
    // Hidden or minimised (iconified windows still report `visible`): nothing covers the target
    // and the dodge must never bring the panel back.
    if !w.is_visible().unwrap_or(false) || w.is_minimized().unwrap_or(false) {
        return;
    }
    let (Ok(pos), Ok(size)) = (w.outer_position(), w.inner_size()) else {
        return;
    };
    let Ok(Some(m)) = w
        .monitor_from_point(pos.x as f64 + 1.0, pos.y as f64 + 1.0)
        .map(|m| m.or_else(|| w.current_monitor().ok().flatten()))
    else {
        return;
    };
    let sf = m.scale_factor();
    let panel = (pos.x, pos.y, size.width, size.height);
    let Some(target) = dodge_position(
        panel,
        work_area(&m),
        &points,
        (16.0 * sf) as i32,
        (24.0 * sf) as i32,
    ) else {
        return;
    };
    log::info!(
        "panel dodges the action target: ({}, {}) -> {:?}",
        pos.x,
        pos.y,
        target
    );
    let st = state(app);
    {
        let mut d = st.dodge.lock().unwrap_or_else(|p| p.into_inner());
        if d.is_none() {
            *d = Some((pos.x, pos.y));
        }
    }
    if w.set_position(PhysicalPosition::new(target.0, target.1))
        .is_err()
    {
        return;
    }
    for _ in 0..30 {
        if w.outer_position()
            .map(|p| (p.x - target.0).abs() <= 2 && (p.y - target.1).abs() <= 2)
            .unwrap_or(false)
        {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    // Let the compositor / X server actually repaint the stack before the click is injected.
    std::thread::sleep(std::time::Duration::from_millis(150));
}

/// Put the panel back where the user had it (task over).
pub fn restore_panel_dodge<R: Runtime>(app: &AppHandle<R>) {
    let st = state(app);
    let Some(orig) = *st.dodge.lock().unwrap_or_else(|p| p.into_inner()) else {
        return;
    };
    if let Some(w) = app.get_webview_window(PANEL)
        && let Ok(size) = w.inner_size()
    {
        let pos = match w.current_monitor() {
            Ok(Some(m)) => clamp_into(orig, (size.width, size.height), work_area(&m)),
            _ => orig,
        };
        let _ = w.set_position(PhysicalPosition::new(pos.0, pos.1));
    }
    *st.dodge.lock().unwrap_or_else(|p| p.into_inner()) = None;
}

// ───────────────────────────── panel ─────────────────────────────

/// The panel is shown on screen: mapped and not minimised.
fn panel_on_screen<R: Runtime>(w: &WebviewWindow<R>) -> bool {
    w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false)
}

/// Re-apply "always on top" from the prefs. Mutter drops the ABOVE state when a window is
/// unmapped and GTK does not restore it on the next map; the focus hand-back (focus.rs) hides and
/// shows the panel, so it goes through here (and only here: nothing else may change then).
pub fn reassert_panel_above<R: Runtime>(app: &AppHandle<R>) {
    let prefs = window_prefs(app);
    if let Some(w) = app.get_webview_window(PANEL) {
        let _ = w.set_always_on_top(prefs.always_on_top);
    }
}

/// [`reassert_panel_above`] plus "visible on all workspaces" and "skip taskbar" (explicit show of
/// the panel, change of the `general.window` settings).
pub fn reassert_panel_stacking<R: Runtime>(app: &AppHandle<R>) {
    let prefs = window_prefs(app);
    if let Some(w) = app.get_webview_window(PANEL) {
        let _ = w.set_always_on_top(prefs.always_on_top);
        let _ = w.set_visible_on_all_workspaces(prefs.always_on_top);
        let _ = w.set_skip_taskbar(!prefs.show_in_taskbar);
    }
}

/// X11 window id of the panel (`None` on a native Wayland / non-X11 backend).
#[cfg(target_os = "linux")]
fn panel_x11_id<R: Runtime>(w: &WebviewWindow<R>) -> Option<u32> {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    match w.window_handle().ok()?.as_raw() {
        RawWindowHandle::Xlib(h) => u32::try_from(h.window).ok(),
        RawWindowHandle::Xcb(h) => Some(h.window.get()),
        _ => None,
    }
}

/// The panel was just mapped (start, tray, `--show`): Mutter downgrades the activation of a window
/// mapped without a user timestamp to "demands attention". Ask like a pager until it has the
/// focus: polled every 30 ms, asked again every 150 ms, for 2 s at most. The first request goes out
/// as soon as the window is mapped (it used to wait 250 ms: keys typed meanwhile went to the
/// previous window, scripts/focus-stress.sh gnome `show`).
/// Bumped when the panel is hidden or minimised on purpose: a pending activation stops.
static HIDE_EPOCH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub fn activate_panel_until_focused<R: Runtime>(w: &WebviewWindow<R>) {
    #[cfg(target_os = "linux")]
    {
        let Some(id) = panel_x11_id(w) else {
            return;
        };
        // X11 calls only from this thread (no window API of the app: a call from a worker thread
        // while the panel was minimised hung the event loop, scenario 11); a hide stops it.
        let epoch = HIDE_EPOCH.load(std::sync::atomic::Ordering::SeqCst);
        let _ = std::thread::Builder::new()
            .name("od-panel-activate".into())
            .spawn(move || {
                let start = std::time::Instant::now();
                let mut last: Option<std::time::Instant> = None;
                while start.elapsed() < std::time::Duration::from_millis(2000) {
                    std::thread::sleep(std::time::Duration::from_millis(30));
                    if HIDE_EPOCH.load(std::sync::atomic::Ordering::SeqCst) != epoch {
                        return;
                    }
                    if crate::focus::active_x11_window() == Some(id) {
                        log::debug!(
                            "panel focused {} ms after the show",
                            start.elapsed().as_millis()
                        );
                        return;
                    }
                    if last.is_none_or(|t| t.elapsed().as_millis() >= 150) {
                        log::debug!("panel shown without the focus: activating it");
                        crate::focus::activate_own_x11_window(id);
                        last = Some(std::time::Instant::now());
                    }
                }
            });
    }
    #[cfg(not(target_os = "linux"))]
    let _ = w;
}

/// Show (and focus) or hide the panel. Showing also restores a minimised panel.
pub fn panel_set_visible<R: Runtime>(app: &AppHandle<R>, visible: bool) {
    if let Some(w) = app.get_webview_window(PANEL) {
        if visible {
            let was_visible = w.is_visible().unwrap_or(false);
            let _ = w.unminimize();
            if !was_visible {
                let _ = place_panel(&w);
            }
            // Explicit show (shortcut, tray, CLI): the user wants to type into it, even if a task
            // made it non-focusable (Wayland focus yielding, see focus.rs).
            let _ = w.set_focusable(true);
            let _ = w.show();
            reassert_panel_stacking(app);
            let _ = w.set_focus();
            // Already mapped (minimised, buried, unfocused): `set_focus` is a plain application
            // request that Mutter turns into "demands attention"; ask like a pager would.
            #[cfg(target_os = "linux")]
            if let Some(id) = panel_x11_id(&w) {
                if was_visible {
                    // Not repeated: retrying here (thread) hung the X11 `--toggle` of a minimised
                    // panel (scenario 11, twice); a minimised panel then sometimes stays minimised
                    // under GNOME (`wayland-e2e.sh journey`, 2 runs of 4): not solved.
                    crate::focus::activate_own_x11_window(id);
                } else {
                    // Re-mapped (tray, `--show`): the map itself is downgraded the same way, and a
                    // panel left "needing attention" under GNOME swallowed the first click on it
                    // (Mutter used that press to focus it; the page never saw it). Once the window
                    // is mapped, ask again like a pager, until it has the focus (max ~1.5 s).
                    activate_panel_until_focused(&w);
                }
            }
        } else {
            HIDE_EPOCH.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let _ = w.hide();
        }
        tray_sync_panel(app, visible);
        let _ = app.emit(
            EV_PANEL_VISIBILITY,
            serde_json::json!({ "visible": visible }),
        );
    }
}

/// The user clicked the composer (the page saw the press but the window has no keyboard focus): the
/// window manager did not focus the panel for that click (GNOME: it was mapped "needing attention",
/// or a task keeps it non-focusable, see focus.rs). Make it focusable and activate it like a pager.
pub fn panel_claim_keyboard_impl<R: Runtime>(app: &AppHandle<R>) {
    if crate::focus::wayland::active() {
        // The latest wish wins: the panel stays focusable until the next request hands the focus
        // back (sending a request or a reply does).
        let ticket = crate::focus::wayland::wish(false);
        crate::focus::wayland::apply(app, ticket);
    }
    let Some(w) = app.get_webview_window(PANEL) else {
        return;
    };
    if !panel_on_screen(&w) {
        return;
    }
    let _ = w.set_focusable(true);
    if w.is_focused().unwrap_or(false) {
        return;
    }
    log::debug!("panel clicked without the keyboard focus: activating it");
    let _ = w.set_focus();
    #[cfg(target_os = "linux")]
    if let Some(id) = panel_x11_id(&w) {
        crate::focus::activate_own_x11_window(id);
    }
}

#[tauri::command]
pub async fn panel_claim_keyboard<R: Runtime>(app: AppHandle<R>) -> crate::error::CmdResult<()> {
    crate::error::blocking(move || {
        panel_claim_keyboard_impl(&app);
        Ok(())
    })
    .await
}

/// Toggle the panel (shortcut, tray, `--toggle`): a minimised panel is restored; a panel that is
/// visible but buried under other windows (not always on top) is raised instead of hidden;
/// otherwise show <-> hide. Returns the new "shown" state.
pub fn panel_toggle_impl<R: Runtime>(app: &AppHandle<R>) -> bool {
    let Some(w) = app.get_webview_window(PANEL) else {
        return false;
    };
    let visible = w.is_visible().unwrap_or(false);
    let minimized = w.is_minimized().unwrap_or(false);
    let buried = visible
        && !window_prefs(app).always_on_top
        && !w.is_focused().unwrap_or(true)
        && !crate::focus::wayland::YIELDED.load(std::sync::atomic::Ordering::SeqCst);
    let show = !visible || minimized || buried;
    log::debug!(
        "panel toggle: visible={visible} minimized={minimized} buried={buried} -> show={show}"
    );
    panel_set_visible(app, show);
    show
}

/// Minimise the panel to the dock / taskbar (restored from there, the tray or `--show`).
pub fn panel_minimize_impl<R: Runtime>(app: &AppHandle<R>) {
    if let Some(w) = app.get_webview_window(PANEL) {
        // A panel that is not in the taskbar could never be restored by the user: hide it to the
        // tray instead (the tray menu and the CLI flags bring it back).
        if window_prefs(app).show_in_taskbar {
            HIDE_EPOCH.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let _ = w.minimize();
            tray_sync_panel(app, false);
        } else {
            panel_set_visible(app, false);
        }
    }
}

#[tauri::command]
pub fn panel_minimize<R: Runtime>(app: AppHandle<R>) {
    panel_minimize_impl(&app);
}

#[tauri::command]
pub fn panel_is_minimized<R: Runtime>(app: AppHandle<R>) -> bool {
    app.get_webview_window(PANEL)
        .and_then(|w| w.is_minimized().ok())
        .unwrap_or(false)
}

/// Apply `always on top` live (no persistence: the UI saves the setting, see `panel-window.ts`).
#[tauri::command]
pub fn panel_set_always_on_top<R: Runtime>(app: AppHandle<R>, on: bool) {
    let mut prefs = window_prefs(&app);
    prefs.always_on_top = on;
    apply_window_prefs(&app, prefs);
}

// ───────────────────────────── window prefs (general.window) ─────────────────────────────

pub fn window_prefs<R: Runtime>(app: &AppHandle<R>) -> WindowPrefs {
    *state(app).prefs.lock().unwrap_or_else(|p| p.into_inner())
}

/// `general.window` of a settings document (`{"general": {"window": {…}}}`); missing or wrongly
/// typed fields fall back to the defaults, like the TypeScript parser does.
pub fn parse_window_prefs(settings: &serde_json::Value) -> WindowPrefs {
    let d = WindowPrefs::default();
    let get = |key: &str, default: bool| {
        settings
            .pointer(&format!("/general/window/{key}"))
            .and_then(|v| v.as_bool())
            .unwrap_or(default)
    };
    WindowPrefs {
        always_on_top: get("alwaysOnTop", d.always_on_top),
        show_in_taskbar: get("showInTaskbar", d.show_in_taskbar),
    }
}

/// `settings` with `general.window.alwaysOnTop` set (objects are created on the way).
pub fn with_always_on_top(mut settings: serde_json::Value, on: bool) -> serde_json::Value {
    use serde_json::{Map, Value};
    fn child<'a>(v: &'a mut Value, key: &str) -> &'a mut Value {
        if !v.is_object() {
            *v = Value::Object(Map::new());
        }
        v.as_object_mut()
            .expect("just made an object")
            .entry(key.to_string())
            .or_insert_with(|| Value::Object(Map::new()))
    }
    let window = child(child(&mut settings, "general"), "window");
    if !window.is_object() {
        *window = Value::Object(Map::new());
    }
    if let Some(o) = window.as_object_mut() {
        o.insert("alwaysOnTop".into(), Value::Bool(on));
    }
    settings
}

/// Store the prefs, apply them to the panel and keep the tray's checkbox in step.
pub fn apply_window_prefs<R: Runtime>(app: &AppHandle<R>, prefs: WindowPrefs) {
    let st = state(app);
    let changed = {
        let mut cur = st.prefs.lock().unwrap_or_else(|p| p.into_inner());
        let changed = *cur != prefs;
        *cur = prefs;
        changed
    };
    if changed {
        log::info!("window prefs: {prefs:?}");
        // Every settings save lands here: only touch the window when something changed.
        reassert_panel_stacking(app);
    }
    tray_sync_window_prefs(app, prefs);
}

/// Read `general.window` from the UI's settings file and apply it (startup, settings changed).
pub fn sync_window_prefs<R: Runtime>(app: &AppHandle<R>) {
    let prefs = app
        .path()
        .app_data_dir()
        .ok()
        .and_then(|d| std::fs::read(d.join("settings.json")).ok())
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
        .and_then(|v| v.get("settings").map(parse_window_prefs))
        .unwrap_or_default();
    apply_window_prefs(app, prefs);
    // the interface language may have changed too: the tray menu follows it
    tray_sync_language(app);
}

/// Persist `general.window.alwaysOnTop` (tray checkbox) through the same plugin-store file the UI
/// uses, then tell every window to reload its settings.
fn persist_always_on_top<R: Runtime>(app: &AppHandle<R>, on: bool) {
    use tauri_plugin_store::StoreExt;
    let store = match app.store("settings.json") {
        Ok(s) => s,
        Err(e) => {
            log::warn!("always on top: cannot open the settings store: {e}");
            return;
        }
    };
    let cur = store.get("settings").unwrap_or(serde_json::json!({}));
    store.set("settings", with_always_on_top(cur, on));
    if let Err(e) = store.save() {
        log::warn!("always on top: cannot save the settings: {e}");
        return;
    }
    let _ = app.emit("od://settings/changed", serde_json::json!({}));
}

/// Give every window the brand icon explicitly (X11 `_NET_WM_ICON`, taskbar, Alt-Tab).
pub fn apply_window_icons<R: Runtime>(app: &AppHandle<R>) {
    let Some(icon) = app.default_window_icon() else {
        return;
    };
    for label in [PANEL, SETTINGS, OVERLAY] {
        if let Some(w) = app.get_webview_window(label) {
            let _ = w.set_icon(icon.clone());
        }
    }
}

#[tauri::command]
pub fn panel_show<R: Runtime>(app: AppHandle<R>) {
    panel_set_visible(&app, true);
}

#[tauri::command]
pub fn panel_hide<R: Runtime>(app: AppHandle<R>) {
    panel_set_visible(&app, false);
}

#[tauri::command]
pub fn panel_toggle<R: Runtime>(app: AppHandle<R>) -> bool {
    panel_toggle_impl(&app)
}

#[tauri::command]
pub fn panel_is_visible<R: Runtime>(app: AppHandle<R>) -> bool {
    app.get_webview_window(PANEL)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

/// Resize the panel (logical px) and keep it on screen. `anchor: "bottom"` grows upwards.
#[tauri::command]
pub fn panel_resize<R: Runtime>(
    app: AppHandle<R>,
    width: f64,
    height: f64,
    anchor: Option<String>,
) -> CmdResult<()> {
    let w = app
        .get_webview_window(PANEL)
        .ok_or_else(|| CmdError::not_found("panel window"))?;
    if !(width.is_finite() && height.is_finite()) || width < 1.0 || height < 1.0 {
        return Err(CmdError::invalid("bad panel size"));
    }
    let before_pos = w.outer_position()?;
    let before_size = w.inner_size()?;
    w.set_size(LogicalSize::new(width, height))?;
    let sf = w.scale_factor()?;
    let new_size = ((width * sf).round() as u32, (height * sf).round() as u32);
    let mut pos = (before_pos.x, before_pos.y);
    if anchor.as_deref() == Some("bottom") {
        pos.1 = before_pos.y + before_size.height as i32 - new_size.1 as i32;
    }
    // `current_monitor` can be empty right after a move under XWayland: look at the point the
    // panel sits on, then fall back to the primary monitor, so the clamp is never skipped.
    let monitor = w
        .monitor_from_point(before_pos.x as f64 + 1.0, before_pos.y as f64 + 1.0)?
        .or(w.current_monitor()?)
        .or(w.primary_monitor()?);
    if let Some(m) = monitor {
        let (p, s) = fit_into(pos, new_size, work_area(&m));
        pos = p;
        if s != new_size {
            w.set_size(PhysicalSize::new(s.0, s.1))?;
        }
    }
    log::debug!(
        "panel_resize {width}x{height} anchor={anchor:?}: was {}x{} at ({}, {}) -> {:?} at {:?}",
        before_size.width,
        before_size.height,
        before_pos.x,
        before_pos.y,
        new_size,
        pos
    );
    let st = state(&app);
    st.placing.store(true, std::sync::atomic::Ordering::SeqCst);
    let r = w.set_position(PhysicalPosition::new(pos.0, pos.1));
    st.placing.store(false, std::sync::atomic::Ordering::SeqCst);
    Ok(r?)
}

/// Move the panel (physical px); `None` = back to the default top-center spot (forgets the saved one).
#[tauri::command]
pub fn panel_reposition<R: Runtime>(
    app: AppHandle<R>,
    x: Option<i32>,
    y: Option<i32>,
) -> CmdResult<()> {
    let w = app
        .get_webview_window(PANEL)
        .ok_or_else(|| CmdError::not_found("panel window"))?;
    match (x, y) {
        (Some(x), Some(y)) => {
            let size = w.inner_size()?;
            let m = w
                .monitor_from_point(x as f64, y as f64)?
                .or(w.current_monitor()?);
            let pos = m
                .map(|m| clamp_into((x, y), (size.width, size.height), work_area(&m)))
                .unwrap_or((x, y));
            w.set_position(PhysicalPosition::new(pos.0, pos.1))?;
        }
        _ => {
            if let Some(m) = target_monitor(&w) {
                let mut cur = load_state(&app);
                cur.panel.remove(&monitor_key(&m));
                *state(&app).file.lock().unwrap_or_else(|p| p.into_inner()) = Some(cur);
            }
            place_panel(&w)?;
        }
    }
    Ok(())
}

// ───────────────────────────── settings window ─────────────────────────────

fn rects_overlap(a: (i32, i32, u32, u32), b: (i32, i32, u32, u32)) -> bool {
    a.0 < b.0 + b.2 as i32
        && b.0 < a.0 + a.2 as i32
        && a.1 < b.1 + b.3 as i32
        && b.1 < a.1 + a.3 as i32
}

/// Minimum size of the Settings window (logical px, as in tauri.conf.json).
const SETTINGS_MIN: (f64, f64) = (720.0, 480.0);

/// Where the Settings window goes next to the panel: the largest rectangle (`x, y, w, h`), at most
/// `size` and at least `min`, that lies inside `area` without touching `panel` (gap included):
/// below, above, right or left of the panel. `None` when even the minimum size fits nowhere.
pub fn settings_spot(
    panel: (i32, i32, u32, u32),
    size: (u32, u32),
    min: (u32, u32),
    area: (i32, i32, u32, u32),
) -> Option<(i32, i32, u32, u32)> {
    const GAP: i32 = 12;
    let (px, py, pw, ph) = (panel.0, panel.1, panel.2 as i32, panel.3 as i32);
    let (ax, ay, aw, ah) = (area.0, area.1, area.2 as i32, area.3 as i32);
    let (w, h) = (size.0 as i32, size.1 as i32);
    let (mw, mh) = (min.0 as i32, min.1 as i32);
    // free bands around the panel: (x, y, width, height)
    let bands = [
        (ax, py + ph + GAP, aw, ay + ah - (py + ph + GAP)), // below
        (ax, ay, aw, py - GAP - ay),                        // above
        (px + pw + GAP, ay, ax + aw - (px + pw + GAP), ah), // right
        (ax, ay, px - GAP - ax, ah),                        // left
    ];
    bands
        .into_iter()
        .filter_map(|(bx, by, bw, bh)| {
            let (cw, ch) = (w.min(bw), h.min(bh));
            if cw < mw || ch < mh {
                return None;
            }
            // as close to the panel's centre line as the band allows
            let cx = (px + pw / 2 - cw / 2).clamp(bx, bx + bw - cw);
            let cy = (py + ph / 2 - ch / 2).clamp(by, by + bh - ch);
            Some((cx, cy, cw as u32, ch as u32))
        })
        .max_by_key(|r| (r.2 as u64 * r.3 as u64, std::cmp::Reverse(r.1)))
}

/// The panel stays on top of other windows: a Settings window opened under it would have its
/// title and first lines hidden. Move it (and shrink it down to its minimum size if needed) clear
/// of the panel; when the screen is too small for that, keep Settings above the panel until it is
/// closed. Returns what was done, for the log.
fn place_settings_clear_of_panel<R: Runtime>(
    app: &AppHandle<R>,
    s: &WebviewWindow<R>,
) -> &'static str {
    let Some(p) = app.get_webview_window(PANEL) else {
        return "no panel";
    };
    if !p.is_visible().unwrap_or(false) || p.is_minimized().unwrap_or(false) {
        return "panel not on screen";
    }
    let (Ok(pp), Ok(ps), Ok(sp), Ok(ss), Ok(si)) = (
        p.outer_position(),
        p.outer_size(),
        s.outer_position(),
        s.outer_size(),
        s.inner_size(),
    ) else {
        return "no geometry";
    };
    let panel = (pp.x, pp.y, ps.width, ps.height);
    let Some(m) = p
        .monitor_from_point(pp.x as f64 + 1.0, pp.y as f64 + 1.0)
        .ok()
        .flatten()
        .or_else(|| p.current_monitor().ok().flatten())
        .or_else(|| p.primary_monitor().ok().flatten())
    else {
        return "no monitor";
    };
    let area = work_area(&m);
    let sf = m.scale_factor();
    // The frame (title bar, borders) cannot shrink. Under Mutter's frames client GTK does not
    // always report it (outer size == inner size, seen in the GNOME sandbox: a 37 px title bar
    // missing), so count at least a title bar for this decorated window.
    let frame = (
        ss.width.saturating_sub(si.width),
        ss.height.saturating_sub(si.height).max((40.0 * sf) as u32),
    );
    let ss = PhysicalSize::new(si.width + frame.0, si.height + frame.1);
    log::debug!(
        "settings geometry: outer {},{} inner {}x{}, frame {frame:?}, work area {area:?}",
        sp.x,
        sp.y,
        si.width,
        si.height
    );
    let on_screen = sp.x >= area.0
        && sp.y >= area.1
        && sp.x + ss.width as i32 <= area.0 + area.2 as i32
        && sp.y + ss.height as i32 <= area.1 + area.3 as i32;
    if on_screen && !rects_overlap(panel, (sp.x, sp.y, ss.width, ss.height)) {
        let _ = s.set_always_on_top(false);
        return "already clear";
    }
    let min = (
        (SETTINGS_MIN.0 * sf) as u32 + frame.0,
        (SETTINGS_MIN.1 * sf) as u32 + frame.1,
    );
    if let Some((x, y, w, h)) = settings_spot(panel, (ss.width, ss.height), min, area) {
        if (w, h) != (ss.width, ss.height) {
            let _ = s.set_size(PhysicalSize::new(
                w.saturating_sub(frame.0),
                h.saturating_sub(frame.1),
            ));
        }
        let _ = s.set_position(PhysicalPosition::new(x, y));
        let _ = s.set_always_on_top(false);
        log::info!(
            "settings placed clear of the panel ({panel:?}): {x},{y} {w}x{h} (was {},{} {}x{})",
            sp.x,
            sp.y,
            ss.width,
            ss.height
        );
        "moved"
    } else {
        // Small screen: nowhere to put even the smallest Settings window next to the panel. Keep
        // it entirely on screen, in front of the panel (same "above" layer, raised last) until it
        // is closed, so nothing of it is ever hidden.
        let size = (ss.width.min(area.2), ss.height.min(area.3));
        // horizontally where it is (kept on screen), vertically at the top of the work area: the
        // tallest the window can be, and its title bar is never under anything
        let (x, _) = clamp_into((sp.x, sp.y), size, area);
        let y = area.1;
        if size != (ss.width, ss.height) {
            let _ = s.set_size(PhysicalSize::new(
                size.0.saturating_sub(frame.0),
                size.1.saturating_sub(frame.1),
            ));
        }
        let _ = s.set_position(PhysicalPosition::new(x, y));
        let _ = s.set_always_on_top(true);
        log::info!("settings kept above the panel ({panel:?}): no room next to it");
        "above"
    }
}

/// Settings was hidden: it no longer needs to stay above the panel.
pub fn settings_hidden<R: Runtime>(app: &AppHandle<R>) {
    if let Some(w) = app.get_webview_window(SETTINGS) {
        let _ = w.set_always_on_top(false);
    }
}

pub fn open_settings<R: Runtime>(app: &AppHandle<R>, page: Option<String>) {
    if let Some(w) = app.get_webview_window(SETTINGS) {
        let _ = w.unminimize();
        let first_map = !w.is_visible().unwrap_or(false);
        // Before mapping, so the window manager places it there from the start.
        place_settings_clear_of_panel(app, &w);
        let _ = w.show();
        let _ = w.set_focus();
        if first_map {
            // Mutter (GNOME) applies its own placement when it maps the window, after our request:
            // check again once the window is on screen (GTK reports the real frame by then).
            let app2 = app.clone();
            let _ = std::thread::Builder::new()
                .name("od-settings-place".into())
                .spawn(move || {
                    for delay in [250, 600] {
                        std::thread::sleep(std::time::Duration::from_millis(delay));
                        let a = app2.clone();
                        let _ = app2.run_on_main_thread(move || {
                            if let Some(w) = a.get_webview_window(SETTINGS)
                                && w.is_visible().unwrap_or(false)
                            {
                                let r = place_settings_clear_of_panel(&a, &w);
                                log::debug!("settings placement after map: {r}");
                                if r == "above" {
                                    let _ = w.set_focus();
                                }
                            }
                        });
                    }
                });
        } else {
            place_settings_clear_of_panel(app, &w);
        }
        let _ = app.emit_to(
            SETTINGS,
            EV_NAV_SETTINGS,
            serde_json::json!({ "page": page }),
        );
    }
}

#[tauri::command]
pub fn settings_open<R: Runtime>(app: AppHandle<R>, page: Option<String>) {
    open_settings(&app, page);
}

#[tauri::command]
pub fn settings_close<R: Runtime>(app: AppHandle<R>) {
    if let Some(w) = app.get_webview_window(SETTINGS) {
        let _ = w.hide();
    }
    settings_hidden(&app);
}

// ───────────────────────────── overlay ─────────────────────────────

/// Where the overlay is. `x/y/width/height` are physical pixels of the
/// virtual desktop (origin = top-left of the primary display, like every
/// `Point` of the Platform contract). The overlay page converts a contract
/// point `p` to CSS px with `((p.x - x) / scaleFactor, (p.y - y) / scaleFactor)`.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OverlayGeometry {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f64,
    /// Displays covered (index into `screen.displays()` order = Tauri monitor order).
    pub displays: Vec<usize>,
    pub visible: bool,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayTarget {
    /// Cover this display (index); default = primary.
    pub display: Option<usize>,
    /// Cover every display (bounding box).
    #[serde(default)]
    pub all: bool,
}

fn rect_union(rects: &[(i32, i32, u32, u32)]) -> (i32, i32, u32, u32) {
    let x0 = rects.iter().map(|r| r.0).min().unwrap_or(0);
    let y0 = rects.iter().map(|r| r.1).min().unwrap_or(0);
    let x1 = rects.iter().map(|r| r.0 + r.2 as i32).max().unwrap_or(0);
    let y1 = rects.iter().map(|r| r.1 + r.3 as i32).max().unwrap_or(0);
    (x0, y0, (x1 - x0).max(0) as u32, (y1 - y0).max(0) as u32)
}

pub fn set_overlay_target<R: Runtime>(
    app: &AppHandle<R>,
    t: &OverlayTarget,
) -> CmdResult<OverlayGeometry> {
    let w = app
        .get_webview_window(OVERLAY)
        .ok_or_else(|| CmdError::not_found("overlay window"))?;
    let monitors = w.available_monitors()?;
    let primary = w.primary_monitor()?.or_else(|| monitors.first().cloned());
    let Some(primary) = primary else {
        return Err(CmdError::unsupported("no monitor found"));
    };
    let ppos = *primary.position();
    let rect = |m: &Monitor| {
        (
            m.position().x,
            m.position().y,
            m.size().width,
            m.size().height,
        )
    };
    let primary_idx = monitors
        .iter()
        .position(|m| rect(m) == rect(&primary))
        .unwrap_or(0);
    let (chosen, scale): (Vec<usize>, f64) = if t.all && !monitors.is_empty() {
        ((0..monitors.len()).collect(), primary.scale_factor())
    } else {
        let i = t
            .display
            .filter(|i| *i < monitors.len())
            .unwrap_or(primary_idx);
        let sf = monitors
            .get(i)
            .map(|m| m.scale_factor())
            .unwrap_or(primary.scale_factor());
        (vec![i], sf)
    };
    let rects: Vec<_> = if monitors.is_empty() {
        vec![rect(&primary)]
    } else {
        chosen.iter().map(|i| rect(&monitors[*i])).collect()
    };
    let (x, y, width, height) = rect_union(&rects);
    w.set_position(PhysicalPosition::new(x, y))?;
    w.set_size(PhysicalSize::new(width, height))?;
    let geo = OverlayGeometry {
        x: x - ppos.x,
        y: y - ppos.y,
        width,
        height,
        scale_factor: scale,
        displays: chosen,
        visible: w.is_visible().unwrap_or(false),
    };
    *state(app).overlay.lock().unwrap_or_else(|p| p.into_inner()) = Some(geo.clone());
    let _ = app.emit_to(OVERLAY, EV_OVERLAY_GEOMETRY, &geo);
    Ok(geo)
}

/// Stretch the overlay over the primary monitor and make it click-through.
/// It stays hidden until a feature shows it.
pub fn init_overlay<R: Runtime>(w: &WebviewWindow<R>) -> tauri::Result<()> {
    // tao panics if the input shape is set on a never-shown (unrealized)
    // GTK window, so realize it first without mapping it.
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::WidgetExt;
        let gw = w.gtk_window()?;
        gw.realize();
        // Override-redirect: the WM neither frames, moves nor constrains it
        // (Mutter would push a NORMAL window below the top bar, Openbox
        // would frame a DOCK), and it stays above managed windows.
        if let Some(gdk_window) = gw.window() {
            gdk_window.set_override_redirect(true);
        }
    }
    w.set_ignore_cursor_events(true)?;
    let _ = set_overlay_target(w.app_handle(), &OverlayTarget::default());
    Ok(())
}

fn set_overlay_visible<R: Runtime>(
    app: &AppHandle<R>,
    visible: bool,
) -> CmdResult<OverlayGeometry> {
    let w = app
        .get_webview_window(OVERLAY)
        .ok_or_else(|| CmdError::not_found("overlay window"))?;
    if visible {
        w.show()?;
        // Showing may reset the input shape on some WMs; re-assert click-through.
        w.set_ignore_cursor_events(true)?;
    } else {
        w.hide()?;
    }
    let mut geo = overlay_geometry_impl(app)?;
    geo.visible = visible;
    *state(app).overlay.lock().unwrap_or_else(|p| p.into_inner()) = Some(geo.clone());
    let _ = app.emit_to(OVERLAY, EV_OVERLAY_GEOMETRY, &geo);
    Ok(geo)
}

fn overlay_geometry_impl<R: Runtime>(app: &AppHandle<R>) -> CmdResult<OverlayGeometry> {
    if let Some(g) = state(app)
        .overlay
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .clone()
    {
        let visible = app
            .get_webview_window(OVERLAY)
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false);
        return Ok(OverlayGeometry { visible, ..g });
    }
    set_overlay_target(app, &OverlayTarget::default())
}

#[tauri::command]
pub fn overlay_show<R: Runtime>(app: AppHandle<R>) -> CmdResult<OverlayGeometry> {
    set_overlay_visible(&app, true)
}

#[tauri::command]
pub fn overlay_hide<R: Runtime>(app: AppHandle<R>) -> CmdResult<OverlayGeometry> {
    set_overlay_visible(&app, false)
}

#[tauri::command]
pub fn overlay_set_target<R: Runtime>(
    app: AppHandle<R>,
    target: Option<OverlayTarget>,
) -> CmdResult<OverlayGeometry> {
    set_overlay_target(&app, &target.unwrap_or_default())
}

#[tauri::command]
pub fn overlay_geometry<R: Runtime>(app: AppHandle<R>) -> CmdResult<OverlayGeometry> {
    overlay_geometry_impl(&app)
}

// ───────────────────────────── tray ─────────────────────────────

const MODES: [(&str, &str); 3] = [("act", "Act"), ("guide", "Guide"), ("ask", "Ask")];
const AUTONOMIES: [&str; 3] = ["supervised", "semi", "full"];

/// "OpenDive 0.2.0": the tray's tooltip and the disabled first line of its menu; development builds
/// say so ("OpenDive 0.2.0 (dev)").
pub fn tray_version_label() -> String {
    let b = crate::buildinfo::get();
    if b.channel == "stable" {
        format!("{} {}", b.name, b.version)
    } else {
        format!("{} {} ({})", b.name, b.version, b.channel)
    }
}

/// Tray icon: the brand mark (64 px, transparent corners); falls back to the window icon.
fn tray_icon_image() -> Option<tauri::image::Image<'static>> {
    tauri::image::Image::from_bytes(include_bytes!("../../../../assets/brand/tray-icon.png")).ok()
}

pub fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let prefs = window_prefs(app);
    let lang = current_ui_language(app);
    let l = |k: &str| tray_label(lang, k);
    let toggle = MenuItem::with_id(app, "toggle_panel", l("hide"), true, None::<&str>)?;
    let always_on_top = CheckMenuItem::with_id(
        app,
        "always_on_top",
        l("always_on_top"),
        true,
        prefs.always_on_top,
        None::<&str>,
    )?;
    let modes: Vec<(String, CheckMenuItem<tauri::Wry>)> = MODES
        .iter()
        .map(|(id, _)| {
            CheckMenuItem::with_id(
                app,
                format!("mode:{id}"),
                l(id),
                true,
                *id == "act",
                None::<&str>,
            )
            .map(|c| (id.to_string(), c))
        })
        .collect::<tauri::Result<_>>()?;
    let mode_refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> = modes
        .iter()
        .map(|(_, c)| c as &dyn tauri::menu::IsMenuItem<tauri::Wry>)
        .collect();
    let mode_menu = Submenu::with_id_and_items(app, "mode", l("mode"), true, &mode_refs)?;
    // Autonomy: supervised / semi-autopilot / full autopilot (full asks in the panel before it turns on)
    let autonomies: Vec<(String, CheckMenuItem<tauri::Wry>)> = AUTONOMIES
        .iter()
        .map(|id| {
            CheckMenuItem::with_id(
                app,
                format!("autonomy:{id}"),
                l(id),
                true,
                *id == "semi",
                None::<&str>,
            )
            .map(|c| (id.to_string(), c))
        })
        .collect::<tauri::Result<_>>()?;
    let autonomy_refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> = autonomies
        .iter()
        .map(|(_, c)| c as &dyn tauri::menu::IsMenuItem<tauri::Wry>)
        .collect();
    let autonomy_menu =
        Submenu::with_id_and_items(app, "autonomy", l("autonomy"), true, &autonomy_refs)?;
    let pause = MenuItem::with_id(app, "pause", l("pause"), false, None::<&str>)?;
    let stop = MenuItem::with_id(app, "stop", l("stop"), false, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", l("settings"), true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", l("quit"), true, None::<&str>)?;
    // First line, disabled: which version this is. Not translated ("OpenDive 0.2.0" reads the same everywhere).
    let version = MenuItem::with_id(app, "version", tray_version_label(), false, None::<&str>)?;
    let sep0 = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(
        app,
        &[
            &version,
            &sep0,
            &toggle,
            &always_on_top,
            &mode_menu,
            &autonomy_menu,
            &sep1,
            &pause,
            &stop,
            &settings,
            &sep2,
            &quit,
        ],
    )?;

    // Linux (AppIndicator) never reports clicks on the icon and always opens the menu; on
    // Windows and macOS a left click toggles the panel and the menu is for the right click.
    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip(tray_version_label())
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let tauri::tray::TrayIconEvent::Click {
                button: tauri::tray::MouseButton::Left,
                button_state: tauri::tray::MouseButtonState::Up,
                ..
            } = event
            {
                panel_toggle_impl(tray.app_handle());
            }
        })
        .on_menu_event(|app, event| {
            let id = event.id.as_ref();
            match id {
                "toggle_panel" => {
                    panel_toggle_impl(app);
                }
                "always_on_top" => {
                    let on = state(app)
                        .tray
                        .lock()
                        .unwrap_or_else(|p| p.into_inner())
                        .as_ref()
                        .and_then(|t| t.always_on_top.is_checked().ok());
                    if let Some(on) = on {
                        let mut prefs = window_prefs(app);
                        prefs.always_on_top = on;
                        apply_window_prefs(app, prefs);
                        persist_always_on_top(app, on);
                    }
                }
                "settings" => open_settings(app, None),
                "quit" => app.exit(0),
                "pause" => {
                    let paused = state(app)
                        .tray
                        .lock()
                        .unwrap_or_else(|p| p.into_inner())
                        .as_ref()
                        .is_some_and(|t| t.paused);
                    let action = if paused { "resume" } else { "pause" };
                    let _ = app.emit_to(
                        PANEL,
                        EV_TRAY_ACTION,
                        serde_json::json!({ "action": action }),
                    );
                }
                "stop" => {
                    let _ = app.emit_to(
                        PANEL,
                        EV_TRAY_ACTION,
                        serde_json::json!({ "action": "stop" }),
                    );
                }
                m if m.starts_with("autonomy:") => {
                    let level = &m[9..];
                    // the check mark follows the setting the panel reports back (full may be cancelled)
                    let current = state(app)
                        .tray
                        .lock()
                        .unwrap_or_else(|p| p.into_inner())
                        .as_ref()
                        .map(|t| t.autonomy.clone())
                        .unwrap_or_else(|| "semi".into());
                    let _ = tray_apply(
                        app,
                        &TrayState {
                            autonomy: Some(current),
                            ..Default::default()
                        },
                    );
                    let _ = app.emit_to(
                        PANEL,
                        EV_TRAY_ACTION,
                        serde_json::json!({ "action": "autonomy", "level": level }),
                    );
                }
                m if m.starts_with("mode:") => {
                    let mode = &m[5..];
                    let _ = tray_apply(
                        app,
                        &TrayState {
                            mode: Some(mode.into()),
                            ..Default::default()
                        },
                    );
                    let _ = app.emit_to(
                        PANEL,
                        EV_TRAY_ACTION,
                        serde_json::json!({ "action": "mode", "mode": mode }),
                    );
                }
                _ => {}
            }
        });
    if let Some(icon) = tray_icon_image().or_else(|| app.default_window_icon().cloned()) {
        builder = builder.icon(icon);
    }
    builder.build(app)?;
    *state(app).tray.lock().unwrap_or_else(|p| p.into_inner()) = Some(TrayItems {
        toggle,
        always_on_top,
        mode_menu,
        modes,
        autonomy_menu,
        autonomies,
        pause,
        stop,
        settings,
        quit,
        lang,
        panel_visible: true,
        paused: false,
        autonomy: "semi".into(),
    });
    Ok(())
}

/// Keep the tray's "Show OpenDive" / "Hide" label in sync with the panel.
pub fn tray_sync_panel<R: Runtime>(app: &AppHandle<R>, visible: bool) {
    if let Some(t) = state(app)
        .tray
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .as_mut()
    {
        t.panel_visible = visible;
        let _ = t
            .toggle
            .set_text(tray_label(t.lang, if visible { "hide" } else { "show" }));
    }
}

/// Re-read the panel's real state (the user may have minimised or restored it from the dock).
pub fn tray_sync_panel_state<R: Runtime>(app: &AppHandle<R>) {
    if let Some(w) = app.get_webview_window(PANEL) {
        tray_sync_panel(app, panel_on_screen(&w));
    }
}

fn tray_sync_window_prefs<R: Runtime>(app: &AppHandle<R>, prefs: WindowPrefs) {
    if let Some(t) = state(app)
        .tray
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .as_ref()
    {
        let _ = t.always_on_top.set_checked(prefs.always_on_top);
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayState {
    pub mode: Option<String>,
    /// A task is running (enables Pause/Stop).
    pub acting: Option<bool>,
    pub paused: Option<bool>,
    /// Autonomy level in force ("supervised" / "semi" / "full").
    pub autonomy: Option<String>,
}

fn tray_apply<R: Runtime>(app: &AppHandle<R>, s: &TrayState) -> CmdResult<()> {
    let guard = state(app);
    let mut guard = guard.tray.lock().unwrap_or_else(|p| p.into_inner());
    let Some(t) = guard.as_mut() else {
        return Ok(());
    };
    if let Some(mode) = &s.mode {
        for (id, item) in &t.modes {
            item.set_checked(id == mode)?;
        }
    }
    if let Some(level) = &s.autonomy {
        t.autonomy = level.clone();
        for (id, item) in &t.autonomies {
            item.set_checked(id == level)?;
        }
    }
    if let Some(acting) = s.acting {
        t.pause.set_enabled(acting)?;
        t.stop.set_enabled(acting)?;
    }
    if let Some(paused) = s.paused {
        t.paused = paused;
        t.pause
            .set_text(tray_label(t.lang, if paused { "resume" } else { "pause" }))?;
    }
    Ok(())
}

/// The panel tells the tray what to show (current mode, task running, paused).
#[tauri::command]
pub fn tray_set_state<R: Runtime>(app: AppHandle<R>, state: TrayState) -> CmdResult<()> {
    tray_apply(&app, &state)
}

// ───────────────────────────── launch at login ─────────────────────────────

/// `general.launchAtLogin` from the UI's settings file (plugin-store `settings.json`
/// in the app data dir, key `settings`).
pub fn read_launch_at_login<R: Runtime>(app: &AppHandle<R>) -> Option<bool> {
    let p = app.path().app_data_dir().ok()?.join("settings.json");
    let v: serde_json::Value = serde_json::from_slice(&std::fs::read(p).ok()?).ok()?;
    v.pointer("/settings/general/launchAtLogin")?.as_bool()
}

pub fn apply_launch_at_login<R: Runtime>(app: &AppHandle<R>, enabled: bool) -> CmdResult<bool> {
    use tauri_plugin_autostart::ManagerExt;
    let al = app.autolaunch();
    let cur = al.is_enabled().unwrap_or(false);
    if cur != enabled {
        let r = if enabled { al.enable() } else { al.disable() };
        r.map_err(|e| CmdError::internal(format!("launch at login: {e}")))?;
        log::info!("launch at login -> {enabled}");
    }
    Ok(enabled)
}

pub fn sync_launch_at_login<R: Runtime>(app: &AppHandle<R>) {
    if let Some(want) = read_launch_at_login(app)
        && let Err(e) = apply_launch_at_login(app, want)
    {
        log::warn!("{e}");
    }
}

#[tauri::command]
pub fn app_launch_at_login<R: Runtime>(app: AppHandle<R>) -> CmdResult<bool> {
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch()
        .is_enabled()
        .map_err(|e| CmdError::internal(e.to_string()))
}

#[tauri::command]
pub fn app_set_launch_at_login<R: Runtime>(app: AppHandle<R>, enabled: bool) -> CmdResult<bool> {
    apply_launch_at_login(&app, enabled)
}

#[tauri::command]
pub fn app_quit<R: Runtime>(app: AppHandle<R>) {
    app.exit(0);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_window_is_placed_clear_of_the_panel() {
        let inside = |r: (i32, i32, u32, u32), a: (i32, i32, u32, u32)| {
            r.0 >= a.0
                && r.1 >= a.1
                && r.0 + r.2 as i32 <= a.0 + a.2 as i32
                && r.1 + r.3 as i32 <= a.1 + a.3 as i32
        };
        let min = (720, 517); // 720x480 + a 37 px title bar
        // GNOME 1920x1080 (top bar 32 px), compact panel top-centre: full size, below it
        let area = (0, 32, 1920, 1048);
        let panel = (740, 56, 440, 160);
        let r = settings_spot(panel, (980, 737), min, area).unwrap();
        assert_eq!((r.2, r.3), (980, 737));
        assert!(!rects_overlap(r, panel) && inside(r, area) && r.1 >= 56 + 160);
        // expanded panel (660 px): nothing fits below; beside it, a little narrower
        let panel = (740, 56, 440, 660);
        let r = settings_spot(panel, (980, 737), min, area).unwrap();
        assert!(!rects_overlap(r, panel) && inside(r, area));
        assert!(r.2 >= 720 && r.3 == 737, "{r:?}");
        // GNOME 1280x800, compact panel: below it, shorter
        let area = (0, 32, 1280, 768);
        let panel = (420, 56, 440, 160);
        let r = settings_spot(panel, (980, 737), min, area).unwrap();
        assert!(!rects_overlap(r, panel) && inside(r, area));
        assert_eq!(r.1, 56 + 160 + 12);
        assert!(r.3 >= 517);
        // GNOME 1280x800, expanded panel: no room anywhere (kept above the panel instead)
        assert_eq!(
            settings_spot((420, 56, 440, 660), (980, 737), min, area),
            None
        );
    }

    #[test]
    fn clamping_keeps_windows_on_screen() {
        let area = (0, 32, 1920, 1048);
        assert_eq!(clamp_into((100, 100), (460, 120), area), (100, 100));
        assert_eq!(clamp_into((-50, 0), (460, 120), area), (0, 32));
        assert_eq!(clamp_into((1800, 1050), (460, 120), area), (1460, 960));
        // Larger than the area: pinned to the top-left.
        assert_eq!(clamp_into((10, 10), (4000, 4000), area), (0, 32));
        // Secondary monitor with negative origin.
        assert_eq!(
            clamp_into((-3000, 5), (100, 100), (-1920, 0, 1920, 1080)),
            (-1920, 5)
        );
    }

    #[test]
    fn fitting_keeps_the_whole_rectangle_inside_the_work_area() {
        let area = (0, 32, 1920, 1048);
        // Collapsed panel dodged to the bottom, then expanded to 660 px: moves up.
        let (p, s) = fit_into((730, 1080 - 180 - 24), (440, 660), area);
        assert_eq!(s, (440, 660));
        assert_eq!(p, (730, 32 + 1048 - 660));
        // Already inside: untouched.
        assert_eq!(
            fit_into((100, 100), (440, 660), area),
            ((100, 100), (440, 660))
        );
        // Hanging off the right edge: moves left.
        assert_eq!(fit_into((1800, 100), (440, 180), area).0, (1480, 100));
        // Monitor shorter than the panel: shrink the height, pin to the top.
        let small = (0, 0, 1280, 600);
        assert_eq!(
            fit_into((500, 300), (440, 660), small),
            ((500, 0), (440, 600))
        );
        // Secondary monitor with a negative origin.
        let left = (-1920, 0, 1920, 1080);
        assert_eq!(fit_into((-100, 900), (440, 660), left).0, (-440, 420));
    }

    #[test]
    fn panel_dodges_only_when_over_the_target() {
        let area = (0, 0, 1920, 1080);
        let panel = (730, 24, 460, 580); // top-centre, expanded
        // Calculator button under the panel: move to the bottom, same column.
        assert_eq!(
            dodge_position(panel, area, &[(900, 300)], 16, 24),
            Some((730, 1080 - 580 - 24))
        );
        // Just inside the margin counts as hidden.
        assert!(dodge_position(panel, area, &[(1200, 100)], 16, 24).is_some());
        // Clear of the panel and the margin: nothing to do.
        assert_eq!(dodge_position(panel, area, &[(1300, 100)], 16, 24), None);
        assert_eq!(dodge_position(panel, area, &[(100, 700)], 16, 24), None);
        assert_eq!(dodge_position(panel, area, &[], 16, 24), None);
        // Panel already at the bottom: dodge to the top.
        let low = (730, 1080 - 120 - 24, 460, 120);
        assert_eq!(
            dodge_position(low, area, &[(900, 1000)], 16, 24),
            Some((730, 24))
        );
        // Drag from under the panel to the bottom spot: pick a corner that frees both points.
        let r = dodge_position(panel, area, &[(900, 300), (900, 900)], 16, 24).unwrap();
        for (x, y) in [(900, 300), (900, 900)] {
            assert!(!(x >= r.0 - 16 && x < r.0 + 476 && y >= r.1 - 16 && y < r.1 + 596));
        }
        // Stays on screen.
        assert!(r.0 >= 0 && r.1 >= 0 && r.0 + 460 <= 1920 && r.1 + 580 <= 1080);
    }

    #[test]
    fn window_prefs_default_to_on_top_and_in_taskbar() {
        let d = WindowPrefs::default();
        assert!(d.always_on_top && d.show_in_taskbar);
        // Old settings files have no `general.window`: defaults.
        assert_eq!(parse_window_prefs(&serde_json::json!({})), d);
        assert_eq!(
            parse_window_prefs(&serde_json::json!({ "general": { "theme": "dark" } })),
            d
        );
        // Wrong types fall back to the default of that field only.
        let p = parse_window_prefs(&serde_json::json!({
            "general": { "window": { "alwaysOnTop": "no", "showInTaskbar": false } }
        }));
        assert_eq!(
            p,
            WindowPrefs {
                always_on_top: true,
                show_in_taskbar: false
            }
        );
        let p = parse_window_prefs(&serde_json::json!({
            "general": { "window": { "alwaysOnTop": false } }
        }));
        assert!(!p.always_on_top && p.show_in_taskbar);
    }

    #[test]
    fn always_on_top_is_written_without_touching_the_rest() {
        let off = with_always_on_top(serde_json::json!({}), false);
        assert_eq!(
            off,
            serde_json::json!({ "general": { "window": { "alwaysOnTop": false } } })
        );
        let cur = serde_json::json!({
            "version": 1,
            "general": { "theme": "dark", "window": { "showInTaskbar": false, "alwaysOnTop": true } },
            "voice": { "engine": "pipeline" }
        });
        let next = with_always_on_top(cur.clone(), false);
        assert_eq!(
            next.pointer("/general/window/alwaysOnTop"),
            Some(&serde_json::json!(false))
        );
        assert_eq!(
            next.pointer("/general/window/showInTaskbar"),
            Some(&serde_json::json!(false))
        );
        assert_eq!(
            next.pointer("/general/theme"),
            cur.pointer("/general/theme")
        );
        assert_eq!(next.get("voice"), cur.get("voice"));
        // A malformed document is replaced by an object instead of panicking.
        let fixed = with_always_on_top(serde_json::json!({ "general": 3 }), true);
        assert_eq!(parse_window_prefs(&fixed), WindowPrefs::default());
    }

    #[test]
    fn tray_names_the_version() {
        let label = tray_version_label();
        let b = crate::buildinfo::get();
        assert!(
            label.starts_with(&format!("OpenDive {}", b.version)),
            "{label}"
        );
        assert_eq!(
            label.ends_with(&format!("({})", b.channel)),
            b.channel != "stable"
        );
    }

    #[test]
    fn tray_follows_the_interface_language() {
        let env = |v: &[&str]| v.iter().map(|s| Some(s.to_string())).collect::<Vec<_>>();
        let none: Vec<Option<String>> = vec![None, None, None, None];
        let fr_desktop = env(&["fr_FR:fr", "", "", "fr_FR.UTF-8"]);
        assert_eq!(ui_language(Some("fr"), false, &none), "fr");
        assert_eq!(ui_language(Some("fr"), true, &none), "fr");
        assert_eq!(ui_language(Some("en"), true, &fr_desktop), "en");
        // English by default on a French desktop: no settings file yet (fresh install)…
        assert_eq!(ui_language(None, false, &fr_desktop), "en");
        assert_eq!(
            ui_language(None, false, &[None, Some("fr_FR.UTF-8".into())]),
            "en"
        );
        // …and the pre-0.4.2 default `system` that the user never chose.
        assert_eq!(ui_language(Some("system"), false, &fr_desktop), "en");
        // A deliberate "Follow the system" follows the desktop.
        assert_eq!(ui_language(Some("system"), true, &fr_desktop), "fr");
        assert_eq!(
            ui_language(Some("system"), true, &[None, Some("fr_FR.UTF-8".into())]),
            "fr"
        );
        assert_eq!(
            ui_language(
                Some("system"),
                true,
                &[Some(String::new()), None, None, Some("C.UTF-8".into())]
            ),
            "en"
        );
        assert_eq!(
            ui_language(Some("system"), true, &env(&["de_DE.UTF-8"])),
            "de"
        );
        // a desktop language without a shipped translation: English
        assert_eq!(
            ui_language(Some("system"), true, &env(&["nl_NL.UTF-8"])),
            "en"
        );
        assert_eq!(ui_language(Some("system"), true, &none), "en");
        assert_eq!(ui_language(Some("xx"), true, &fr_desktop), "en");
        // any registered language (registry spelling), translated or not; LANGUAGE preferences
        assert_eq!(ui_language(Some("pt_br"), true, &none), "pt-BR");
        assert_eq!(ui_language(Some("ja"), false, &fr_desktop), "ja");
        assert_eq!(
            ui_language(Some("system"), true, &env(&["xx_YY:fr_FR:en"])),
            "fr"
        );
        // a shipped translation has its own tray labels; an unknown code falls back to English
        assert_eq!(tray_label("ja", "quit"), "OpenDive を終了");
        assert_eq!(tray_label("xx", "quit"), tray_label("en", "quit"));
        assert_eq!(tray_label("fr", "settings"), "Réglages…");
        assert_eq!(tray_label("en", "show"), "Show OpenDive");
        for k in [
            "hide",
            "show",
            "always_on_top",
            "mode",
            "act",
            "guide",
            "ask",
            "autonomy",
            "supervised",
            "semi",
            "full",
            "pause",
            "resume",
            "stop",
            "settings",
            "quit",
        ] {
            assert!(
                !tray_label("fr", k).is_empty() && !tray_label("en", k).is_empty(),
                "{k}"
            );
        }
    }

    #[test]
    fn union_of_monitors() {
        assert_eq!(
            rect_union(&[(0, 0, 1920, 1080), (1920, 0, 1280, 1024)]),
            (0, 0, 3200, 1080)
        );
        assert_eq!(
            rect_union(&[(0, 0, 100, 100), (-100, -50, 100, 100)]),
            (-100, -50, 200, 150)
        );
    }

    #[test]
    fn window_state_file_roundtrip() {
        let mut f = WindowStateFile::default();
        f.panel.insert("DP-1@0,0:1920x1080".into(), (10, 20));
        let s = serde_json::to_string(&f).unwrap();
        assert_eq!(serde_json::from_str::<WindowStateFile>(&s).unwrap(), f);
    }
}
