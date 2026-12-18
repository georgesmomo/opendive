//! macOS backend: AXUIElement (ApplicationServices) through `accessibility-sys`.
//!
//! - Requires the Accessibility permission (System Settings › Privacy & Security ›
//!   Accessibility). Untrusted: `available()` is false and `snapshot()` fails with
//!   [`Error::PermissionDenied`].
//! - One `AXUIElementCopyMultipleAttributeValues` call per node (role, subrole, title,
//!   description, value, help, position, size, enabled, focused, selected, expanded,
//!   children…). A global messaging timeout (250 ms) bounds each call; an app that times
//!   out once is skipped for the rest of the snapshot; the wall-clock budget is checked
//!   between calls.
//! - AX positions are in points (top-left origin of the main display); they are
//!   multiplied by the main display's backing scale to give physical pixels. Mixed-DPI
//!   multi-monitor setups are approximate.
//! - Screen scope: windows of every app owning an on-screen layer-0 window
//!   (`CGWindowListCopyWindowInfo`).
//!
//! Not run locally (developed on Linux); type-checked with `cargo check --target
//! aarch64-apple-darwin`.

use std::collections::{HashSet, VecDeque};
use std::ffi::c_void;
use std::time::{Duration, Instant};

use accessibility_sys::*;
use core_foundation::base::TCFType;
use core_foundation::string::CFString;
use core_foundation_sys::array::{
    CFArrayGetCount, CFArrayGetTypeID, CFArrayGetValueAtIndex, CFArrayRef,
};
use core_foundation_sys::base::{CFGetTypeID, CFRelease, CFRetain, CFTypeRef};
use core_foundation_sys::dictionary::{CFDictionaryGetValue, CFDictionaryRef};
use core_foundation_sys::number::{
    CFBooleanGetTypeID, CFBooleanGetValue, CFBooleanRef, CFNumberGetTypeID, CFNumberGetValue,
    CFNumberRef, kCFNumberFloat64Type, kCFNumberSInt64Type,
};
use core_foundation_sys::string::{CFStringGetTypeID, CFStringRef};

use crate::error::{Error, Result};
use crate::model::{RawNode, clip_text, finalize, is_interesting};
use crate::roles::{RoleClass, ax_role, role_class};
use crate::types::{A11yOptions, A11yScope, A11ySnapshot, CoordSpace, Rect, WindowInfo, now_ms};

const ATTRS: &[&str] = &[
    "AXRole",
    "AXSubrole",
    "AXTitle",
    "AXDescription",
    "AXValue",
    "AXHelp",
    "AXPosition",
    "AXSize",
    "AXEnabled",
    "AXFocused",
    "AXSelected",
    "AXExpanded",
    "AXChildren",
    "AXTitleUIElement",
    "AXPlaceholderValue",
];
const A_ROLE: usize = 0;
const A_SUBROLE: usize = 1;
const A_TITLE: usize = 2;
const A_DESC: usize = 3;
const A_VALUE: usize = 4;
const A_HELP: usize = 5;
const A_POS: usize = 6;
const A_SIZE: usize = 7;
const A_ENABLED: usize = 8;
const A_FOCUSED: usize = 9;
const A_SELECTED: usize = 10;
const A_EXPANDED: usize = 11;
const A_CHILDREN: usize = 12;
const A_TITLE_EL: usize = 13;
const A_PLACEHOLDER: usize = 14;

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct CGPoint {
    x: f64,
    y: f64,
}
#[repr(C)]
#[derive(Default, Clone, Copy)]
struct CGSize {
    width: f64,
    height: f64,
}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGMainDisplayID() -> u32;
    fn CGDisplayCopyDisplayMode(display: u32) -> *mut c_void;
    fn CGDisplayModeGetPixelWidth(mode: *mut c_void) -> usize;
    fn CGDisplayModeGetWidth(mode: *mut c_void) -> usize;
    fn CGDisplayModeRelease(mode: *mut c_void);
    fn CGWindowListCopyWindowInfo(option: u32, relative_to: u32) -> CFArrayRef;
}
const K_CG_WINDOW_LIST_ON_SCREEN_ONLY: u32 = 1 << 0;
const K_CG_WINDOW_LIST_EXCLUDE_DESKTOP: u32 = 1 << 4;

/// Owned AXUIElementRef.
struct Ax(AXUIElementRef);
impl Ax {
    /// Retains `r` (get rule).
    unsafe fn retained(r: AXUIElementRef) -> Ax {
        unsafe { CFRetain(r as CFTypeRef) };
        Ax(r)
    }
}
impl Drop for Ax {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CFRelease(self.0 as CFTypeRef) };
        }
    }
}

/// Owned CF object (create rule).
struct Cf(CFTypeRef);
impl Drop for Cf {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CFRelease(self.0) };
        }
    }
}

fn trusted() -> bool {
    unsafe { AXIsProcessTrusted() }
}

pub fn available(enable: bool) -> bool {
    if trusted() {
        return true;
    }
    if enable {
        // Shows the system prompt that sends the user to System Settings.
        use core_foundation::boolean::CFBoolean;
        use core_foundation::dictionary::CFDictionary;
        let key = unsafe { CFString::wrap_under_get_rule(kAXTrustedCheckOptionPrompt) };
        let dict = CFDictionary::from_CFType_pairs(&[(
            key.as_CFType(),
            CFBoolean::true_value().as_CFType(),
        )]);
        return unsafe { AXIsProcessTrustedWithOptions(dict.as_concrete_TypeRef()) };
    }
    false
}

fn backing_scale() -> f64 {
    unsafe {
        let mode = CGDisplayCopyDisplayMode(CGMainDisplayID());
        if mode.is_null() {
            return 1.0;
        }
        let (px, pt) = (
            CGDisplayModeGetPixelWidth(mode),
            CGDisplayModeGetWidth(mode),
        );
        CGDisplayModeRelease(mode);
        if pt == 0 { 1.0 } else { px as f64 / pt as f64 }
    }
}

unsafe fn cf_string(v: CFTypeRef) -> Option<String> {
    if v.is_null() || unsafe { CFGetTypeID(v) } != unsafe { CFStringGetTypeID() } {
        return None;
    }
    Some(unsafe { CFString::wrap_under_get_rule(v as CFStringRef) }.to_string())
}
unsafe fn cf_bool(v: CFTypeRef) -> Option<bool> {
    if v.is_null() {
        return None;
    }
    let t = unsafe { CFGetTypeID(v) };
    if t == unsafe { CFBooleanGetTypeID() } {
        return Some(unsafe { CFBooleanGetValue(v as CFBooleanRef) });
    }
    if t == unsafe { CFNumberGetTypeID() } {
        return unsafe { cf_f64(v) }.map(|n| n != 0.0);
    }
    None
}
unsafe fn cf_f64(v: CFTypeRef) -> Option<f64> {
    if v.is_null() || unsafe { CFGetTypeID(v) } != unsafe { CFNumberGetTypeID() } {
        return None;
    }
    let mut f = 0f64;
    if unsafe {
        CFNumberGetValue(
            v as CFNumberRef,
            kCFNumberFloat64Type,
            &mut f as *mut f64 as *mut c_void,
        )
    } {
        return Some(f);
    }
    let mut i = 0i64;
    unsafe {
        CFNumberGetValue(
            v as CFNumberRef,
            kCFNumberSInt64Type,
            &mut i as *mut i64 as *mut c_void,
        )
    }
    .then_some(i as f64)
}
unsafe fn ax_value<T: Default>(v: CFTypeRef, ty: u32) -> Option<T> {
    if v.is_null() || unsafe { CFGetTypeID(v) } != unsafe { AXValueGetTypeID() } {
        return None;
    }
    let mut out = T::default();
    unsafe { AXValueGetValue(v as AXValueRef, ty, &mut out as *mut T as *mut c_void) }
        .then_some(out)
}
unsafe fn cf_array(v: CFTypeRef) -> Vec<CFTypeRef> {
    if v.is_null() || unsafe { CFGetTypeID(v) } != unsafe { CFArrayGetTypeID() } {
        return Vec::new();
    }
    let n = unsafe { CFArrayGetCount(v as CFArrayRef) };
    (0..n)
        .map(|i| unsafe { CFArrayGetValueAtIndex(v as CFArrayRef, i) })
        .collect()
}

fn attr(el: &Ax, name: &str) -> std::result::Result<Cf, AXError> {
    let key = CFString::new(name);
    let mut out: CFTypeRef = std::ptr::null();
    let err = unsafe { AXUIElementCopyAttributeValue(el.0, key.as_concrete_TypeRef(), &mut out) };
    if err == kAXErrorSuccess {
        Ok(Cf(out))
    } else {
        Err(err)
    }
}

/// All `ATTRS` of `el` in one IPC round trip. Missing attributes are null.
fn attrs(
    el: &Ax,
    names: &core_foundation::array::CFArray<CFString>,
) -> std::result::Result<(Cf, Vec<CFTypeRef>), AXError> {
    let mut out: CFArrayRef = std::ptr::null();
    let err = unsafe {
        AXUIElementCopyMultipleAttributeValues(el.0, names.as_concrete_TypeRef(), 0, &mut out)
    };
    if err != kAXErrorSuccess {
        return Err(err);
    }
    let holder = Cf(out as CFTypeRef);
    let vals = unsafe { cf_array(out as CFTypeRef) }
        .into_iter()
        .map(|v| {
            // Per-attribute errors come back as AXValue(kAXValueTypeAXError).
            if !v.is_null()
                && unsafe { CFGetTypeID(v) } == unsafe { AXValueGetTypeID() }
                && unsafe { AXValueGetType(v as AXValueRef) } == kAXValueTypeAXError
            {
                std::ptr::null()
            } else {
                v
            }
        })
        .collect();
    Ok((holder, vals))
}

fn exe_name(pid: i32) -> Option<String> {
    let mut buf = vec![0u8; 4096];
    // proc_pidpath from libproc.
    unsafe extern "C" {
        fn proc_pidpath(pid: i32, buffer: *mut c_void, size: u32) -> i32;
    }
    let n = unsafe { proc_pidpath(pid, buf.as_mut_ptr() as *mut c_void, buf.len() as u32) };
    if n <= 0 {
        return None;
    }
    buf.truncate(n as usize);
    let path = String::from_utf8_lossy(&buf).into_owned();
    // ".../Foo.app/Contents/MacOS/Foo" -> "foo"
    Some(path.rsplit('/').next()?.to_lowercase())
}

fn on_screen_pids() -> Vec<i32> {
    let mut pids = Vec::new();
    unsafe {
        let arr = CGWindowListCopyWindowInfo(
            K_CG_WINDOW_LIST_ON_SCREEN_ONLY | K_CG_WINDOW_LIST_EXCLUDE_DESKTOP,
            0,
        );
        if arr.is_null() {
            return pids;
        }
        let _hold = Cf(arr as CFTypeRef);
        let k_pid = CFString::from_static_string("kCGWindowOwnerPID");
        let k_layer = CFString::from_static_string("kCGWindowLayer");
        for d in cf_array(arr as CFTypeRef) {
            let d = d as CFDictionaryRef;
            let layer = cf_f64(CFDictionaryGetValue(
                d,
                k_layer.as_concrete_TypeRef() as *const c_void,
            ) as CFTypeRef);
            let pid = cf_f64(
                CFDictionaryGetValue(d, k_pid.as_concrete_TypeRef() as *const c_void) as CFTypeRef,
            );
            if let (Some(0.0), Some(p)) = (layer, pid) {
                if !pids.contains(&(p as i32)) {
                    pids.push(p as i32);
                }
            }
        }
    }
    pids
}

pub fn snapshot(opts: &A11yOptions) -> Result<A11ySnapshot> {
    if !trusted() {
        return Err(Error::PermissionDenied(
            "OpenDive is not allowed to use Accessibility: enable it in System Settings › Privacy & Security › Accessibility".into(),
        ));
    }
    let started = Instant::now();
    let deadline = started + opts.time_budget();
    let scale = backing_scale();
    let names = core_foundation::array::CFArray::from_CFTypes(
        &ATTRS.iter().map(|a| CFString::new(a)).collect::<Vec<_>>(),
    );
    let system = Ax(unsafe { AXUIElementCreateSystemWide() });
    unsafe { AXUIElementSetMessagingTimeout(system.0, 0.25) };

    // Focused app + window.
    let focused_app = attr(&system, "AXFocusedApplication")
        .ok()
        .filter(|c| !c.0.is_null())
        .map(|c| unsafe { Ax::retained(c.0 as AXUIElementRef) });
    let focused_win = focused_app
        .as_ref()
        .and_then(|a| attr(a, "AXFocusedWindow").ok())
        .filter(|c| !c.0.is_null())
        .map(|c| unsafe { Ax::retained(c.0 as AXUIElementRef) });
    let focused_pid = focused_app.as_ref().map(|a| {
        let mut pid = 0;
        unsafe { AXUIElementGetPid(a.0, &mut pid) };
        pid
    });

    let mut roots: Vec<(Ax, i32)> = Vec::new();
    match opts.scope {
        A11yScope::ActiveWindow => match (focused_win, focused_pid) {
            (Some(w), Some(pid)) => roots.push((w, pid)),
            _ => return Err(Error::NoActiveWindow(String::new())),
        },
        A11yScope::Screen => {
            let mut pids = on_screen_pids();
            if let Some(fp) = focused_pid {
                pids.retain(|p| *p != fp);
                pids.insert(0, fp);
            }
            for pid in pids {
                if Instant::now() >= deadline {
                    break;
                }
                let app = Ax(unsafe { AXUIElementCreateApplication(pid) });
                let Ok(wins) = attr(&app, "AXWindows") else {
                    continue;
                };
                for w in unsafe { cf_array(wins.0) } {
                    roots.push((unsafe { Ax::retained(w as AXUIElementRef) }, pid));
                }
            }
        }
    }

    let max_nodes = opts.max_nodes.max(1) as usize;
    let interactive = opts.interactive_only;
    let visit_cap = if interactive {
        (max_nodes * 25).clamp(2000, 20000)
    } else {
        max_nodes
    };
    let target = max_nodes + max_nodes / 4 + 8;
    let mut raw: Vec<RawNode> = Vec::new();
    let mut dead: HashSet<i32> = HashSet::new();
    let mut truncated = false;
    let mut candidates = 0usize;
    let mut window: Option<WindowInfo> = None;
    // (element, pid, parent, root)
    let mut queue: VecDeque<(Ax, i32, Option<usize>, Option<usize>)> =
        roots.into_iter().map(|(w, p)| (w, p, None, None)).collect();
    while let Some((el, pid, parent, root)) = queue.pop_front() {
        if Instant::now() >= deadline
            || raw.len() >= visit_cap
            || (interactive && candidates >= target)
        {
            truncated = true;
            break;
        }
        if dead.contains(&pid) {
            continue;
        }
        let t = Instant::now();
        let (_hold, v) = match attrs(&el, &names) {
            Ok(x) => x,
            Err(e) => {
                if e == kAXErrorCannotComplete || t.elapsed() >= Duration::from_millis(240) {
                    dead.insert(pid);
                    truncated = true;
                }
                continue;
            }
        };
        let s = |i: usize| unsafe { cf_string(v[i]) }.filter(|s| !s.trim().is_empty());
        let b = |i: usize| unsafe { cf_bool(v[i]) };
        let ax_r = s(A_ROLE).unwrap_or_default();
        let role = ax_role(&ax_r, s(A_SUBROLE).as_deref());
        let is_root = parent.is_none();
        let pos: Option<CGPoint> = unsafe { ax_value(v[A_POS], kAXValueTypeCGPoint) };
        let size: Option<CGSize> = unsafe { ax_value(v[A_SIZE], kAXValueTypeCGSize) };
        let bounds = match (pos, size) {
            (Some(p), Some(sz)) => Some(Rect::new(
                (p.x * scale).round() as i32,
                (p.y * scale).round() as i32,
                (sz.width * scale).round() as i32,
                (sz.height * scale).round() as i32,
            )),
            _ => None,
        };
        let value_str = unsafe { cf_string(v[A_VALUE]) };
        let value_num = unsafe { cf_f64(v[A_VALUE]) };
        let mut states: Vec<&'static str> = Vec::new();
        if b(A_FOCUSED) == Some(true) {
            states.push("focused");
        }
        states.push(if b(A_ENABLED) == Some(false) {
            "disabled"
        } else {
            "enabled"
        });
        let checkable = matches!(role, "checkbox" | "radio" | "switch");
        let value = if checkable {
            match value_num.map(|n| n as i64) {
                Some(1) => {
                    states.push("checked");
                    Some("checked".to_string())
                }
                Some(2) => {
                    states.push("mixed");
                    Some("mixed".to_string())
                }
                _ => Some("unchecked".to_string()),
            }
        } else if matches!(role, "slider" | "spinbutton" | "progressbar" | "scrollbar") {
            value_num.map(|n| {
                if n.fract() == 0.0 {
                    format!("{}", n as i64)
                } else {
                    format!("{n:.2}")
                }
            })
        } else if ax_r == "AXSecureTextField"
            || s(A_SUBROLE).as_deref() == Some("AXSecureTextField")
        {
            None
        } else {
            value_str.map(|t| clip_text(&t, 500))
        };
        if b(A_SELECTED) == Some(true) {
            states.push("selected");
        }
        match b(A_EXPANDED) {
            Some(true) => states.push("expanded"),
            Some(false) => states.push("collapsed"),
            None => {}
        }
        if role == "textbox" {
            states.push("editable");
        }
        let mut name = s(A_TITLE).or_else(|| s(A_DESC)).unwrap_or_default();
        if name.is_empty() && !v[A_TITLE_EL].is_null() {
            let te = unsafe { Ax::retained(v[A_TITLE_EL] as AXUIElementRef) };
            name = attr(&te, "AXValue")
                .ok()
                .and_then(|c| unsafe { cf_string(c.0) })
                .or_else(|| {
                    attr(&te, "AXTitle")
                        .ok()
                        .and_then(|c| unsafe { cf_string(c.0) })
                })
                .unwrap_or_default();
        }
        if name.is_empty() && role == "text" {
            name = value_str_clone(&v, A_VALUE);
        }
        if name.is_empty() {
            name = s(A_PLACEHOLDER).or_else(|| s(A_HELP)).unwrap_or_default();
        }
        let node = RawNode {
            parent,
            role,
            name: clip_text(&name, 300),
            value: if role == "text" { None } else { value },
            description: s(A_HELP),
            bounds,
            states,
            actionable: matches!(role_class(role), RoleClass::Interactive),
            is_root,
        };
        let idx = raw.len();
        let root_idx = root.unwrap_or(idx);
        let vp = if is_root { None } else { raw[root_idx].bounds };
        if is_interesting(&node, vp.as_ref())
            && (role_class(role) != RoleClass::Text || !node.name.trim().is_empty())
        {
            candidates += 1;
        }
        if is_root && window.is_none() && focused_pid == Some(pid) {
            window = Some(WindowInfo {
                id: format!("ax:{pid}:{idx}"),
                title: node.name.clone(),
                app: exe_name(pid).unwrap_or_default(),
                pid: Some(pid as u32),
                bounds: bounds.unwrap_or_default(),
                focused: true,
            });
        }
        let expand = !interactive
            || match (bounds, vp) {
                (Some(bb), Some(vv)) if !bb.is_empty() => bb.intersects(&vv),
                _ => true,
            };
        raw.push(node);
        if expand {
            for c in unsafe { cf_array(v[A_CHILDREN]) }.into_iter().take(1000) {
                queue.push_back((
                    unsafe { Ax::retained(c as AXUIElementRef) },
                    pid,
                    Some(idx),
                    Some(root_idx),
                ));
            }
        }
    }
    let fin = finalize(&raw, interactive, max_nodes);
    log::debug!(
        "od-a11y(ax): visited={} kept={} in {:?}",
        raw.len(),
        fin.nodes.len(),
        started.elapsed()
    );
    Ok(A11ySnapshot {
        taken_at: now_ms(),
        window,
        nodes: fin.nodes,
        truncated: truncated || fin.cut,
        coords: Some(CoordSpace::Screen),
    })
}

fn value_str_clone(v: &[CFTypeRef], i: usize) -> String {
    unsafe { cf_string(v[i]) }
        .map(|s| clip_text(&s, 300))
        .unwrap_or_default()
}
