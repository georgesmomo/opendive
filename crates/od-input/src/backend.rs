//! Backend seam for input injection.

use crate::keys::Key;
use crate::watch::Activity;
use crate::{MouseButton, Point, Result};
use std::sync::Arc;

pub type StopFn = Box<dyn FnOnce() + Send>;

pub(crate) trait InputBackend: Send + Sync {
    fn name(&self) -> &'static str;
    /// Absolute pointer motion (virtual desktop, physical px).
    fn move_abs(&self, p: Point) -> Result<()>;
    fn button(&self, b: MouseButton, down: bool) -> Result<()>;
    /// Wheel notches; +dy = down, +dx = right.
    fn scroll(&self, dx: i32, dy: i32) -> Result<()>;
    fn key(&self, k: Key, down: bool) -> Result<()>;
    /// Type Unicode text independent of the keyboard layout.
    fn type_text(&self, text: &str, activity: &Activity) -> Result<()>;
    fn cursor_position(&self) -> Result<Point>;
    /// Flush queued requests to the server.
    fn flush(&self) -> Result<()> {
        Ok(())
    }
    /// Does `cursor_position` reflect our own `move_abs` immediately? (used to notice a human
    /// fighting the agent mid-animation)
    fn cursor_readback_reliable(&self) -> bool {
        true
    }
    /// Can the backend report human keyboard activity?
    fn keyboard_detection(&self) -> bool {
        false
    }
    /// Start a native activity source (keyboard / hardware mouse). Returns its stopper.
    fn start_activity_source(&self, _a: Arc<Activity>) -> Result<Option<StopFn>> {
        Ok(None)
    }
}
