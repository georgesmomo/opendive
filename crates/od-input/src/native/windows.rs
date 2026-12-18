//! Windows backend: `SendInput`, low-level hooks for takeover detection, Win32 focus,
//! `ShellExecuteW` launching. Coordinates are physical px (the process is per-monitor DPI aware
//! v2, set by Tauri), so `SetCursorPos` / `GetCursorPos` need no conversion.

use crate::backend::{InputBackend, StopFn};
use crate::keymap::{
    TypeUnit, win_is_extended, win_type_units, win_vk, win_vk_modifier, win_wheel_data,
};
use crate::keys::Key;
use crate::watch::Activity;
use crate::{ActivityKind, Error, MouseButton, Point, Result};
use std::ffi::c_void;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows::Win32::System::Com::{
    COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBD_EVENT_FLAGS, KEYBDINPUT,
    KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, MAPVK_VK_TO_VSC, MOUSE_EVENT_FLAGS,
    MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN,
    MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP,
    MOUSEEVENTF_WHEEL, MOUSEINPUT, MapVirtualKeyW, SendInput, VIRTUAL_KEY, VkKeyScanW,
};
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::{
    BringWindowToTop, CallNextHookEx, GetCursorPos, GetForegroundWindow, GetMessageW,
    GetSystemMetrics, GetWindowThreadProcessId, IsIconic, IsWindow, KBDLLHOOKSTRUCT,
    LLKHF_INJECTED, LLMHF_INJECTED, MSG, MSLLHOOKSTRUCT, PostThreadMessageW, SM_SWAPBUTTON,
    SW_RESTORE, SW_SHOWNORMAL, SetCursorPos, SetForegroundWindow, SetWindowsHookExW, ShowWindow,
    UnhookWindowsHookEx, WH_KEYBOARD_LL, WH_MOUSE_LL, WM_QUIT,
};
use windows::core::PCWSTR;

const VK_SHIFT: u16 = 0x10;

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn key_input(vk: u16, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(vk),
                wScan: scan,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn mouse_input(dx: i32, dy: i32, data: i32, flags: MOUSE_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx,
                dy,
                mouseData: data as _,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn vk_input(vk: u16, down: bool) -> INPUT {
    let scan = unsafe { MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC) } as u16;
    let mut flags = if down {
        KEYBD_EVENT_FLAGS(0)
    } else {
        KEYEVENTF_KEYUP
    };
    if win_is_extended(vk) {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }
    key_input(vk, scan, flags)
}

fn send(inputs: &[INPUT]) -> Result<()> {
    if inputs.is_empty() {
        return Ok(());
    }
    let n = unsafe { SendInput(inputs, std::mem::size_of::<INPUT>() as i32) };
    if n as usize != inputs.len() {
        return Err(Error::Backend(format!(
            "SendInput injected {n}/{} events ({}); input into windows of elevated (administrator) apps is blocked unless OpenDive also runs elevated",
            inputs.len(),
            windows::core::Error::from_win32()
        )));
    }
    Ok(())
}

pub struct NativeInput;

impl NativeInput {
    pub fn new() -> Result<Self> {
        Ok(Self)
    }
}

impl InputBackend for NativeInput {
    fn name(&self) -> &'static str {
        "windows"
    }

    fn move_abs(&self, p: Point) -> Result<()> {
        // SetCursorPos is exact in physical px; the zero relative move that follows makes the
        // motion a real input event (WM_MOUSEMOVE / hooks / raw input) at the new position.
        unsafe { SetCursorPos(p.x, p.y) }
            .map_err(|e| Error::Backend(format!("SetCursorPos: {e}")))?;
        send(&[mouse_input(0, 0, 0, MOUSEEVENTF_MOVE)])
    }

    fn button(&self, b: MouseButton, down: bool) -> Result<()> {
        // Left-handed setting: SendInput's LEFT is the physical left button.
        let swapped = unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0;
        let b = match (b, swapped) {
            (MouseButton::Left, true) => MouseButton::Right,
            (MouseButton::Right, true) => MouseButton::Left,
            (x, _) => x,
        };
        let f = match (b, down) {
            (MouseButton::Left, true) => MOUSEEVENTF_LEFTDOWN,
            (MouseButton::Left, false) => MOUSEEVENTF_LEFTUP,
            (MouseButton::Right, true) => MOUSEEVENTF_RIGHTDOWN,
            (MouseButton::Right, false) => MOUSEEVENTF_RIGHTUP,
            (MouseButton::Middle, true) => MOUSEEVENTF_MIDDLEDOWN,
            (MouseButton::Middle, false) => MOUSEEVENTF_MIDDLEUP,
        };
        send(&[mouse_input(0, 0, 0, f)])
    }

    fn scroll(&self, dx: i32, dy: i32) -> Result<()> {
        let (hx, vy) = win_wheel_data(dx, dy);
        let mut v = Vec::with_capacity(2);
        if vy != 0 {
            v.push(mouse_input(0, 0, vy, MOUSEEVENTF_WHEEL));
        }
        if hx != 0 {
            v.push(mouse_input(0, 0, hx, MOUSEEVENTF_HWHEEL));
        }
        send(&v)
    }

    fn key(&self, k: Key, down: bool) -> Result<()> {
        match k {
            Key::Mod(m) => send(&[vk_input(win_vk_modifier(m), down)]),
            Key::Named(n) => send(&[vk_input(win_vk(n), down)]),
            Key::Char(c) => {
                let mut buf = [0u16; 2];
                let units = c.encode_utf16(&mut buf);
                // Layout-aware VK so shortcuts hit the key that produces `c` (AZERTY, QWERTZ, …).
                let scan = if units.len() == 1 {
                    unsafe { VkKeyScanW(units[0]) }
                } else {
                    -1
                };
                if scan != -1 {
                    let vk = (scan as u16) & 0xFF;
                    let need_shift = (scan as u16 >> 8) & 1 != 0;
                    let mut v = Vec::with_capacity(2);
                    if down {
                        if need_shift {
                            v.push(vk_input(VK_SHIFT, true));
                        }
                        v.push(vk_input(vk, true));
                    } else {
                        v.push(vk_input(vk, false));
                        if need_shift {
                            v.push(vk_input(VK_SHIFT, false));
                        }
                    }
                    return send(&v);
                }
                // Not on the current layout: send the character itself.
                let flags = if down {
                    KEYEVENTF_UNICODE
                } else {
                    KEYEVENTF_UNICODE | KEYEVENTF_KEYUP
                };
                let v: Vec<INPUT> = units.iter().map(|u| key_input(0, *u, flags)).collect();
                send(&v)
            }
        }
    }

    fn type_text(&self, text: &str, activity: &Activity) -> Result<()> {
        let units = win_type_units(text);
        for chunk in units.chunks(32) {
            let mut v = Vec::with_capacity(chunk.len() * 2);
            for u in chunk {
                match *u {
                    TypeUnit::Utf16(c) => {
                        v.push(key_input(0, c, KEYEVENTF_UNICODE));
                        v.push(key_input(0, c, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
                    }
                    TypeUnit::Vk(vk) => {
                        v.push(vk_input(vk, true));
                        v.push(vk_input(vk, false));
                    }
                }
            }
            send(&v)?;
            activity.touch();
            std::thread::sleep(Duration::from_millis(4));
        }
        Ok(())
    }

    fn cursor_position(&self) -> Result<Point> {
        let mut p = POINT::default();
        unsafe { GetCursorPos(&mut p) }
            .map_err(|e| Error::Backend(format!("GetCursorPos: {e}")))?;
        Ok(Point::new(p.x, p.y))
    }

    fn keyboard_detection(&self) -> bool {
        true
    }

    fn start_activity_source(&self, a: Arc<Activity>) -> Result<Option<StopFn>> {
        *HOOK_ACTIVITY.lock().unwrap_or_else(|e| e.into_inner()) = Some(a);
        let (tx, rx) = std::sync::mpsc::channel::<(u32, bool)>();
        let h = std::thread::Builder::new()
            .name("od-input-hooks".into())
            .spawn(move || unsafe {
                let tid = GetCurrentThreadId();
                let hinst = GetModuleHandleW(PCWSTR::null()).ok().map(Into::into);
                let kb = SetWindowsHookExW(WH_KEYBOARD_LL, Some(kb_proc), hinst, 0);
                let ms = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_proc), hinst, 0);
                if let Err(e) = &kb {
                    log::warn!("od-input: WH_KEYBOARD_LL unavailable: {e}");
                }
                let _ = tx.send((tid, kb.is_ok()));
                let mut msg = MSG::default();
                while GetMessageW(&mut msg, None, 0, 0).0 > 0 {}
                if let Ok(h) = kb {
                    let _ = UnhookWindowsHookEx(h);
                }
                if let Ok(h) = ms {
                    let _ = UnhookWindowsHookEx(h);
                }
            })
            .map_err(|e| Error::Backend(format!("spawn hook thread: {e}")))?;
        let (tid, _ok) = rx
            .recv()
            .map_err(|_| Error::Backend("hook thread died".into()))?;
        Ok(Some(Box::new(move || {
            unsafe {
                let _ = PostThreadMessageW(tid, WM_QUIT, WPARAM(0), LPARAM(0));
            }
            let _ = h.join();
            *HOOK_ACTIVITY.lock().unwrap_or_else(|e| e.into_inner()) = None;
        })))
    }
}

static HOOK_ACTIVITY: Mutex<Option<Arc<Activity>>> = Mutex::new(None);

fn report(kind: ActivityKind) {
    let a = HOOK_ACTIVITY
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    if let Some(a) = a {
        if !a.agent_busy() {
            a.emit(kind);
        }
    }
}

unsafe extern "system" fn kb_proc(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    if code >= 0 {
        let info = unsafe { &*(l.0 as *const KBDLLHOOKSTRUCT) };
        if info.flags.0 & LLKHF_INJECTED.0 == 0 {
            report(ActivityKind::Keyboard);
        }
    }
    unsafe { CallNextHookEx(None, code, w, l) }
}

unsafe extern "system" fn mouse_proc(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    if code >= 0 {
        let info = unsafe { &*(l.0 as *const MSLLHOOKSTRUCT) };
        if info.flags & LLMHF_INJECTED == 0 {
            report(ActivityKind::Mouse);
        }
    }
    unsafe { CallNextHookEx(None, code, w, l) }
}

// ---------- windows ----------

/// Raise and focus a window by HWND id (as listed by `od_screen::native_windows`).
pub(crate) fn focus_window(window_id: &str) -> Result<()> {
    let id: u32 = window_id
        .trim()
        .parse()
        .map_err(|_| Error::InvalidArgument(format!("bad window id {window_id:?}")))?;
    let hwnd = HWND(id as i32 as isize as *mut c_void); // handles are sign-extended 32-bit values
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() {
            return Err(Error::NotFound(format!("no window {window_id}")));
        }
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        }
        if !SetForegroundWindow(hwnd).as_bool() {
            // Foreground lock: borrow the foreground thread's input state for the call.
            let fg = GetForegroundWindow();
            let fg_tid = GetWindowThreadProcessId(fg, None);
            let me = GetCurrentThreadId();
            let attached =
                fg_tid != 0 && fg_tid != me && AttachThreadInput(me, fg_tid, true).as_bool();
            let _ = BringWindowToTop(hwnd);
            let _ = SetForegroundWindow(hwnd);
            if attached {
                let _ = AttachThreadInput(me, fg_tid, false);
            }
        }
        for _ in 0..20 {
            if GetForegroundWindow() == hwnd {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(25));
        }
    }
    Err(Error::Backend(format!(
        "Windows refused to bring window {window_id} to the front (foreground lock); click on it instead"
    )))
}

// ---------- apps ----------

pub(crate) const APP_EXT: &str = "lnk";
pub(crate) const SCAN_DEPTH: usize = 3;

/// Per-user then all-users Start-menu program folders.
pub(crate) fn app_roots() -> Vec<PathBuf> {
    ["APPDATA", "ProgramData"]
        .iter()
        .filter_map(std::env::var_os)
        .map(|b| {
            PathBuf::from(b)
                .join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs")
        })
        .collect()
}

fn shell_execute(file: &str, args: &[String]) -> Result<()> {
    let file_w = wide(file);
    let params = args
        .iter()
        .map(|a| crate::apps::shortcuts::win_quote_arg(a))
        .collect::<Vec<_>>()
        .join(" ");
    let params_w = wide(&params);
    let has_params = !args.is_empty();
    // Shell extensions (.lnk resolution) want an STA: run on a fresh thread.
    let code = std::thread::spawn(move || unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
        let h = ShellExecuteW(
            None,
            PCWSTR::null(),
            PCWSTR(file_w.as_ptr()),
            if has_params {
                PCWSTR(params_w.as_ptr())
            } else {
                PCWSTR::null()
            },
            PCWSTR::null(),
            SW_SHOWNORMAL,
        );
        CoUninitialize();
        h.0 as isize
    })
    .join()
    .map_err(|_| Error::Backend("ShellExecuteW thread panicked".into()))?;
    match code {
        c if c > 32 => {
            log::info!("od-input: launched {file:?} {args:?}");
            Ok(())
        }
        2 | 3 => Err(Error::NotFound(format!("{file}: file not found"))),
        5 => Err(Error::PermissionDenied(format!("{file}: access denied"))),
        c => Err(Error::Backend(format!(
            "ShellExecuteW({file}) failed with code {c}"
        ))),
    }
}

pub(crate) fn open_path(p: &Path, args: &[String]) -> Result<()> {
    shell_execute(&p.to_string_lossy(), args)
}

/// `ShellExecuteW` resolves bare names through App Paths and PATH ("chrome", "notepad").
pub(crate) fn launch_by_name(q: &str, args: &[String]) -> Result<()> {
    shell_execute(q, args).map_err(|e| match e {
        Error::NotFound(_) => Error::NotFound(format!("no installed application matches {q:?}")),
        o => o,
    })
}
