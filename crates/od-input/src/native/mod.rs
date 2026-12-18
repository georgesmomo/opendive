//! Windows / macOS backends: injection, takeover sources, window focus, app launch / listing.
//!
//! | | Windows | macOS |
//! |---|---|---|
//! | pointer / buttons / wheel | `SendInput` (absolute over the virtual desktop, then `SetCursorPos` fix-up); swapped buttons honoured | `CGEvent` posted at the HID tap, points ↔ px via `od_screen::coords` |
//! | keys | `SendInput` VK codes (`keymap::win_vk`), printable chars via `VkKeyScanW` (layout aware), else `KEYEVENTF_UNICODE` | enigo: `kVK_*` codes (`keymap::mac_keycode`), chars layout aware, media keys as system-defined events |
//! | text | `KEYEVENTF_UNICODE` (layout independent) | `CGEventKeyboardSetUnicodeString` (enigo `text`) |
//! | keyboard takeover | `WH_KEYBOARD_LL` / `WH_MOUSE_LL`, `*_INJECTED` flags | HID idle time (`CGEventSourceSecondsSinceLastEventType`) |
//! | permission | none (UIPI: no input into elevated apps) | Accessibility (`AXIsProcessTrusted`) → `PermissionDenied` |
//! | apps | Start-menu `.lnk`, `ShellExecuteW` (App Paths, PATH) | `.app` bundles, `open -a` |

#[cfg(target_os = "windows")]
#[path = "windows.rs"]
mod platform;

#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod platform;

pub(crate) use platform::{NativeInput, focus_window};

use crate::apps::desktop::{self, DesktopEntry};
use crate::apps::shortcuts;
use crate::{Error, InstalledApp, Result};

fn scan_entries() -> Vec<DesktopEntry> {
    shortcuts::scan(
        &platform::app_roots(),
        platform::APP_EXT,
        platform::SCAN_DEPTH,
    )
}

pub(crate) fn installed() -> Result<Vec<InstalledApp>> {
    Ok(scan_entries()
        .into_iter()
        .map(|e| InstalledApp {
            name: e.name,
            id: e.id,
            exec: None,
        })
        .collect())
}

pub(crate) fn launch(q: &str, args: &[String]) -> Result<()> {
    if shortcuts::looks_like_path(q) {
        let (_, expand_home) = crate::apps::path_helpers();
        let p = expand_home(q);
        if !p.exists() {
            return Err(Error::NotFound(format!("{} does not exist", p.display())));
        }
        return platform::open_path(&p, args);
    }
    let entries = scan_entries();
    if let Some(e) = desktop::resolve(&entries, q) {
        log::debug!("od-input: {q:?} resolved to {}", e.path.display());
        return platform::open_path(&e.path, args);
    }
    platform::launch_by_name(q, args)
}
