//! # od-a11y
//!
//! Accessibility tree access for OpenDive's Set-of-Marks perception: AT-SPI2 on Linux,
//! UI Automation on Windows, AXUIElement on macOS.
//!
//! ```no_run
//! use od_a11y::{A11yOptions, A11yScope};
//! if od_a11y::available() {
//!     let snap = od_a11y::snapshot(&A11yOptions {
//!         scope: A11yScope::ActiveWindow,
//!         max_nodes: 150,
//!         interactive_only: true,
//!         time_budget_ms: None,
//!         target: None,
//!     })?;
//!     println!("{}", serde_json::to_string(&snap).unwrap());
//! }
//! # Ok::<(), od_a11y::Error>(())
//! ```
//!
//! ## Threading model
//! Both functions are **synchronous and blocking** (bounded by the time budget, default
//! 800 ms). They are `Send`-safe to call from any thread; on Linux one AT-SPI connection is
//! cached process-wide, on Windows each call initialises COM (MTA) on the calling thread.
//! From an async Tauri command, run them on a blocking thread:
//!
//! ```ignore
//! #[tauri::command]
//! async fn a11y_snapshot(opts: od_a11y::A11yOptions) -> Result<od_a11y::A11ySnapshot, String> {
//!     tauri::async_runtime::spawn_blocking(move || od_a11y::snapshot(&opts))
//!         .await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())
//! }
//! ```

mod error;
pub mod model;
pub mod roles;
mod types;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;
#[cfg(target_os = "linux")]
mod x11;

pub use error::{Error, Result};
pub use types::{
    A11yNode, A11yOptions, A11yScope, A11ySnapshot, CoordSpace, DEFAULT_TIME_BUDGET_MS, PageText,
    PageTextOptions, Rect, TargetWindow, WindowInfo,
};

/// Text of the document in the active window, in reading order, its interactive items numbered
/// (see [`PageText`]). Linux (AT-SPI) only for now; other platforms return `Unsupported`.
pub fn page_text(opts: &PageTextOptions) -> Result<PageText> {
    #[cfg(target_os = "linux")]
    {
        linux::page::page_text(opts)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = opts;
        Err(Error::Unsupported)
    }
}

/// Activate item `#n` of the latest [`page_text`] result (follow a link, press a button, focus a
/// field). Returns a short description of what was activated, e.g. `link "Next page"`.
pub fn activate_item(n: u32) -> Result<String> {
    #[cfg(target_os = "linux")]
    {
        linux::page::activate_item(n)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = n;
        Err(Error::Unsupported)
    }
}

/// Crate name, handy for logging / smoke tests.
pub const CRATE_NAME: &str = env!("CARGO_PKG_NAME");

/// Is an accessibility backend reachable right now?
///
/// - Linux: the AT-SPI bus and registry answer. Also sets `org.a11y.Status.IsEnabled`
///   to true (what a screen reader does) so Qt / Chromium / Firefox started afterwards
///   expose their tree. Use [`available_with`] with `enable = false` for a pure probe.
/// - Windows: UI Automation can be initialised.
/// - macOS: the process is trusted for Accessibility (`AXIsProcessTrusted`).
pub fn available() -> bool {
    available_with(true)
}

/// Linux: switch `org.a11y.Status.IsEnabled` back off if [`available`] turned it on (it is saved
/// in the desktop settings and would outlive the app), unless a screen reader runs. Call when the
/// app quits. Returns true when it was switched off. Other platforms: no-op.
pub fn restore_platform_flag() -> bool {
    #[cfg(target_os = "linux")]
    {
        linux::restore_enabled()
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

/// Linux: file recording that the app turned the accessibility flag on, so the next run restores
/// it after a crash. Other platforms: no-op.
pub fn set_platform_flag_marker(path: std::path::PathBuf) {
    #[cfg(target_os = "linux")]
    linux::set_flag_marker(path);
    #[cfg(not(target_os = "linux"))]
    let _ = path;
}

/// [`available`], choosing whether to switch the platform's accessibility flag on.
pub fn available_with(enable: bool) -> bool {
    #[cfg(target_os = "linux")]
    {
        linux::available(enable)
    }
    #[cfg(windows)]
    {
        let _ = enable;
        windows::available()
    }
    #[cfg(target_os = "macos")]
    {
        macos::available(enable)
    }
    #[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
    {
        let _ = enable;
        false
    }
}

/// Take a snapshot of the accessibility tree (see [`A11yOptions`]).
pub fn snapshot(opts: &A11yOptions) -> Result<A11ySnapshot> {
    #[cfg(target_os = "linux")]
    {
        linux::snapshot(opts)
    }
    #[cfg(windows)]
    {
        windows::snapshot(opts)
    }
    #[cfg(target_os = "macos")]
    {
        macos::snapshot(opts)
    }
    #[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
    {
        let _ = opts;
        Err(Error::Unsupported)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn crate_name_is_set() {
        assert_eq!(super::CRATE_NAME, "od-a11y");
    }

    #[test]
    fn options_parse_from_ts_contract_json() {
        let o: A11yOptions = serde_json::from_value(
            json!({"scope":"active-window","maxNodes":150,"interactiveOnly":true}),
        )
        .unwrap();
        assert_eq!(
            o,
            A11yOptions {
                scope: A11yScope::ActiveWindow,
                max_nodes: 150,
                interactive_only: true,
                time_budget_ms: None,
                target: None,
            }
        );
        let o: A11yOptions = serde_json::from_value(json!({
            "scope":"active-window","maxNodes":150,"interactiveOnly":true,
            "target":{"id":"atspi::1.5/org/a11y/atspi/accessible/3","pid":42,"title":"Calculator"}
        }))
        .unwrap();
        assert_eq!(
            o.target,
            Some(TargetWindow {
                id: Some("atspi::1.5/org/a11y/atspi/accessible/3".into()),
                pid: Some(42),
                title: "Calculator".into(),
            })
        );
        let p: PageTextOptions =
            serde_json::from_value(json!({"maxChars":500,"target":{"title":"Inbox"}})).unwrap();
        assert_eq!(
            p.target.map(|t| (t.pid, t.title)),
            Some((None, "Inbox".into()))
        );
        let o: A11yOptions = serde_json::from_value(
            json!({"scope":"screen","maxNodes":5,"interactiveOnly":false,"timeBudgetMs":300}),
        )
        .unwrap();
        assert_eq!(o.scope, A11yScope::Screen);
        assert_eq!(o.time_budget_ms, Some(300));
        assert!(
            serde_json::from_value::<A11yOptions>(
                json!({"scope":"desktop","maxNodes":5,"interactiveOnly":false})
            )
            .is_err()
        );
        // Round trip omits the extension when unset.
        assert_eq!(
            serde_json::to_value(&A11yOptions::default()).unwrap(),
            json!({"scope":"active-window","maxNodes":300,"interactiveOnly":true})
        );
    }

    #[test]
    fn snapshot_serializes_to_ts_contract_shape() {
        let snap = A11ySnapshot {
            taken_at: 1_765_000_000_000,
            window: Some(WindowInfo {
                id: "atspi::1.23/org/a11y/atspi/accessible/1".into(),
                title: "Calculator".into(),
                app: "gnome-calculator".into(),
                pid: Some(4242),
                bounds: Rect::new(10, 20, 300, 400),
                focused: true,
            }),
            nodes: vec![
                A11yNode {
                    id: "1".into(),
                    parent_id: None,
                    role: "window".into(),
                    name: "Calculator".into(),
                    value: None,
                    description: None,
                    bounds: Rect::new(10, 20, 300, 400),
                    states: vec!["enabled".into(), "active".into()],
                },
                A11yNode {
                    id: "2".into(),
                    parent_id: Some("1".into()),
                    role: "textbox".into(),
                    name: "Display".into(),
                    value: Some("42".into()),
                    description: Some("Result".into()),
                    bounds: Rect::new(20, 30, 280, 50),
                    states: vec!["focused".into(), "editable".into()],
                },
            ],
            truncated: false,
            coords: Some(CoordSpace::Screen),
        };
        let expected = json!({
            "takenAt": 1765000000000u64,
            "window": {"id":"atspi::1.23/org/a11y/atspi/accessible/1","title":"Calculator","app":"gnome-calculator","pid":4242,
                       "bounds":{"x":10,"y":20,"width":300,"height":400},"focused":true},
            "nodes": [
                {"id":"1","role":"window","name":"Calculator","bounds":{"x":10,"y":20,"width":300,"height":400},"states":["enabled","active"]},
                {"id":"2","parentId":"1","role":"textbox","name":"Display","value":"42","description":"Result",
                 "bounds":{"x":20,"y":30,"width":280,"height":50},"states":["focused","editable"]}
            ],
            "truncated": false,
            "coords": "screen"
        });
        assert_eq!(serde_json::to_value(&snap).unwrap(), expected);
        // And back.
        let back: A11ySnapshot = serde_json::from_value(expected).unwrap();
        assert_eq!(back, snap);
        // Optional fields absent in the minimal contract form.
        let min: A11ySnapshot =
            serde_json::from_value(json!({"takenAt":1,"nodes":[],"truncated":true})).unwrap();
        assert_eq!(min.window, None);
        assert_eq!(min.coords, None);
        assert_eq!(
            serde_json::to_value(CoordSpace::Window).unwrap(),
            json!("window")
        );
    }

    #[test]
    fn translate_shifts_and_marks_screen() {
        let mut s = A11ySnapshot {
            taken_at: 0,
            window: None,
            nodes: vec![],
            truncated: false,
            coords: Some(CoordSpace::Window),
        };
        s.nodes.push(A11yNode {
            id: "1".into(),
            parent_id: None,
            role: "button".into(),
            name: "x".into(),
            value: None,
            description: None,
            bounds: Rect::new(1, 2, 3, 4),
            states: vec![],
        });
        s.translate(100, 200);
        assert_eq!(s.nodes[0].bounds, Rect::new(101, 202, 3, 4));
        assert_eq!(s.coords, Some(CoordSpace::Screen));
    }

    #[test]
    fn error_codes() {
        assert_eq!(
            Error::PermissionDenied("x".into()).code(),
            "permission-denied"
        );
        assert_eq!(
            serde_json::to_value(Error::NoActiveWindow(String::new())).unwrap(),
            json!("no active window found")
        );
    }
}
