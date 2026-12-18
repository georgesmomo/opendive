//! Perform one InputAction given as JSON.
//!
//! cargo run -p od-input --example act -- '{"type":"click","at":{"x":100,"y":200}}' [--speed fast]
//! cargo run -p od-input --example act -- pos        (prints the cursor position)

use od_input::{CursorSpeed, Input, InputAction};
use std::time::Instant;

fn main() {
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    let mut speed = CursorSpeed::Balanced;
    if let Some(i) = args.iter().position(|a| a == "--speed") {
        speed = serde_json::from_value(serde_json::Value::String(args[i + 1].clone()))
            .expect("deliberate|balanced|fast|instant");
        args.drain(i..=i + 1);
    }
    let input = Input::new().unwrap_or_else(|e| die(e));
    eprintln!("backend: {:?}", input.capabilities());
    // --watch: run the takeover watcher during the actions (as the app does) and print events
    if let Some(i) = args.iter().position(|a| a == "--watch") {
        args.remove(i);
        input
            .start_watch(|a| eprintln!("user activity: {a:?}"))
            .unwrap_or_else(|e| die(e));
    }
    for a in &args {
        if let Some(ms) = a.strip_prefix("sleep:") {
            std::thread::sleep(std::time::Duration::from_millis(ms.parse().unwrap_or(0)));
            continue;
        }
        if a == "pos" {
            println!(
                "{}",
                serde_json::to_string(&input.cursor_position().unwrap_or_else(|e| die(e))).unwrap()
            );
            continue;
        }
        let action: InputAction = serde_json::from_str(a).unwrap_or_else(|e| die(e));
        let t = Instant::now();
        input.perform(&action, speed).unwrap_or_else(|e| die(e));
        eprintln!(
            "done in {:?}; cursor now {:?}",
            t.elapsed(),
            input.cursor_position().ok()
        );
    }
}

fn die(e: impl std::fmt::Display) -> ! {
    eprintln!("error: {e}");
    std::process::exit(1)
}
