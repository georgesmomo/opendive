//! Win32 parts: window list (via xcap's `EnumWindows` walk, front to back), process image names,
//! capture exclusion with `SetWindowDisplayAffinity`.

use crate::{Exclusion, Rect, Result, WindowInfo};
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM};
use windows::Win32::System::Threading::{
    GetCurrentProcessId, OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    QueryFullProcessImageNameW,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetWindowThreadProcessId, SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE,
};
use windows::core::{BOOL, PWSTR};

/// Windows never asks for a screen-capture permission (only the Graphics Capture API has a
/// privacy toggle, and GDI is used here).
pub fn has_capture_permission() -> bool {
    true
}

/// Lower-case executable stem of `pid` ("firefox"), `None` if the process cannot be opened.
pub(crate) fn exe_stem(pid: u32) -> Option<String> {
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok =
            QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len)
                .is_ok();
        let _ = CloseHandle(h);
        if !ok {
            return None;
        }
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        let file = path.rsplit(['\\', '/']).next().unwrap_or(&path);
        let stem = file.rsplit_once('.').map(|(s, _)| s).unwrap_or(file);
        Some(stem.to_lowercase())
    }
}

/// Visible, non-minimized, titled top-level windows, front to back (physical px).
pub fn native_windows() -> Result<Vec<WindowInfo>> {
    let all = xcap::Window::all().map_err(super::xerr)?;
    let mut out = Vec::with_capacity(all.len());
    for w in all {
        if w.is_minimized().unwrap_or(false) {
            continue;
        }
        let title = w.title().unwrap_or_default();
        let (Ok(x), Ok(y), Ok(width), Ok(height)) = (w.x(), w.y(), w.width(), w.height()) else {
            continue;
        };
        if title.trim().is_empty() || width == 0 || height == 0 {
            continue;
        }
        let Ok(id) = w.id() else { continue };
        let pid = w.pid().ok();
        let app = pid
            .and_then(exe_stem)
            .or_else(|| w.app_name().ok().map(|s| s.to_lowercase()))
            .unwrap_or_default();
        out.push(WindowInfo {
            id: id.to_string(),
            title,
            app,
            pid,
            bounds: Rect::new(x, y, width, height),
            focused: w.is_focused().unwrap_or(false),
        });
    }
    Ok(out)
}

struct ExCtx<'a> {
    me: u32,
    ex: &'a Exclusion,
}

unsafe extern "system" fn exclude_cb(hwnd: HWND, lp: LPARAM) -> BOOL {
    let ctx = unsafe { &*(lp.0 as *const ExCtx) };
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    // Only windows of this process can have their display affinity changed.
    if pid == ctx.me {
        let id = (hwnd.0 as isize as u32).to_string();
        if ctx.ex.pids.contains(&pid) || ctx.ex.window_ids.contains(&id) {
            let _ = unsafe { SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE) };
        }
    }
    BOOL(1)
}

/// `WDA_EXCLUDEFROMCAPTURE` on every excluded window of this process (no-op for other processes).
pub(crate) fn apply_exclusion(ex: &Exclusion) {
    if ex.is_empty() {
        return;
    }
    let ctx = ExCtx {
        me: unsafe { GetCurrentProcessId() },
        ex,
    };
    unsafe {
        let _ = EnumWindows(Some(exclude_cb), LPARAM(&ctx as *const ExCtx as isize));
    }
}
