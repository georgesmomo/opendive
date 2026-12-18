//! Print UserActivity events (JSON lines) while watching for a human takeover.
//!
//! cargo run -p od-input --example watch -- [seconds=10] [--agent]
//!   --agent: also move the pointer as the agent every second (must NOT be reported)

use od_input::{CursorSpeed, Input, InputAction, Point};
use std::time::{Duration, Instant};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let secs: u64 = args.iter().find_map(|a| a.parse().ok()).unwrap_or(10);
    let agent = args.iter().any(|a| a == "--agent");
    let input = Input::new().unwrap_or_else(|e| die(e));
    eprintln!(
        "capabilities: {}",
        serde_json::to_string(&input.capabilities()).unwrap()
    );
    input
        .start_watch(|e| {
            println!("{}", serde_json::to_string(&e).unwrap());
        })
        .unwrap_or_else(|e| die(e));
    eprintln!("watching for {secs}s");
    let end = Instant::now() + Duration::from_secs(secs);
    let mut i = 0;
    while Instant::now() < end {
        if agent {
            let p = Point::new(300 + (i % 2) * 400, 300 + (i % 3) * 100);
            input
                .perform(&InputAction::Move { to: p }, CursorSpeed::Fast)
                .ok();
            input
                .perform(
                    &InputAction::Key {
                        combo: "shift".into(),
                    },
                    CursorSpeed::Fast,
                )
                .ok();
            i += 1;
        }
        std::thread::sleep(Duration::from_millis(1000));
    }
    input.stop_watch();
}

fn die(e: impl std::fmt::Display) -> ! {
    eprintln!("error: {e}");
    std::process::exit(1)
}
