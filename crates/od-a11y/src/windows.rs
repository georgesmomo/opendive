//! Windows backend: UI Automation (COM, MTA) through the `uiautomation` crate.
//!
//! - One cache request (properties + pattern availability/state) is built per snapshot;
//!   each tree step is a single `FindAllBuildCache(Children, ControlView)` call returning
//!   all children of a node with their properties, so the walk costs one cross-process
//!   call per expanded node instead of ~10.
//! - The walk runs on a worker thread that publishes nodes as it goes. The caller waits
//!   until the walk ends or the time budget expires and then returns what was collected
//!   (`truncated: true`): a hung application cannot block the snapshot. The worker sees
//!   the cancel flag after its current UIA call returns (UIA's own timeouts apply).
//! - Bounds: `BoundingRectangle` is in physical screen pixels when the calling process is
//!   per-monitor DPI aware (Tauri apps are).
//!
//! Not run locally (developed on Linux); type-checked with `cargo check --target
//! x86_64-pc-windows-gnu`.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};

use uiautomation::core::{UIAutomation, UICacheRequest, UIElement};
use uiautomation::types::{ElementMode, Handle, TreeScope, UIProperty};
use uiautomation::variants::Variant;
use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

use crate::error::{Error, Result};
use crate::model::{RawNode, clip_text, finalize, is_interesting};
use crate::roles::{RoleClass, role_class, uia_role};
use crate::types::{A11yOptions, A11yScope, A11ySnapshot, CoordSpace, Rect, WindowInfo, now_ms};

const PROPS: &[UIProperty] = &[
    UIProperty::Name,
    UIProperty::ControlType,
    UIProperty::BoundingRectangle,
    UIProperty::IsEnabled,
    UIProperty::HasKeyboardFocus,
    UIProperty::IsKeyboardFocusable,
    UIProperty::IsOffscreen,
    UIProperty::IsPassword,
    UIProperty::HelpText,
    UIProperty::ProcessId,
    UIProperty::IsRequiredForForm,
    UIProperty::IsInvokePatternAvailable,
    UIProperty::IsTogglePatternAvailable,
    UIProperty::IsSelectionItemPatternAvailable,
    UIProperty::IsExpandCollapsePatternAvailable,
    UIProperty::IsValuePatternAvailable,
    UIProperty::ValueValue,
    UIProperty::ValueIsReadOnly,
    UIProperty::RangeValueValue,
    UIProperty::ToggleToggleState,
    UIProperty::ExpandCollapseExpandCollapseState,
    UIProperty::SelectionItemIsSelected,
];

fn automation() -> Result<UIAutomation> {
    // COM may already be initialised on this thread (e.g. STA by the UI): fall back to
    // the already-initialised apartment.
    UIAutomation::new()
        .or_else(|_| UIAutomation::new_direct())
        .map_err(|e| Error::Unavailable(format!("UI Automation: {e}")))
}

pub fn available() -> bool {
    std::thread::spawn(|| {
        automation()
            .and_then(|a| {
                a.get_root_element()
                    .map_err(|e| Error::Backend(e.to_string()))
            })
            .is_ok()
    })
    .join()
    .unwrap_or(false)
}

fn cache_request(a: &UIAutomation) -> std::result::Result<UICacheRequest, uiautomation::Error> {
    let req = a.create_cache_request()?;
    for p in PROPS {
        req.add_property(*p)?;
    }
    req.set_tree_scope(TreeScope::Element)?;
    // Keep full references: needed to expand children.
    req.set_element_mode(ElementMode::Full)?;
    Ok(req)
}

fn pbool(e: &UIElement, p: UIProperty) -> bool {
    e.get_cached_property_value(p)
        .ok()
        .and_then(|v: Variant| TryInto::<bool>::try_into(&v).ok())
        .unwrap_or(false)
}
fn pi32(e: &UIElement, p: UIProperty) -> Option<i32> {
    e.get_cached_property_value(p)
        .ok()
        .and_then(|v: Variant| TryInto::<i32>::try_into(&v).ok())
}
fn pf64(e: &UIElement, p: UIProperty) -> Option<f64> {
    e.get_cached_property_value(p)
        .ok()
        .and_then(|v: Variant| TryInto::<f64>::try_into(&v).ok())
}
fn pstr(e: &UIElement, p: UIProperty) -> Option<String> {
    e.get_cached_property_value(p)
        .ok()
        .and_then(|v: Variant| TryInto::<String>::try_into(&v).ok())
}

fn to_raw(e: &UIElement, parent: Option<usize>, is_root: bool) -> RawNode {
    let ct = e.get_cached_control_type().map(|c| c as i32).unwrap_or(0);
    let role = uia_role(ct);
    let name = e.get_cached_name().unwrap_or_default();
    let help = pstr(e, UIProperty::HelpText).filter(|s| !s.trim().is_empty());
    let bounds = e
        .get_cached_bounding_rectangle()
        .ok()
        .map(|r| Rect::new(r.get_left(), r.get_top(), r.get_width(), r.get_height()));
    let mut states: Vec<&'static str> = Vec::new();
    if pbool(e, UIProperty::HasKeyboardFocus) {
        states.push("focused");
    }
    if pbool(e, UIProperty::IsKeyboardFocusable) {
        states.push("focusable");
    }
    states.push(if pbool(e, UIProperty::IsEnabled) {
        "enabled"
    } else {
        "disabled"
    });
    let toggle = if pbool(e, UIProperty::IsTogglePatternAvailable) {
        pi32(e, UIProperty::ToggleToggleState)
    } else {
        None
    };
    match toggle {
        Some(1) => states.push("checked"),
        Some(2) => states.push("mixed"),
        _ => {}
    }
    if pbool(e, UIProperty::IsSelectionItemPatternAvailable) {
        states.push("selectable");
        if pbool(e, UIProperty::SelectionItemIsSelected) {
            states.push("selected");
        }
    }
    if pbool(e, UIProperty::IsExpandCollapsePatternAvailable) {
        match pi32(e, UIProperty::ExpandCollapseExpandCollapseState) {
            Some(1) | Some(2) => states.push("expanded"),
            Some(0) => states.push("collapsed"),
            _ => {}
        }
    }
    let has_value = pbool(e, UIProperty::IsValuePatternAvailable);
    if role == "textbox" {
        states.push(if has_value && !pbool(e, UIProperty::ValueIsReadOnly) {
            "editable"
        } else {
            "readonly"
        });
    }
    if pbool(e, UIProperty::IsRequiredForForm) {
        states.push("required");
    }
    if pbool(e, UIProperty::IsOffscreen) && !is_root {
        states.push("offscreen");
    }
    let password = pbool(e, UIProperty::IsPassword);
    let value = match role {
        "textbox" | "combobox" if has_value && !password => {
            pstr(e, UIProperty::ValueValue).map(|v| clip_text(&v, 500))
        }
        "slider" | "spinbutton" | "progressbar" | "scrollbar" => {
            pf64(e, UIProperty::RangeValueValue).map(fmt_num)
        }
        "checkbox" | "radio" | "switch" => toggle.map(|t| match t {
            1 => "checked".into(),
            2 => "mixed".into(),
            _ => "unchecked".into(),
        }),
        _ => None,
    };
    let actionable = [
        UIProperty::IsInvokePatternAvailable,
        UIProperty::IsTogglePatternAvailable,
        UIProperty::IsSelectionItemPatternAvailable,
        UIProperty::IsExpandCollapsePatternAvailable,
    ]
    .iter()
    .any(|p| pbool(e, *p));
    let name = if name.trim().is_empty() {
        help.clone().unwrap_or_default()
    } else {
        name
    };
    RawNode {
        parent,
        role,
        name,
        value,
        description: help,
        bounds,
        states,
        actionable,
        is_root,
    }
}

fn fmt_num(v: f64) -> String {
    if v.fract() == 0.0 && v.abs() < 1e15 {
        format!("{}", v as i64)
    } else {
        format!("{v:.2}")
    }
}

struct Shared {
    raw: Vec<RawNode>,
    window: Option<WindowInfo>,
    done: bool,
    truncated: bool,
    error: Option<Error>,
}

pub fn snapshot(opts: &A11yOptions) -> Result<A11ySnapshot> {
    let started = Instant::now();
    let deadline = started + opts.time_budget();
    let shared = Arc::new(Mutex::new(Shared {
        raw: Vec::new(),
        window: None,
        done: false,
        truncated: false,
        error: None,
    }));
    let cancel = Arc::new(AtomicBool::new(false));
    let (tx, rx) = mpsc::channel::<()>();
    {
        let (shared, cancel, opts) = (shared.clone(), cancel.clone(), opts.clone());
        std::thread::Builder::new()
            .name("od-a11y-uia".into())
            .spawn(move || {
                let r = walk(&opts, deadline, &shared, &cancel);
                let mut g = shared.lock().unwrap_or_else(|e| e.into_inner());
                if let Err(e) = r {
                    g.error = Some(e);
                }
                g.done = true;
                let _ = tx.send(());
            })
            .map_err(|e| Error::Backend(e.to_string()))?;
    }
    let _ = rx.recv_timeout(
        deadline.saturating_duration_since(Instant::now()) + Duration::from_millis(20),
    );
    cancel.store(true, Ordering::SeqCst);
    let mut g = shared.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(e) = g.error.take() {
        return Err(e);
    }
    let truncated = g.truncated || !g.done;
    log::debug!(
        "od-a11y(uia): visited={} done={} in {:?}",
        g.raw.len(),
        g.done,
        started.elapsed()
    );
    let fin = finalize(
        &g.raw,
        opts.interactive_only,
        opts.max_nodes.max(1) as usize,
    );
    Ok(A11ySnapshot {
        taken_at: now_ms(),
        window: g.window.clone(),
        nodes: fin.nodes,
        truncated: truncated || fin.cut,
        coords: Some(CoordSpace::Screen),
    })
}

fn walk(
    opts: &A11yOptions,
    deadline: Instant,
    shared: &Mutex<Shared>,
    cancel: &AtomicBool,
) -> Result<()> {
    let ua = automation()?;
    let be = |e: uiautomation::Error| Error::Backend(e.to_string());
    let req = cache_request(&ua).map_err(be)?;
    let cond = ua.get_control_view_condition().map_err(be)?;
    let desktop = ua.get_root_element().map_err(be)?;

    let fg = unsafe { GetForegroundWindow() };
    let active = if fg.is_invalid() {
        None
    } else {
        ua.element_from_handle_build_cache(Handle::from(fg), &req)
            .ok()
    };
    let roots: Vec<UIElement> = match opts.scope {
        A11yScope::ActiveWindow => vec![
            active
                .clone()
                .ok_or_else(|| Error::NoActiveWindow(String::new()))?,
        ],
        A11yScope::Screen => {
            let mut v = desktop
                .find_all_build_cache(TreeScope::Children, &cond, &req)
                .map_err(be)?;
            v.retain(|w| {
                !pbool(w, UIProperty::IsOffscreen)
                    && w.get_cached_bounding_rectangle()
                        .is_ok_and(|r| r.get_width() > 0 && r.get_height() > 0)
            });
            if let Some(a) = &active {
                if let Some(pos) = v
                    .iter()
                    .position(|w| ua.compare_elements(w, a).unwrap_or(false))
                {
                    let w = v.remove(pos);
                    v.insert(0, w);
                }
            }
            v
        }
    };
    if let Some(a) = &active {
        let pid = pi32(a, UIProperty::ProcessId).map(|p| p as u32);
        let r = a.get_cached_bounding_rectangle().ok();
        let app = pid.and_then(exe_name).unwrap_or_default();
        let rid = a
            .get_runtime_id()
            .unwrap_or_default()
            .iter()
            .map(|x| x.to_string())
            .collect::<Vec<_>>()
            .join(".");
        shared.lock().unwrap_or_else(|e| e.into_inner()).window = Some(WindowInfo {
            id: format!("uia:{rid}"),
            title: a.get_cached_name().unwrap_or_default(),
            app,
            pid,
            bounds: r
                .map(|r| Rect::new(r.get_left(), r.get_top(), r.get_width(), r.get_height()))
                .unwrap_or_default(),
            focused: true,
        });
    }

    let max_nodes = opts.max_nodes.max(1) as usize;
    let interactive = opts.interactive_only;
    let visit_cap = if interactive {
        (max_nodes * 25).clamp(2000, 20000)
    } else {
        max_nodes
    };
    let target = max_nodes + max_nodes / 4 + 8;
    // (element, raw index, root index)
    let mut queue: std::collections::VecDeque<(UIElement, usize, usize)> =
        std::collections::VecDeque::new();
    let mut candidates = 0usize;
    {
        let mut g = shared.lock().unwrap_or_else(|e| e.into_inner());
        for r in roots {
            let idx = g.raw.len();
            g.raw.push(to_raw(&r, None, true));
            queue.push_back((r, idx, idx));
        }
    }
    while let Some((el, idx, root)) = queue.pop_front() {
        if cancel.load(Ordering::SeqCst) || Instant::now() >= deadline {
            shared.lock().unwrap_or_else(|e| e.into_inner()).truncated = true;
            return Ok(());
        }
        let children = match el.find_all_build_cache(TreeScope::Children, &cond, &req) {
            Ok(c) => c,
            Err(_) => continue,
        };
        let mut g = shared.lock().unwrap_or_else(|e| e.into_inner());
        let vp = g.raw[root].bounds;
        for c in children {
            if g.raw.len() >= visit_cap || (interactive && candidates >= target) {
                g.truncated = true;
                return Ok(());
            }
            let node = to_raw(&c, Some(idx), false);
            let i = g.raw.len();
            let interesting = is_interesting(&node, vp.as_ref());
            if interesting
                && (role_class(node.role) != RoleClass::Text || !node.name.trim().is_empty())
            {
                candidates += 1;
            }
            let expand = !interactive
                || (!node.has_state("offscreen")
                    && match (node.bounds, vp) {
                        (Some(b), Some(v)) if !b.is_empty() => b.intersects(&v),
                        _ => true,
                    });
            g.raw.push(node);
            if expand {
                queue.push_back((c, i, root));
            }
        }
    }
    Ok(())
}

fn exe_name(pid: u32) -> Option<String> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{
        OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
        QueryFullProcessImageNameW,
    };
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(
            h,
            PROCESS_NAME_WIN32,
            windows::core::PWSTR(buf.as_mut_ptr()),
            &mut len,
        )
        .is_ok();
        let _ = CloseHandle(h);
        if !ok {
            return None;
        }
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        let file = path.rsplit(['\\', '/']).next()?.to_lowercase();
        Some(file.strip_suffix(".exe").unwrap_or(&file).to_string())
    }
}
