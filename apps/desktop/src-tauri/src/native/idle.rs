//! GNOME Wayland: the Mutter RemoteDesktop/ScreenCast session (and GNOME's orange "screen is
//! being shared" indicator) lives from the first capture/input until it is closed. Close it when
//! no task has been running for [`IDLE_CLOSE`]; the next capture/input re-creates it.
//! No-op with the X11 backend (the session never exists).

use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
#[cfg(target_os = "linux")]
use std::time::Instant;

pub const IDLE_CLOSE: Duration = Duration::from_secs(60);

/// `OPENDIVE_IDLE_CLOSE_SECS` shortens the delay (tests).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn idle_close() -> Duration {
    std::env::var("OPENDIVE_IDLE_CLOSE_SECS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .map_or(IDLE_CLOSE, Duration::from_secs)
}

static GENERATION: AtomicU64 = AtomicU64::new(0);
static RUNNING: Mutex<bool> = Mutex::new(false);

pub fn task_started() {
    GENERATION.fetch_add(1, Ordering::SeqCst);
    *RUNNING.lock().unwrap_or_else(|p| p.into_inner()) = true;
}

pub fn task_ended() {
    let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    *RUNNING.lock().unwrap_or_else(|p| p.into_inner()) = false;
    #[cfg(target_os = "linux")]
    if crate::system::session_type() == Some("wayland") {
        let _ = std::thread::Builder::new()
            .name("od-idle-close".into())
            .spawn(move || {
                let start = Instant::now();
                std::thread::sleep(idle_close());
                let running = *RUNNING.lock().unwrap_or_else(|p| p.into_inner());
                if !running && GENERATION.load(Ordering::SeqCst) == generation {
                    log::info!(
                        "native: idle for {:?}, closing the GNOME screen-sharing session",
                        start.elapsed()
                    );
                    od_screen::gnome::close_shared();
                }
            });
    }
    let _ = generation;
}
