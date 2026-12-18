//! System services: OS info, permissions, clipboard, notifications.
//! Global shortcuts live in `shortcuts.rs`, CLI flags in `cli.rs`.

use crate::error::{CmdError, CmdResult, blocking};
use serde::{Deserialize, Serialize};
use std::sync::RwLock;
use tauri::AppHandle;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OsInfo {
    pub platform: &'static str,
    pub version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_type: Option<&'static str>,
    /// Linux: native capture/input backend that will be used (`x11`, `gnome-wayland`), or
    /// `unsupported` (Wayland compositor other than GNOME). Cheap probe, opens no session.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub native_backend: Option<&'static str>,
    /// What the native layer can do in this session (for the UI to explain limits).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub capabilities: Option<NativeCapabilities>,
    /// Test sandboxes only (`OPENDIVE_SANDBOX=1`): `OPENDIVE_TEST_URL_REWRITE="<prefix>=><prefix>"`
    /// makes the web layer send requests for the first URL prefix to the second one (real-provider
    /// e2e runs: the profile keeps the provider's real base URL, a local relay adds the real key).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub test_url_rewrite: Option<[String; 2]>,
}

/// See [`OsInfo::test_url_rewrite`]. Never active outside the test sandboxes.
fn test_url_rewrite() -> Option<[String; 2]> {
    if std::env::var("OPENDIVE_SANDBOX").as_deref() != Ok("1") {
        return None;
    }
    let v = std::env::var("OPENDIVE_TEST_URL_REWRITE").ok()?;
    let (from, to) = v.split_once("=>")?;
    let (from, to) = (from.trim(), to.trim());
    let local = to.starts_with("http://127.0.0.1:") || to.starts_with("http://localhost:");
    (!from.is_empty() && local).then(|| [from.to_string(), to.to_string()])
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeCapabilities {
    /// Typing by the user is detected during a task (takeover). False on GNOME Wayland.
    pub keyboard_takeover: bool,
    pub mouse_takeover: bool,
    /// The active window / window list are known (app allow/deny lists, `focus_window`).
    pub window_list: bool,
    /// Only the primary monitor is captured/controlled.
    pub primary_monitor_only: bool,
    /// OpenDive's own windows can be removed from screenshots.
    pub hide_self: bool,
    /// GNOME shows its "screen is being shared" indicator while the agent works.
    pub sharing_indicator: bool,
    /// Characters the keyboard layout cannot type are pasted through the clipboard.
    pub clipboard_typing_fallback: bool,
}

/// Native backend chosen by od-screen for this session (same rules, no session created).
#[cfg(target_os = "linux")]
pub fn native_backend() -> &'static str {
    static B: std::sync::OnceLock<&'static str> = std::sync::OnceLock::new();
    B.get_or_init(
        || match od_screen::linux_backend("OPENDIVE_SCREEN_BACKEND") {
            Ok(od_screen::LinuxBackend::X11) => "x11",
            Ok(od_screen::LinuxBackend::GnomeWayland) => "gnome-wayland",
            Err(_) => "unsupported",
        },
    )
}

#[cfg(target_os = "linux")]
fn capabilities(backend: &str) -> NativeCapabilities {
    let gnome = backend == "gnome-wayland";
    NativeCapabilities {
        keyboard_takeover: !gnome,
        mouse_takeover: true,
        window_list: !gnome,
        primary_monitor_only: gnome,
        hide_self: !gnome,
        sharing_indicator: gnome,
        clipboard_typing_fallback: gnome,
    }
}

/// Registered at startup: on Wayland, report what the GNOME backend gives without a dialog.
#[cfg(target_os = "linux")]
pub fn gnome_permission_probe(kind: PermissionKind) -> Option<PermissionStatus> {
    use PermissionKind::*;
    use PermissionState::*;
    if !matches!(kind, ScreenCapture | InputControl) {
        return None;
    }
    Some(match native_backend() {
        "gnome-wayland" => status(
            kind,
            Granted,
            Some(
                "GNOME (Mutter remote desktop): no dialog needed. GNOME shows its screen-sharing indicator while OpenDive works; only the primary monitor is used.",
            ),
        ),
        "x11" => status(
            kind,
            NotNeeded,
            Some("Forced to the X11 backend: only XWayland apps can be seen and controlled."),
        ),
        _ => status(
            kind,
            Unknown,
            Some(
                "Only GNOME is supported on Wayland for now. Start OpenDive with OPENDIVE_NATIVE_BACKEND=x11 to control XWayland apps only, or use an X11 session.",
            ),
        ),
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PermissionKind {
    ScreenCapture,
    InputControl,
    Accessibility,
    Microphone,
}

pub const ALL_PERMISSIONS: [PermissionKind; 4] = [
    PermissionKind::ScreenCapture,
    PermissionKind::InputControl,
    PermissionKind::Accessibility,
    PermissionKind::Microphone,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum PermissionState {
    Granted,
    Denied,
    Unknown,
    NotNeeded,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PermissionStatus {
    pub kind: PermissionKind,
    pub state: PermissionState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
}

fn status(kind: PermissionKind, state: PermissionState, hint: Option<&str>) -> PermissionStatus {
    PermissionStatus {
        kind,
        state,
        hint: hint.map(str::to_string),
    }
}

/// The *desktop* session type (not the GDK backend we force: on GNOME Wayland
/// OpenDive itself runs through XWayland, but capture/input must still go
/// through Wayland-capable paths).
pub fn session_type() -> Option<&'static str> {
    if !cfg!(target_os = "linux") {
        return None;
    }
    match std::env::var("XDG_SESSION_TYPE").as_deref() {
        Ok("wayland") => Some("wayland"),
        Ok("x11") => Some("x11"),
        _ if std::env::var_os("WAYLAND_DISPLAY").is_some() => Some("wayland"),
        _ if std::env::var_os("DISPLAY").is_some() => Some("x11"),
        _ => None,
    }
}

pub fn os_info() -> OsInfo {
    let platform = match std::env::consts::OS {
        "macos" => "macos",
        "windows" => "windows",
        _ => "linux",
    };
    #[cfg(target_os = "linux")]
    let (native_backend, capabilities) = {
        let b = native_backend();
        (Some(b), Some(capabilities(b)))
    };
    #[cfg(not(target_os = "linux"))]
    let (native_backend, capabilities) = (None, None);
    OsInfo {
        platform,
        version: tauri_plugin_os::version().to_string(),
        session_type: session_type(),
        native_backend,
        capabilities,
        test_url_rewrite: test_url_rewrite(),
    }
}

// ───────────────────────────── Wayland hook ─────────────────────────────

/// On Wayland the native crates know best (Mutter ScreenCast / RemoteDesktop,
/// portals). They register a probe here; until then we report `unknown`.
pub type PermissionProbe = fn(PermissionKind) -> Option<PermissionStatus>;
static WAYLAND_PROBE: RwLock<Option<PermissionProbe>> = RwLock::new(None);

pub fn set_wayland_permission_probe(p: PermissionProbe) {
    *WAYLAND_PROBE.write().unwrap_or_else(|e| e.into_inner()) = Some(p);
}

// ───────────────────────────── per-OS permission logic ─────────────────────────────

#[cfg(target_os = "linux")]
fn permission(kind: PermissionKind) -> PermissionStatus {
    use PermissionKind::*;
    use PermissionState::*;
    if session_type() == Some("wayland") {
        if let Some(p) = *WAYLAND_PROBE.read().unwrap_or_else(|e| e.into_inner())
            && let Some(s) = p(kind)
        {
            return s;
        }
        return match kind {
            ScreenCapture => status(
                kind,
                Unknown,
                Some(
                    "Wayland: the desktop may ask you to allow screen sharing the first time OpenDive looks at the screen.",
                ),
            ),
            InputControl => status(
                kind,
                Unknown,
                Some(
                    "Wayland: the desktop may ask you to allow remote control the first time OpenDive moves the mouse or types.",
                ),
            ),
            Accessibility => status(
                kind,
                NotNeeded,
                Some(
                    "Uses the AT-SPI accessibility bus; no permission needed (apps must have accessibility support).",
                ),
            ),
            Microphone => status(
                kind,
                NotNeeded,
                Some("Check the input device and volume in Settings > Sound."),
            ),
        };
    }
    match kind {
        ScreenCapture | InputControl => {
            status(kind, NotNeeded, Some("X11 sessions need no permission."))
        }
        Accessibility => status(kind, NotNeeded, Some("Uses the AT-SPI accessibility bus.")),
        Microphone => status(
            kind,
            NotNeeded,
            Some("Check the input device and volume in your sound settings."),
        ),
    }
}

#[cfg(target_os = "windows")]
fn permission(kind: PermissionKind) -> PermissionStatus {
    use PermissionKind::*;
    use PermissionState::*;
    match kind {
        ScreenCapture => status(kind, NotNeeded, None),
        InputControl => status(
            kind,
            NotNeeded,
            Some(
                "Windows blocks input to apps running as administrator unless OpenDive also runs as administrator.",
            ),
        ),
        Accessibility => status(
            kind,
            NotNeeded,
            Some("Uses UI Automation; elevated apps may expose less."),
        ),
        Microphone => status(
            kind,
            Unknown,
            Some(
                "Settings > Privacy & security > Microphone: allow desktop apps to access your microphone.",
            ),
        ),
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::{c_char, c_void};

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        pub fn CGPreflightScreenCaptureAccess() -> bool;
        pub fn CGRequestScreenCaptureAccess() -> bool;
    }
    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        pub fn AXIsProcessTrusted() -> bool;
    }
    #[link(name = "AVFoundation", kind = "framework")]
    unsafe extern "C" {
        static AVMediaTypeAudio: *mut c_void;
    }
    #[link(name = "objc")]
    unsafe extern "C" {
        fn objc_getClass(name: *const c_char) -> *mut c_void;
        fn sel_registerName(name: *const c_char) -> *mut c_void;
        fn objc_msgSend();
    }

    /// AVAuthorizationStatus: 0 notDetermined, 1 restricted, 2 denied, 3 authorized.
    pub fn mic_status() -> isize {
        unsafe {
            let cls = objc_getClass(c"AVCaptureDevice".as_ptr());
            if cls.is_null() {
                return 0;
            }
            let sel = sel_registerName(c"authorizationStatusForMediaType:".as_ptr());
            let send: unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void) -> isize =
                std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
            send(cls, sel, AVMediaTypeAudio)
        }
    }
}

#[cfg(target_os = "macos")]
fn permission(kind: PermissionKind) -> PermissionStatus {
    use PermissionKind::*;
    use PermissionState::*;
    let granted = |ok: bool| if ok { Granted } else { Denied };
    match kind {
        ScreenCapture => status(
            kind,
            granted(unsafe { mac::CGPreflightScreenCaptureAccess() }),
            Some(
                "System Settings > Privacy & Security > Screen & System Audio Recording: enable OpenDive, then restart it.",
            ),
        ),
        InputControl | Accessibility => status(
            kind,
            granted(unsafe { mac::AXIsProcessTrusted() }),
            Some("System Settings > Privacy & Security > Accessibility: enable OpenDive."),
        ),
        Microphone => {
            let st = match mac::mic_status() {
                3 => Granted,
                1 | 2 => Denied,
                _ => Unknown,
            };
            status(
                kind,
                st,
                Some("System Settings > Privacy & Security > Microphone: enable OpenDive."),
            )
        }
    }
}

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
fn permission(kind: PermissionKind) -> PermissionStatus {
    status(kind, PermissionState::Unknown, None)
}

fn request(kind: PermissionKind) -> PermissionStatus {
    #[cfg(target_os = "macos")]
    if kind == PermissionKind::ScreenCapture {
        // Shows the system prompt once; afterwards the user must use Settings.
        unsafe { mac::CGRequestScreenCaptureAccess() };
    }
    permission(kind)
}

/// URL or command that opens the relevant system settings pane.
pub fn settings_target(kind: PermissionKind) -> Option<SettingsTarget> {
    use PermissionKind::*;
    if cfg!(target_os = "macos") {
        let pane = match kind {
            ScreenCapture => "Privacy_ScreenCapture",
            InputControl | Accessibility => "Privacy_Accessibility",
            Microphone => "Privacy_Microphone",
        };
        return Some(SettingsTarget::Url(format!(
            "x-apple.systempreferences:com.apple.preference.security?{pane}"
        )));
    }
    if cfg!(target_os = "windows") {
        let page = match kind {
            Microphone => "ms-settings:privacy-microphone",
            ScreenCapture => "ms-settings:privacy-graphicscaptureprogrammatic",
            InputControl | Accessibility => "ms-settings:easeofaccess",
        };
        return Some(SettingsTarget::Url(page.into()));
    }
    let desktop = std::env::var("XDG_CURRENT_DESKTOP")
        .unwrap_or_default()
        .to_ascii_lowercase();
    if desktop.contains("gnome") || desktop.contains("unity") || desktop.contains("ubuntu") {
        let panel = match kind {
            Microphone => "sound",
            Accessibility => "universal-access",
            ScreenCapture | InputControl => "privacy",
        };
        return Some(SettingsTarget::Command(
            "gnome-control-center".into(),
            vec![panel.into()],
        ));
    }
    if desktop.contains("kde") {
        let module = match kind {
            Microphone => "kcm_pulseaudio",
            _ => "kcm_access",
        };
        return Some(SettingsTarget::Command(
            "systemsettings".into(),
            vec![module.into()],
        ));
    }
    None
}

#[derive(Debug, PartialEq)]
pub enum SettingsTarget {
    Url(String),
    Command(String, Vec<String>),
}

// ───────────────────────────── commands ─────────────────────────────

#[tauri::command]
pub fn system_os() -> OsInfo {
    os_info()
}

#[tauri::command]
pub async fn system_permissions() -> CmdResult<Vec<PermissionStatus>> {
    blocking(|| Ok(ALL_PERMISSIONS.iter().map(|k| permission(*k)).collect())).await
}

#[tauri::command]
pub async fn system_request_permission(kind: PermissionKind) -> CmdResult<PermissionStatus> {
    blocking(move || Ok(request(kind))).await
}

#[tauri::command]
pub fn system_open_permission_settings(app: AppHandle, kind: PermissionKind) -> CmdResult<()> {
    use tauri_plugin_opener::OpenerExt;
    match settings_target(kind) {
        Some(SettingsTarget::Url(u)) => app
            .opener()
            .open_url(u, None::<&str>)
            .map_err(|e| CmdError::internal(e.to_string())),
        Some(SettingsTarget::Command(cmd, args)) => {
            std::process::Command::new(&cmd)
                .args(&args)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .map_err(|e| CmdError::unsupported(format!("could not start {cmd}: {e}")))?;
            Ok(())
        }
        None => Err(CmdError::unsupported(
            "open your desktop's system settings to change this permission",
        )),
    }
}

#[tauri::command]
pub fn system_read_clipboard(app: AppHandle) -> CmdResult<String> {
    use tauri_plugin_clipboard_manager::ClipboardExt;
    // An empty clipboard (or non-text content) reads as "".
    Ok(app.clipboard().read_text().unwrap_or_default())
}

#[tauri::command]
pub fn system_write_clipboard(app: AppHandle, text: String) -> CmdResult<()> {
    use tauri_plugin_clipboard_manager::ClipboardExt;
    app.clipboard()
        .write_text(text)
        .map_err(|e| CmdError::internal(format!("clipboard: {e}")))
}

#[tauri::command]
pub fn system_notify(app: AppHandle, title: String, body: String) -> CmdResult<()> {
    use tauri_plugin_notification::NotificationExt;
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|e| CmdError::internal(format!("notification: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permission_kinds_serialize_like_the_contract() {
        let s = status(
            PermissionKind::ScreenCapture,
            PermissionState::NotNeeded,
            None,
        );
        assert_eq!(
            serde_json::to_string(&s).unwrap(),
            r#"{"kind":"screen-capture","state":"not-needed"}"#
        );
        let k: PermissionKind = serde_json::from_str("\"input-control\"").unwrap();
        assert_eq!(k, PermissionKind::InputControl);
    }

    #[test]
    fn every_permission_has_a_status() {
        for k in ALL_PERMISSIONS {
            assert_eq!(permission(k).kind, k);
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn wayland_probe_hook_is_used() {
        fn probe(k: PermissionKind) -> Option<PermissionStatus> {
            (k == PermissionKind::Microphone).then(|| status(k, PermissionState::Granted, None))
        }
        set_wayland_permission_probe(probe);
        // Only effective in a Wayland session; just make sure it does not break X11.
        let _ = permission(PermissionKind::Microphone);
    }
}
