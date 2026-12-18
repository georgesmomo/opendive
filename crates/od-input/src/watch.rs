//! User-takeover detection plumbing shared by all backends.
//!
//! Two sources feed [`Activity::emit`]:
//! 1. a portable poller thread (this module) that reads the pointer position every
//!    [`POLL`] and reports a move away from where the agent left it — skipped while the agent
//!    injects and for [`GRACE`] afterwards;
//! 2. an optional backend source (X11 XInput2 raw events, Windows low-level hooks, macOS HID
//!    idle time) for keyboard and hardware mouse events, which can tell injected events apart.

use crate::backend::InputBackend;
use crate::{ActivityKind, Point, UserActivity};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const POLL: Duration = Duration::from_millis(30);
/// Events seen this long after the agent's last injection are still attributed to the agent.
pub const GRACE: Duration = Duration::from_millis(150);
/// Pointer drift (px) tolerated before calling it a human move.
pub const MOVE_TOLERANCE: f64 = 3.0;
/// At most one event per kind per this interval.
pub const DEBOUNCE: Duration = Duration::from_millis(200);

pub type Callback = Arc<dyn Fn(UserActivity) + Send + Sync>;

pub struct Activity {
    epoch: Instant,
    sink: Mutex<Option<Callback>>,
    injecting: AtomicU32,
    last_injection_ms: AtomicU64,
    last_emit: Mutex<[Option<Instant>; 2]>,
}

impl Default for Activity {
    fn default() -> Self {
        Self {
            epoch: Instant::now(),
            sink: Mutex::new(None),
            injecting: AtomicU32::new(0),
            last_injection_ms: AtomicU64::new(0),
            last_emit: Mutex::new([None, None]),
        }
    }
}

impl Activity {
    fn now_rel(&self) -> u64 {
        self.epoch.elapsed().as_millis() as u64 + 1
    }
    pub fn begin_injection(&self) {
        self.injecting.fetch_add(1, Ordering::SeqCst);
        self.last_injection_ms
            .store(self.now_rel(), Ordering::SeqCst);
    }
    pub fn end_injection(&self) {
        self.last_injection_ms
            .store(self.now_rel(), Ordering::SeqCst);
        let mut cur = self.injecting.load(Ordering::SeqCst);
        while cur > 0 {
            match self
                .injecting
                .compare_exchange(cur, cur - 1, Ordering::SeqCst, Ordering::SeqCst)
            {
                Ok(_) => break,
                Err(v) => cur = v,
            }
        }
    }
    /// Mark "the agent is injecting right now" (refreshes the grace window).
    pub fn touch(&self) {
        self.last_injection_ms
            .store(self.now_rel(), Ordering::SeqCst);
    }
    /// True while injecting or within [`GRACE`] of the last injected event.
    pub fn agent_busy(&self) -> bool {
        if self.injecting.load(Ordering::SeqCst) > 0 {
            return true;
        }
        let last = self.last_injection_ms.load(Ordering::SeqCst);
        last != 0 && self.now_rel().saturating_sub(last) < GRACE.as_millis() as u64
    }
    pub fn watching(&self) -> bool {
        self.sink
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_some()
    }
    pub fn set_sink(&self, cb: Option<Callback>) {
        *self.sink.lock().unwrap_or_else(|e| e.into_inner()) = cb;
    }
    /// Report human activity (debounced per kind). Returns true if delivered.
    pub fn emit(&self, kind: ActivityKind) -> bool {
        let cb = self.sink.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let Some(cb) = cb else { return false };
        {
            let mut le = self.last_emit.lock().unwrap_or_else(|e| e.into_inner());
            let slot = &mut le[kind as usize];
            if slot.is_some_and(|t| t.elapsed() < DEBOUNCE) {
                return false;
            }
            *slot = Some(Instant::now());
        }
        let at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        log::debug!("od-input: user activity {kind:?}");
        cb(UserActivity { kind, at });
        true
    }
}

pub struct Watcher {
    stop: Arc<AtomicBool>,
    threads: Vec<std::thread::JoinHandle<()>>,
    backend_stop: Option<Box<dyn FnOnce() + Send>>,
}

impl Watcher {
    pub fn start(backend: Arc<dyn InputBackend>, activity: Arc<Activity>) -> crate::Result<Self> {
        let stop = Arc::new(AtomicBool::new(false));
        let backend_stop = backend.start_activity_source(activity.clone())?;
        let s = stop.clone();
        let b = backend.clone();
        let a = activity.clone();
        let poller = std::thread::Builder::new()
            .name("od-input-takeover".into())
            .spawn(move || poll_loop(&*b, &a, &s))
            .map_err(|e| crate::Error::Backend(format!("spawn watcher: {e}")))?;
        Ok(Self {
            stop,
            threads: vec![poller],
            backend_stop,
        })
    }

    pub fn stop(mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(f) = self.backend_stop.take() {
            f();
        }
        for t in self.threads.drain(..) {
            let _ = t.join();
        }
    }
}

fn poll_loop(b: &dyn InputBackend, a: &Activity, stop: &AtomicBool) {
    let mut baseline: Option<Point> = None;
    while !stop.load(Ordering::SeqCst) {
        std::thread::sleep(POLL);
        if a.agent_busy() {
            baseline = None; // re-anchor where the agent leaves the pointer
            continue;
        }
        let Ok(pos) = b.cursor_position() else {
            continue;
        };
        match baseline {
            None => baseline = Some(pos),
            Some(base) if crate::path::dist(base, pos) > MOVE_TOLERANCE => {
                // re-check: the agent may have started injecting meanwhile
                if !a.agent_busy() {
                    a.emit(ActivityKind::Mouse);
                }
                baseline = Some(pos);
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn busy_window_and_debounce() {
        let a = Activity::default();
        assert!(!a.agent_busy());
        a.begin_injection();
        assert!(a.agent_busy());
        a.end_injection();
        assert!(a.agent_busy()); // grace
        std::thread::sleep(GRACE + Duration::from_millis(20));
        assert!(!a.agent_busy());

        let got = Arc::new(Mutex::new(Vec::new()));
        let g = got.clone();
        assert!(!a.emit(ActivityKind::Mouse)); // no sink
        a.set_sink(Some(Arc::new(move |e: UserActivity| {
            g.lock().unwrap().push(e.kind)
        })));
        assert!(a.emit(ActivityKind::Mouse));
        assert!(!a.emit(ActivityKind::Mouse)); // debounced
        assert!(a.emit(ActivityKind::Keyboard));
        assert_eq!(
            *got.lock().unwrap(),
            vec![ActivityKind::Mouse, ActivityKind::Keyboard]
        );
        a.end_injection(); // underflow-safe
    }
}
