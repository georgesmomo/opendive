//! E2E self-test support. With `OPENDIVE_SELFTEST=<output.json>` the panel
//! webview runs `src/platform/tauri/selftest.ts` over the real bridge, then
//! calls `selftest_finish`, which writes the report and exits the app.
//!
//! Env: `OPENDIVE_SELFTEST_SSE_URL` (stream check), `OPENDIVE_SELFTEST_INPUT=1`
//! (typing into a focused xterm), `OPENDIVE_SELFTEST_TIMEOUT` (s, default 240).
//! A watchdog writes a failure report if the webview never starts or hangs.

use crate::error::{CmdError, CmdResult};
use serde::Serialize;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Runtime};

static STARTED: AtomicBool = AtomicBool::new(false);
static FINISHED: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SelftestConfig {
    pub output: String,
    pub sse_url: Option<String>,
    pub input: bool,
    /// A zip with one skill (`selftest-zip-skill`) for the import check.
    pub zip_path: String,
    /// Window title of the xterm started by scripts/selftest.sh, if any.
    pub xterm_title: Option<String>,
    /// `OPENDIVE_SELFTEST_ONLY`: regex of the check names to run (others are skipped).
    pub only: Option<String>,
}

pub fn output_path() -> Option<PathBuf> {
    std::env::var_os("OPENDIVE_SELFTEST")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

fn write_report(path: &PathBuf, v: &serde_json::Value) {
    if let Some(d) = path.parent() {
        let _ = std::fs::create_dir_all(d);
    }
    if let Ok(mut f) = std::fs::File::create(path) {
        let _ = f.write_all(
            serde_json::to_string_pretty(v)
                .unwrap_or_default()
                .as_bytes(),
        );
    }
}

fn make_zip(dir: &std::path::Path) -> CmdResult<PathBuf> {
    use zip::write::SimpleFileOptions;
    std::fs::create_dir_all(dir)?;
    let p = dir.join("selftest-skills.zip");
    let f = std::fs::File::create(&p)?;
    let mut w = zip::ZipWriter::new(f);
    let o = SimpleFileOptions::default();
    w.start_file("selftest-zip-skill/SKILL.md", o)?;
    w.write_all(b"---\nname: Selftest zip skill\ndescription: imported by the self-test\n---\n\nDo nothing.\n")?;
    w.start_file("selftest-zip-skill/ref/notes.md", o)?;
    w.write_all(b"zip resource ok")?;
    w.start_file("selftest-zip-skill/evil.sh", o)?;
    w.write_all(b"#!/bin/sh\necho should never be stored\n")?;
    w.finish()?;
    Ok(p)
}

/// Start the watchdog (call once in setup when the self-test is on).
pub fn start_watchdog<R: Runtime>(app: &AppHandle<R>) {
    let Some(out) = output_path() else { return };
    let timeout: u64 = std::env::var("OPENDIVE_SELFTEST_TIMEOUT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(240);
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(45));
        if !STARTED.load(Ordering::SeqCst) {
            write_report(
                &out,
                &serde_json::json!({
                    "ok": false,
                    "error": "self-test never started: the panel webview did not create the Tauri platform within 45 s",
                    "checks": [],
                }),
            );
            app.exit(3);
            return;
        }
        std::thread::sleep(Duration::from_secs(timeout.saturating_sub(45)));
        if !FINISHED.load(Ordering::SeqCst) {
            write_report(
                &out,
                &serde_json::json!({
                    "ok": false,
                    "error": format!("self-test timed out after {timeout} s"),
                    "checks": [],
                }),
            );
            app.exit(4);
        }
    });
}

/// `null` when the self-test is off. Marks the self-test as started.
#[tauri::command]
pub fn selftest_config<R: Runtime>(app: AppHandle<R>) -> CmdResult<Option<SelftestConfig>> {
    use tauri::Manager;
    let Some(out) = output_path() else {
        return Ok(None);
    };
    if STARTED.swap(true, Ordering::SeqCst) {
        // Only one run per process (StrictMode double effects, reloads).
        return Err(CmdError::new("busy", "self-test already started"));
    }
    let dir = app
        .path()
        .app_cache_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("selftest");
    let zip = make_zip(&dir)?;
    Ok(Some(SelftestConfig {
        output: out.to_string_lossy().into_owned(),
        sse_url: std::env::var("OPENDIVE_SELFTEST_SSE_URL")
            .ok()
            .filter(|s| !s.is_empty()),
        input: std::env::var("OPENDIVE_SELFTEST_INPUT").is_ok_and(|v| v == "1"),
        zip_path: zip.to_string_lossy().into_owned(),
        xterm_title: std::env::var("OPENDIVE_SELFTEST_XTERM")
            .ok()
            .filter(|s| !s.is_empty()),
        only: std::env::var("OPENDIVE_SELFTEST_ONLY")
            .ok()
            .filter(|s| !s.is_empty()),
    }))
}

#[tauri::command]
pub fn selftest_log(line: String) {
    eprintln!("[selftest] {line}");
}

/// Write the report and exit (code 0 when `report.ok`, 1 otherwise).
#[tauri::command]
pub fn selftest_finish<R: Runtime>(app: AppHandle<R>, report: serde_json::Value) -> CmdResult<()> {
    let out = output_path().ok_or_else(|| CmdError::invalid("self-test is not enabled"))?;
    FINISHED.store(true, Ordering::SeqCst);
    write_report(&out, &report);
    let ok = report.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    let app2 = app.clone();
    // Let the IPC reply reach the webview first.
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(200));
        app2.exit(if ok { 0 } else { 1 });
    });
    Ok(())
}
