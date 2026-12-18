//! macOS parts: window list from `CGWindowListCopyWindowInfo` (front to back, points mapped to
//! physical px), frontmost app from `NSWorkspace`, Screen Recording permission probe.

use crate::{Exclusion, Result, WindowInfo, coords};
use objc2_app_kit::NSWorkspace;
use objc2_core_foundation::{CFDictionary, CFNumber, CFString, CGRect};
use objc2_core_graphics::{
    CGRectMakeWithDictionaryRepresentation, CGWindowListCopyWindowInfo, CGWindowListOption,
    kCGWindowBounds, kCGWindowLayer, kCGWindowName, kCGWindowNumber, kCGWindowOwnerName,
    kCGWindowOwnerPID,
};
use std::ffi::c_void;

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
}

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> bool;
    fn AXUIElementCreateSystemWide() -> *const c_void;
    fn AXUIElementCopyAttributeValue(
        element: *const c_void,
        attribute: *const c_void,
        value: *mut *const c_void,
    ) -> i32;
    fn AXUIElementGetPid(element: *const c_void, pid: *mut i32) -> i32;
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFStringCreateWithCString(
        alloc: *const c_void,
        s: *const std::ffi::c_char,
        encoding: u32,
    ) -> *const c_void;
    fn CFRelease(cf: *const c_void);
}

/// Pid of the application with the keyboard focus, from the accessibility server (current from
/// any thread; `NSWorkspace.frontmostApplication` read off the main thread lagged on the CI
/// runners). `None` without the Accessibility permission.
fn ax_focused_pid() -> Option<i32> {
    const UTF8: u32 = 0x0800_0100; // kCFStringEncodingUTF8
    if !unsafe { AXIsProcessTrusted() } {
        return None;
    }
    unsafe {
        let system = AXUIElementCreateSystemWide();
        if system.is_null() {
            return None;
        }
        let attr =
            CFStringCreateWithCString(std::ptr::null(), c"AXFocusedApplication".as_ptr(), UTF8);
        let mut app: *const c_void = std::ptr::null();
        let err = if attr.is_null() {
            -1
        } else {
            AXUIElementCopyAttributeValue(system, attr, &mut app)
        };
        if !attr.is_null() {
            CFRelease(attr);
        }
        CFRelease(system);
        if err != 0 || app.is_null() {
            return None;
        }
        let mut pid = 0;
        let ok = AXUIElementGetPid(app, &mut pid) == 0;
        CFRelease(app);
        ok.then_some(pid)
    }
}

/// Screen Recording permission (TCC). Without it captures contain only the wallpaper and this
/// app's own windows (or fail on recent macOS) and window titles are empty.
pub fn has_capture_permission() -> bool {
    unsafe { CGPreflightScreenCaptureAccess() }
}

/// OpenDive's own windows are kept out of captures by the Tauri layer
/// (`set_content_protected(true)` → NSWindowSharingNone); nothing to do here.
pub(crate) fn apply_exclusion(_ex: &Exclusion) {}

fn get(d: &CFDictionary, key: &CFString) -> *const c_void {
    unsafe { d.value((key as *const CFString).cast()) }
}

fn get_i64(d: &CFDictionary, key: &CFString) -> Option<i64> {
    let v = get(d, key) as *const CFNumber;
    if v.is_null() {
        None
    } else {
        unsafe { (*v).as_i64() }
    }
}

fn get_string(d: &CFDictionary, key: &CFString) -> Option<String> {
    let v = get(d, key) as *const CFString;
    if v.is_null() {
        None
    } else {
        Some(unsafe { (*v).to_string() })
    }
}

fn get_rect(d: &CFDictionary) -> Option<CGRect> {
    let v = get(d, unsafe { kCGWindowBounds }) as *const CFDictionary;
    if v.is_null() {
        return None;
    }
    let mut r = CGRect::default();
    unsafe { CGRectMakeWithDictionaryRepresentation(Some(&*v), &mut r) }.then_some(r)
}

/// System-UI owners that show layer-0 windows but are not user apps.
const SYSTEM_OWNERS: &[&str] = &[
    "Window Server",
    "Dock",
    "Control Center",
    "Notification Center",
    "SystemUIServer",
    "Spotlight",
];

fn frontmost_pid() -> Option<i32> {
    if let Some(pid) = ax_focused_pid() {
        return Some(pid);
    }
    #[allow(unused_unsafe)]
    unsafe {
        let ws = NSWorkspace::sharedWorkspace();
        ws.frontmostApplication().map(|a| a.processIdentifier())
    }
}

/// Normal (layer 0) on-screen windows, front to back, bounds in physical px. `focused` is set on
/// the front-most window of the frontmost application.
pub fn native_windows() -> Result<Vec<WindowInfo>> {
    let scale = super::desktop_scale();
    let front = frontmost_pid();
    let opts = CGWindowListOption::OptionOnScreenOnly | CGWindowListOption::ExcludeDesktopElements;
    let Some(arr) = CGWindowListCopyWindowInfo(opts, 0) else {
        return Ok(vec![]);
    };
    let mut out: Vec<WindowInfo> = Vec::new();
    let mut focused_done = false;
    for i in 0..arr.count() {
        let d = unsafe { arr.value_at_index(i) } as *const CFDictionary;
        if d.is_null() {
            continue;
        }
        let d = unsafe { &*d };
        let pid = get_i64(d, unsafe { kCGWindowOwnerPID }).map(|p| p as u32);
        let layer = get_i64(d, unsafe { kCGWindowLayer });
        // Our own always-on-top panel sits on the floating layer (3): still report it, as on Linux
        // and Windows, so OpenDive's own windows are recognised (self-test `apps.windows`).
        let own_floating = pid == Some(std::process::id()) && matches!(layer, Some(1..=8));
        if layer != Some(0) && !own_floating {
            continue; // menu bar, status items, other apps' panels, overlays
        }
        let owner = get_string(d, unsafe { kCGWindowOwnerName }).unwrap_or_default();
        if SYSTEM_OWNERS.contains(&owner.as_str()) {
            continue;
        }
        let (Some(id), Some(r)) = (get_i64(d, unsafe { kCGWindowNumber }), get_rect(d)) else {
            continue;
        };
        if r.size.width < 2.0 || r.size.height < 2.0 {
            continue;
        }
        // The floating panel is listed but never reported as the focused window: which window has
        // the focus is decided among normal windows, as before it was listed (CI showed the agent
        // refusing to act when the panel kept the focus after a task was submitted).
        let focused =
            !own_floating && !focused_done && front.is_some() && pid.map(|p| p as i32) == front;
        focused_done |= focused;
        out.push(WindowInfo {
            id: id.to_string(),
            title: get_string(d, unsafe { kCGWindowName }).unwrap_or_default(),
            app: owner.to_lowercase(),
            pid,
            bounds: coords::rect_points_to_pixels(
                r.origin.x,
                r.origin.y,
                r.size.width,
                r.size.height,
                scale,
            ),
            focused,
        });
    }
    Ok(out)
}
