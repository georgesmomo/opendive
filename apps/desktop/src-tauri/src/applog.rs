//! The app's own log file, written however the app is started (dock, autostart, terminal), so a
//! field problem can be analysed afterwards.
//!
//! - Every record goes to stderr (as before) and to `<app log dir>/opendive.log`
//!   (Linux: `~/.local/share/dev.opendive.app/logs/`, macOS: `~/Library/Logs/dev.opendive.app/`,
//!   Windows: `%LOCALAPPDATA%\dev.opendive.app\logs\`). The path is shown in Settings → About.
//! - Rotation: at 5 MB the file becomes `opendive.1.log` (`.1` → `.2` → `.3`, the oldest is dropped).
//! - Level: `OPENDIVE_LOG=debug|info|warn|error` (default `info` for OpenDive's own crates and the
//!   webview, `warn` for dependencies).
//! - Records logged before the directory is known (very early start-up) are kept in memory and
//!   written when the file opens.
//! - The agent writes one line per step through [`app_log`] (tool, target app, whether the screen
//!   changed, duration): never typed text, page content or keys.

use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

pub const FILE_NAME: &str = "opendive.log";
const MAX_BYTES: u64 = 5 * 1024 * 1024;
const KEEP: usize = 3;
const EARLY_MAX: usize = 2000;

struct Sink {
    path: PathBuf,
    file: File,
    size: u64,
}

static SINK: Mutex<Option<Sink>> = Mutex::new(None);
static EARLY: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// `YYYY-MM-DDTHH:MM:SS.mmmZ` (UTC) without a date crate.
fn timestamp() -> String {
    let d = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let secs = d.as_secs() as i64;
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // civil-from-days (H. Hinnant)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3600,
        (rem / 60) % 60,
        rem % 60,
        d.subsec_millis()
    )
}

fn rotated(path: &Path, n: usize) -> PathBuf {
    path.with_file_name(format!("opendive.{n}.log"))
}

/// `opendive.log` → `.1`, `.1` → `.2`, … ; the oldest is removed.
fn rotate(path: &Path) {
    let _ = fs::remove_file(rotated(path, KEEP));
    for n in (1..KEEP).rev() {
        let _ = fs::rename(rotated(path, n), rotated(path, n + 1));
    }
    let _ = fs::rename(path, rotated(path, 1));
}

fn write_line(line: &str) {
    let mut g = lock(&SINK);
    let Some(s) = g.as_mut() else {
        let mut e = lock(&EARLY);
        if e.len() < EARLY_MAX {
            e.push(line.to_string());
        }
        return;
    };
    if s.file.write_all(line.as_bytes()).is_ok() {
        s.size += line.len() as u64;
    }
    if s.size > MAX_BYTES {
        let _ = s.file.flush();
        rotate(&s.path);
        match OpenOptions::new().create(true).append(true).open(&s.path) {
            Ok(f) => {
                s.file = f;
                s.size = 0;
            }
            Err(_) => *g = None,
        }
    }
}

/// Open (or create) the log file in `dir`; rotates first when it is already over the size limit.
pub fn open(dir: &Path) -> std::io::Result<PathBuf> {
    fs::create_dir_all(dir)?;
    let path = dir.join(FILE_NAME);
    if fs::metadata(&path)
        .map(|m| m.len() > MAX_BYTES)
        .unwrap_or(false)
    {
        rotate(&path);
    }
    let mut file = OpenOptions::new().create(true).append(true).open(&path)?;
    let size = file.metadata().map(|m| m.len()).unwrap_or(0);
    let header = format!(
        "{} [INFO opendive] ── {} started (pid {}, session {}) ──\n",
        timestamp(),
        crate::buildinfo::get().line,
        std::process::id(),
        std::env::var("XDG_SESSION_TYPE").unwrap_or_default()
    );
    file.write_all(header.as_bytes())?;
    let early = std::mem::take(&mut *lock(&EARLY));
    for l in &early {
        let _ = file.write_all(l.as_bytes());
    }
    *lock(&SINK) = Some(Sink {
        path: path.clone(),
        file,
        size: size + header.len() as u64,
    });
    Ok(path)
}

/// Path of the current log file, if open.
pub fn current_path() -> Option<PathBuf> {
    lock(&SINK).as_ref().map(|s| s.path.clone())
}

/// stderr + file logger.
pub struct Logger(pub log::LevelFilter);

impl log::Log for Logger {
    fn enabled(&self, m: &log::Metadata) -> bool {
        let t = m.target();
        let own = t.starts_with("opendive") || t.starts_with("od_") || t.starts_with("webview");
        m.level()
            <= if own {
                self.0
            } else {
                self.0.min(log::LevelFilter::Warn)
            }
    }
    fn log(&self, r: &log::Record) {
        if !self.enabled(r.metadata()) {
            return;
        }
        eprintln!("[{} {}] {}", r.level(), r.target(), r.args());
        write_line(&format!(
            "{} [{} {}] {}\n",
            timestamp(),
            r.level(),
            r.target(),
            r.args()
        ));
    }
    fn flush(&self) {
        if let Some(s) = lock(&SINK).as_mut() {
            let _ = s.file.flush();
        }
    }
}

/// Install the logger (stderr now, the file once [`open`] is called).
pub fn init() {
    let level = std::env::var("OPENDIVE_LOG")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(log::LevelFilter::Info);
    if log::set_logger(Box::leak(Box::new(Logger(level)))).is_ok() {
        log::set_max_level(level);
    }
}

/// A line from the webview (the agent's step lines, UI warnings). `scope` is a short word.
#[tauri::command]
pub fn app_log(level: String, scope: String, message: String) {
    let lvl = match level.as_str() {
        "error" => log::Level::Error,
        "warn" => log::Level::Warn,
        "debug" => log::Level::Debug,
        _ => log::Level::Info,
    };
    let scope: String = scope
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(24)
        .collect();
    let target = format!("webview::{scope}");
    // one line per record: a multi-line message cannot fake other records
    let message: String = message
        .replace(['\n', '\r'], " ")
        .chars()
        .take(2000)
        .collect();
    log::log!(target: &target, lvl, "{message}");
}

/// Where the log file is (Settings → About), `None` when it could not be opened.
#[tauri::command]
pub fn app_log_path() -> Option<String> {
    current_path().map(|p| p.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timestamp_shape() {
        let t = timestamp();
        assert_eq!(t.len(), 24, "{t}");
        assert!(t.starts_with("20") && t.ends_with('Z'));
        assert_eq!(&t[10..11], "T");
    }

    #[test]
    fn rotation_keeps_three() {
        let dir = std::env::temp_dir().join(format!("od-applog-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let p = dir.join(FILE_NAME);
        for i in 0..5 {
            fs::write(&p, format!("gen {i}")).unwrap();
            rotate(&p);
        }
        assert!(!p.exists());
        assert_eq!(fs::read_to_string(rotated(&p, 1)).unwrap(), "gen 4");
        assert_eq!(fs::read_to_string(rotated(&p, 3)).unwrap(), "gen 2");
        assert!(!rotated(&p, 4).exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
