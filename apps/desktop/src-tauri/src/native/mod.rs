//! Commands backed by the native crates (od-screen, od-input, od-a11y, od-audio).
//! Each area is a thin wrapper: blocking work runs on `spawn_blocking`, handles
//! live in Tauri managed state, payloads are the crates' serde types (which
//! match the TS contract JSON).

pub mod a11y;
pub mod audio;
pub mod idle;
pub mod input;
pub mod screen;

/// Our own process id: windows with this pid are OpenDive's (`app: "opendive"`).
pub fn own_pid() -> u32 {
    std::process::id()
}
