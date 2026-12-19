//! Print an accessibility snapshot as JSON (stdout) and timings (stderr).
//!
//! cargo run -p od-a11y --example snapshot -- --scope active-window --max-nodes 150 --interactive-only
//!
//! Flags: --scope active-window|screen  --max-nodes N  --interactive-only  --budget-ms N
//!        --no-enable (do not set org.a11y.Status.IsEnabled; pure read-only probe)
//!        --summary (one line per node instead of JSON)  --repeat N (time N snapshots)
use std::time::Instant;

use od_a11y::{A11yOptions, A11yScope};

fn main() {
    let mut opts = A11yOptions {
        scope: A11yScope::ActiveWindow,
        max_nodes: 150,
        interactive_only: false,
        time_budget_ms: None,
        target: None,
    };
    let (mut enable, mut summary, mut repeat) = (true, false, 1usize);
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        match a.as_str() {
            "--scope" => {
                opts.scope = match args.next().as_deref() {
                    Some("screen") => A11yScope::Screen,
                    _ => A11yScope::ActiveWindow,
                }
            }
            "--max-nodes" => {
                opts.max_nodes = args.next().and_then(|v| v.parse().ok()).unwrap_or(150)
            }
            "--budget-ms" => opts.time_budget_ms = args.next().and_then(|v| v.parse().ok()),
            "--interactive-only" => opts.interactive_only = true,
            "--no-enable" => enable = false,
            "--summary" => summary = true,
            "--repeat" => repeat = args.next().and_then(|v| v.parse().ok()).unwrap_or(1),
            "-h" | "--help" => {
                eprintln!(
                    "usage: snapshot [--scope active-window|screen] [--max-nodes N] [--interactive-only] [--budget-ms N] [--no-enable] [--summary] [--repeat N]"
                );
                return;
            }
            other => eprintln!("ignoring unknown argument {other}"),
        }
    }
    let t = Instant::now();
    let avail = od_a11y::available_with(enable);
    eprintln!("available: {avail} ({:?})", t.elapsed());
    if !avail {
        std::process::exit(2);
    }
    let mut last = None;
    for i in 0..repeat {
        let t = Instant::now();
        let r = od_a11y::snapshot(&opts);
        let el = t.elapsed();
        match &r {
            Ok(s) => eprintln!(
                "snapshot #{i}: {} nodes, truncated={}, coords={:?}, window={:?} in {:.1} ms",
                s.nodes.len(),
                s.truncated,
                s.coords,
                s.window.as_ref().map(|w| (&w.title, &w.app, w.bounds)),
                el.as_secs_f64() * 1000.0
            ),
            Err(e) => eprintln!(
                "snapshot #{i}: error {e} in {:.1} ms",
                el.as_secs_f64() * 1000.0
            ),
        }
        last = Some(r);
    }
    match last.unwrap() {
        Ok(s) if summary => {
            for n in &s.nodes {
                let b = n.bounds;
                println!(
                    "{:>4} <{:>4}> {:<12} {:?}{} [{},{} {}x{}] {}",
                    n.id,
                    n.parent_id.as_deref().unwrap_or("-"),
                    n.role,
                    n.name,
                    n.value
                        .as_ref()
                        .map(|v| format!(" = {v:?}"))
                        .unwrap_or_default(),
                    b.x,
                    b.y,
                    b.width,
                    b.height,
                    n.states.join(",")
                );
            }
        }
        Ok(s) => println!("{}", serde_json::to_string_pretty(&s).unwrap()),
        Err(e) => {
            eprintln!("error: {e}");
            std::process::exit(1);
        }
    }
}
