//! Accessibility tree (od-a11y). Blocking calls run on worker threads.

use crate::error::{CmdError, CmdResult, blocking};
use od_a11y::{A11yOptions, A11ySnapshot};

fn map_err(e: od_a11y::Error) -> CmdError {
    CmdError::new(e.code(), format!("accessibility: {e}"))
}

#[tauri::command]
pub async fn a11y_available() -> CmdResult<bool> {
    blocking(|| Ok(od_a11y::available())).await
}

/// Text of the document in the active window (agent tool `read_page`).
#[tauri::command]
pub async fn a11y_page_text(opts: od_a11y::PageTextOptions) -> CmdResult<od_a11y::PageText> {
    blocking(move || {
        let mut p = od_a11y::page_text(&opts).map_err(map_err)?;
        if p.app.is_empty() {
            p.app = "unknown".into();
        }
        Ok(p)
    })
    .await
}

/// Activate item `#n` of the latest page text (agent tool `activate_item`).
#[tauri::command]
pub async fn a11y_activate_item(n: u32) -> CmdResult<String> {
    blocking(move || od_a11y::activate_item(n).map_err(map_err)).await
}

#[tauri::command]
pub async fn a11y_snapshot(opts: A11yOptions) -> CmdResult<A11ySnapshot> {
    blocking(move || {
        let mut snap = od_a11y::snapshot(&opts).map_err(map_err)?;
        if let Some(w) = snap.window.as_mut()
            && w.pid == Some(super::own_pid())
        {
            w.app = "opendive".into();
        }
        Ok(snap)
    })
    .await
}
