//! Print the page text of the active window (what the agent's `read_page` tool returns).
//!
//!     cargo run -p od-a11y --example page_text [--activate N] [--max-chars N] [--no-enable]
//!
//! With `--activate N`, reads the page then activates item `#N` (follows the link / presses the button).
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let val = |k: &str| {
        args.iter()
            .position(|a| a == k)
            .and_then(|i| args.get(i + 1))
            .and_then(|v| v.parse::<u32>().ok())
    };
    let opts = od_a11y::PageTextOptions {
        max_chars: val("--max-chars"),
        time_budget_ms: None,
        target: None,
    };
    // `--no-enable`: do not switch `org.a11y.Status.IsEnabled` on (pure probe).
    let enable = !args.iter().any(|a| a == "--no-enable");
    if !od_a11y::available_with(enable) {
        eprintln!("accessibility unavailable");
        std::process::exit(2);
    }
    match od_a11y::page_text(&opts) {
        Ok(p) => {
            println!(
                "app={} title={:?} url={:?} document={} nodes={} items={} truncated={}",
                p.app, p.title, p.url, p.document, p.nodes, p.items, p.truncated
            );
            println!("{}", p.text);
        }
        Err(e) => {
            eprintln!("page text failed: {e}");
            std::process::exit(1);
        }
    }
    if let Some(n) = val("--activate") {
        match od_a11y::activate_item(n) {
            Ok(d) => println!("activated #{n}: {d}"),
            Err(e) => {
                eprintln!("activate failed: {e}");
                std::process::exit(1);
            }
        }
    }
}
