//! OpenDive desktop shell (Tauri v2): the Rust implementation of the TS
//! `Platform` contract (`packages/core/src/contracts/platform.ts`).
//!
//! Windows (declared in `tauri.conf.json`, one Vite app routed by label):
//! - `panel`    small frameless always-on-top floating bar (hosts the agent brain)
//! - `overlay`  transparent click-through layer (ghost cursor, annotations)
//! - `settings` regular decorated window
//!
//! Modules: `secrets`, `history`, `skills_fs`, `system`, `shortcuts`, `cli`,
//! `windows` (panel/overlay/settings/tray/autostart), `focus`, `native/*`
//! (od-screen, od-input, od-a11y, od-audio), `selftest`.

pub mod applog;
pub mod buildinfo;
pub mod cli;
#[cfg(target_os = "linux")]
pub mod desktop_entry;
pub mod error;
pub mod focus;
pub mod gnome_keys;
pub mod history;
pub mod i18n;
pub mod native;
pub mod platform_env;
pub mod secrets;
pub mod selftest;
pub mod shortcuts;
pub mod skills_fs;
pub mod system;
pub mod windows;

use std::sync::Arc;
use tauri::{AppHandle, Listener, LogicalSize, Manager, webview::PageLoadEvent};
use windows::{OVERLAY, PANEL, PANEL_SIZE, SETTINGS};

#[derive(serde::Serialize)]
pub struct Pong {
    pub message: String,
    pub version: String,
    pub os: String,
    pub crates: [&'static str; 4],
}

/// IPC smoke test, called from the panel page.
#[tauri::command]
fn ping(app: AppHandle, message: Option<String>) -> Pong {
    Pong {
        message: format!("pong: {}", message.unwrap_or_default()),
        version: app.package_info().version.to_string(),
        os: std::env::consts::OS.to_string(),
        crates: [
            od_screen::CRATE_NAME,
            od_input::CRATE_NAME,
            od_a11y::CRATE_NAME,
            od_audio::CRATE_NAME,
        ],
    }
}

/// `OPENDIVE_DEBUG_OVERLAY=1`: show the overlay at startup with a visible frame.
fn debug_overlay() -> bool {
    std::env::var("OPENDIVE_DEBUG_OVERLAY").is_ok_and(|v| v == "1")
}

/// Test sandboxes only (`OPENDIVE_SANDBOX=1` + `OPENDIVE_DEBUG_INPUT=1`): log where every pointer
/// press lands in the page (client and screen coordinates, element), to compare with the point
/// the test injected through the compositor.
fn debug_input() -> bool {
    std::env::var("OPENDIVE_SANDBOX").is_ok_and(|v| v == "1")
        && std::env::var("OPENDIVE_DEBUG_INPUT").is_ok_and(|v| v == "1")
}

const DEBUG_INPUT_JS: &str = r#"(() => {
  const win = new URLSearchParams(location.search).get('window') || '?';
  const log = (m) => window.__TAURI_INTERNALS__.invoke('log_from_webview', { level: 'info', scope: `input:${win}`, message: m }).catch(() => {});
  for (const t of ['pointerdown', 'click']) {
    window.addEventListener(t, (e) => {
      const el = e.target instanceof Element ? e.target.closest('[aria-label],button,[role]') || e.target : null;
      const name = el ? (el.getAttribute('aria-label') || el.tagName) : '?';
      log(`${t} client=${Math.round(e.clientX)},${Math.round(e.clientY)} screen=${Math.round(e.screenX)},${Math.round(e.screenY)} inner=${innerWidth}x${innerHeight} on "${name}"`);
    }, true);
  }
  window.addEventListener('resize', () => log(`resize inner=${innerWidth}x${innerHeight}`));
  // Keyboard focus (scripts/focus-stress.sh): who has it inside the page, and every key press.
  const desc = (el) => !el ? 'none' : `${el.tagName}${el.getAttribute && el.getAttribute('aria-label') ? `[${el.getAttribute('aria-label')}]` : ''}`;
  let last = '';
  const state = (why) => {
    const s = `doc=${document.hasFocus() ? 1 : 0} active=${desc(document.activeElement)}`;
    if (s !== last || why !== 'poll') { last = s; log(`focus-state ${why} ${s}`); }
  };
  for (const t of ['focus', 'blur']) window.addEventListener(t, () => state(`window-${t}`));
  window.addEventListener('focusin', () => state('focusin'), true);
  window.addEventListener('keydown', (e) => log(`keydown key=${e.key.length === 1 ? 'char' : e.key} on=${desc(e.target)} doc=${document.hasFocus() ? 1 : 0}`), true);
  setInterval(() => state('poll'), 100);
  state('load');
})();"#;

/// The panel has been shown once at start (or the app was started with `--hide`).
static PANEL_STARTED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// First show of the panel: when its page has loaded (or after the fallback delay), once.
fn show_panel_at_start<R: tauri::Runtime>(app: &AppHandle<R>) {
    if PANEL_STARTED.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    if let Some(panel) = app.get_webview_window(PANEL) {
        if panel.is_visible().unwrap_or(false) {
            return; // already shown (`--show` on the command line)
        }
        let _ = windows::place_panel(&panel);
        let _ = panel.show();
        // Mapped from the event loop (not from `setup`), the window manager may ignore the position
        // set while unmapped (openbox put the panel at 0,0): place it again once mapped.
        let _ = windows::place_panel(&panel);
        let _ = panel.set_focus();
        // GNOME may map it "needing attention" without the keyboard: ask like a pager.
        windows::activate_panel_until_focused(&panel);
        log::debug!("panel shown (start)");
    }
}

/// Built-in skills: bundled resource `skills/`, or the repo folder in dev builds.
fn builtin_skills_dir(app: &AppHandle) -> Option<std::path::PathBuf> {
    if let Some(p) = std::env::var_os("OPENDIVE_BUILTIN_SKILLS_DIR") {
        return Some(p.into());
    }
    if let Ok(r) = app.path().resource_dir() {
        let p = r.join("skills");
        if p.is_dir() {
            return Some(p);
        }
    }
    let dev = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../skills");
    dev.is_dir().then(|| dev.canonicalize().unwrap_or(dev))
}

fn init_state(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let config = app.path().app_config_dir()?;
    let data = app.path().app_data_dir()?;
    // The log file exists however the app is started (dock, autostart, terminal).
    match app
        .path()
        .app_log_dir()
        .map_err(|e| std::io::Error::other(e.to_string()))
        .and_then(|d| applog::open(&d))
    {
        Ok(p) => log::info!("log file: {}", p.display()),
        Err(e) => log::warn!("log file unavailable: {e}"),
    }
    // "OpenDive turned the desktop accessibility flag on" survives a crash (see `RunEvent::Exit`).
    od_a11y::set_platform_flag_marker(data.join("a11y-flag-turned-on"));
    app.manage::<secrets::SecretsState>(Arc::new(secrets::Secrets::new(config.clone())));
    app.manage::<history::HistoryState>(Arc::new(history::History::open(
        &data.join("history.sqlite3"),
    )?));
    app.manage::<skills_fs::SkillsState>(Arc::new(skills_fs::SkillsFs {
        user_dir: config.join("skills"),
        builtin_dir: builtin_skills_dir(app),
    }));
    // (windows::WindowsState is managed by the builder in `run`: it is needed before `setup`.)
    app.manage::<native::screen::ScreenHandle>(Arc::default());
    app.manage::<native::input::InputHandle>(Arc::default());
    app.manage::<native::audio::AudioHandle>(native::audio::init(app)?);
    shortcuts::init(app);
    Ok(())
}

/// stderr + rotating log file (`applog`): `OPENDIVE_LOG=debug|info|warn|error` (default `info` for
/// OpenDive's own crates, `warn` for dependencies).
fn init_logger() {
    applog::init();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    init_logger();
    // First line of every run (the log file's header carries it too, see `applog::open`).
    eprintln!("{}", buildinfo::get().line);
    let mut builder = tauri::Builder::default();

    // Must be the first plugin: a second launch is forwarded here (CLI flags).
    #[cfg(desktop)]
    {
        builder = builder
            .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
                let actions = cli::parse(args.get(1..).unwrap_or_default());
                cli::dispatch(app, actions, true);
            }))
            .plugin(tauri_plugin_global_shortcut::Builder::new().build())
            .plugin(tauri_plugin_autostart::init(
                tauri_plugin_autostart::MacosLauncher::LaunchAgent,
                Some(vec!["--hide"]),
            ));
    }
    // Pin the window class (dock / Alt-Tab launcher matching) once GTK is up, before any window.
    #[cfg(target_os = "linux")]
    {
        builder = builder.plugin(platform_env::window_class_plugin());
    }

    builder
        // Managed at build time, not in `setup`: on Windows the windows of tauri.conf.json are
        // created (and their window / page-load events delivered) before `setup` runs, and those
        // handlers read this state. Managed in `setup`, the app aborted at start on windows-latest
        // ("state() called before manage() for WindowsState").
        .manage(windows::WindowsState::default())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_http::init())
        .invoke_handler(tauri::generate_handler![
            ping,
            // version and build (every place that shows them)
            buildinfo::app_build_info,
            buildinfo::app_runtime_info,
            // secrets
            secrets::secrets_get,
            secrets::secrets_set,
            secrets::secrets_delete,
            secrets::secrets_backend,
            // history
            history::history_append_audit,
            history::history_audit,
            history::history_upsert_session,
            history::history_sessions,
            history::history_clear,
            // skills
            skills_fs::skills_list,
            skills_fs::skills_write,
            skills_fs::skills_delete,
            skills_fs::skills_read_resource,
            skills_fs::skills_import,
            skills_fs::skills_user_dir,
            // system
            system::system_os,
            system::system_permissions,
            system::system_request_permission,
            system::system_open_permission_settings,
            system::system_read_clipboard,
            system::system_write_clipboard,
            system::system_notify,
            shortcuts::system_set_shortcuts,
            shortcuts::system_bind_portal_shortcuts,
            shortcuts::system_shortcuts_status,
            shortcuts::system_shortcuts_ready,
            // windows, tray, app
            windows::panel_show,
            windows::panel_hide,
            windows::panel_toggle,
            windows::panel_is_visible,
            windows::panel_claim_keyboard,
            windows::panel_is_minimized,
            windows::panel_minimize,
            windows::panel_set_always_on_top,
            windows::panel_resize,
            windows::panel_reposition,
            windows::settings_open,
            windows::settings_close,
            windows::overlay_show,
            windows::overlay_hide,
            windows::overlay_set_target,
            windows::overlay_geometry,
            windows::tray_set_state,
            windows::app_launch_at_login,
            windows::app_set_launch_at_login,
            windows::app_quit,
            focus::focus_previous_window,
            focus::focus_restore_previous,
            focus::focus_task_state,
            gnome_keys::system_gnome_shortcut,
            // native: screen
            native::screen::screen_capture,
            native::screen::screen_probe_change,
            native::screen::screen_displays,
            native::screen::screen_backend,
            // native: input / apps
            native::input::input_perform,
            native::input::input_cursor_position,
            native::input::input_cancel,
            native::input::input_watch_start,
            native::input::input_watch_stop,
            native::input::apps_windows,
            native::input::apps_active_window,
            native::input::apps_focus,
            native::input::apps_launch,
            native::input::apps_installed,
            // native: a11y
            native::a11y::a11y_available,
            native::a11y::a11y_snapshot,
            native::a11y::a11y_page_text,
            native::a11y::a11y_activate_item,
            // app log file (Settings → About, agent step lines)
            applog::app_log,
            applog::app_log_path,
            // native: audio
            native::audio::audio_input_devices,
            native::audio::audio_output_devices,
            native::audio::audio_start_capture,
            native::audio::audio_stop_capture,
            native::audio::audio_play,
            native::audio::audio_stop_playback,
            native::audio::audio_local_transcribe,
            native::audio::audio_local_synthesize,
            native::audio::audio_local_models,
            native::audio::audio_download_local_model,
            native::audio::audio_delete_local_model,
            native::audio::audio_probe_input,
            native::audio::audio_set_isolation,
            native::audio::log_from_webview,
            // self-test
            selftest::selftest_config,
            selftest::selftest_log,
            selftest::selftest_finish,
        ])
        .on_page_load(|webview, payload| {
            if payload.event() != PageLoadEvent::Finished {
                return;
            }
            if webview.label() == OVERLAY && debug_overlay() {
                let _ = webview.eval("document.documentElement.dataset.debug = '1'");
            }
            if debug_input() {
                let _ = webview.eval(DEBUG_INPUT_JS);
            }
            // GTK may map the frameless panel taller than requested (natural
            // size of the webview); re-apply the size once content exists.
            if webview.label() == PANEL
                && let Some(w) = webview.app_handle().get_webview_window(PANEL)
            {
                let _ = w.set_size(LogicalSize::new(PANEL_SIZE.0, PANEL_SIZE.1));
                if w.is_visible().unwrap_or(false) {
                    let _ = windows::place_panel(&w);
                }
                show_panel_at_start(webview.app_handle());
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();
            init_state(&handle)?;
            if let Some(panel) = handle.get_webview_window(PANEL) {
                windows::place_panel(&panel)?;
                // The panel is created hidden (tauri.conf.json) and shown once its page has loaded
                // (`show_panel_at_start`). tao maps a window created visible BEFORE it removes the
                // decorations, so Mutter (GNOME, XWayland) first manages the frameless panel as
                // decorated and asks its frames client for a title bar; the frame it then drops
                // left the panel with a stale input region: visible, but every click went through
                // it to the window below (seen in the GNOME sandbox, `MUTTER_DEBUG=x11,window-ops`).
                // Mapped after the hints are set, Mutter never sees it decorated. And mapped only
                // when the page can take keys: a window shown before that dropped whatever the user
                // typed at once (scripts/focus-stress.sh `cold`: 0/20 before); the page keeps the
                // keys typed while it boots for the composer (index.html, typeahead.ts).
                let start_hidden = cli::parse(&std::env::args().skip(1).collect::<Vec<_>>())
                    .iter()
                    .any(|a| matches!(a, cli::CliAction::Hide));
                if start_hidden {
                    PANEL_STARTED.store(true, std::sync::atomic::Ordering::SeqCst);
                } else {
                    // Never wait for ever: a page that does not finish loading still gets a window.
                    let h = handle.clone();
                    let _ = std::thread::Builder::new()
                        .name("od-panel-first-show".into())
                        .spawn(move || {
                            std::thread::sleep(std::time::Duration::from_secs(5));
                            show_panel_at_start(&h);
                        });
                }
            }
            if let Some(overlay) = handle.get_webview_window(OVERLAY) {
                windows::init_overlay(&overlay)?;
                // Debug/e2e aid: show the overlay (with a red frame, see on_page_load).
                if debug_overlay() {
                    overlay.show()?;
                }
            }
            windows::apply_window_icons(&handle);
            windows::build_tray(&handle)?;
            // `general.window`: always on top / taskbar, from the settings file (defaults: on).
            windows::sync_window_prefs(&handle);
            focus::start();
            // `kill` (SIGTERM) or Ctrl+C: quit like the tray's Quit, so `RunEvent::Exit` runs
            // (the desktop accessibility flag OpenDive turned on is put back there).
            #[cfg(unix)]
            {
                let h = handle.clone();
                tauri::async_runtime::spawn(async move {
                    use tokio::signal::unix::{SignalKind, signal};
                    let (Ok(mut term), Ok(mut int)) = (
                        signal(SignalKind::terminate()),
                        signal(SignalKind::interrupt()),
                    ) else {
                        return;
                    };
                    tokio::select! {
                        _ = term.recv() => log::info!("SIGTERM: quitting"),
                        _ = int.recv() => log::info!("SIGINT: quitting"),
                    }
                    h.exit(0);
                });
            }
            #[cfg(target_os = "linux")]
            {
                // AppImage: install the launcher + icons the shell needs to show the dock icon.
                let _ = std::thread::spawn(desktop_entry::integrate_appimage_at_startup);
                system::set_wayland_permission_probe(system::gnome_permission_probe);
                // Resolve the native backend off the main thread (D-Bus probe, no session).
                let _ = std::thread::spawn(system::native_backend);
            }

            // Launch at login follows `general.launchAtLogin` of the UI's settings file.
            windows::sync_launch_at_login(&handle);
            let h = handle.clone();
            handle.listen_any("od://settings/changed", move |_| {
                windows::sync_launch_at_login(&h);
                windows::sync_window_prefs(&h);
            });
            let h = handle.clone();
            handle.listen_any("od://ui/bus", move |e| {
                if e.payload().contains("\"settings-changed\"") {
                    windows::sync_launch_at_login(&h);
                    windows::sync_window_prefs(&h);
                }
            });

            // CLI flags on first launch (same as when forwarded by single-instance).
            let args: Vec<String> = std::env::args().skip(1).collect();
            cli::dispatch(&handle, cli::parse(&args), false);

            if selftest::output_path().is_some() {
                selftest::start_watchdog(&handle);
            }
            Ok(())
        })
        .on_window_event(|window, event| match event {
            // Closing the panel or the settings only hides them; the app lives in the tray.
            tauri::WindowEvent::CloseRequested { api, .. }
                if window.label() == SETTINGS || window.label() == PANEL =>
            {
                api.prevent_close();
                if window.label() == PANEL {
                    windows::panel_set_visible(window.app_handle(), false);
                } else {
                    let _ = window.hide();
                    windows::settings_hidden(window.app_handle());
                }
            }
            tauri::WindowEvent::Moved(pos) if window.label() == PANEL => {
                windows::on_panel_moved(window, *pos)
            }
            tauri::WindowEvent::Resized(_) if window.label() == PANEL => {
                windows::on_panel_resized(window.app_handle())
            }
            // Minimised / restored from the dock: keep the tray's Show/Hide label truthful.
            tauri::WindowEvent::Focused(_) if window.label() == PANEL => {
                windows::tray_sync_panel_state(window.app_handle())
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, event| {
            if let tauri::RunEvent::Exit = event {
                // The desktop accessibility flag OpenDive turned on is saved in the desktop
                // settings: put it back (a crash leaves a marker the next run cleans up).
                if od_a11y::restore_platform_flag() {
                    log::info!("accessibility flag restored on exit");
                }
            }
        });
}
