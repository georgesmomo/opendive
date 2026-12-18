// Prevents additional console window on Windows in release, DO NOT REMOVE!!
// (A consequence: `opendive --version` prints nothing from a Windows release build; Linux and macOS are fine.)
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `--version` and `--help` answer at once: no GTK, no window, no second instance forwarded.
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Some(text) = opendive_lib::cli::early_output(&args) {
        // not `println!`: `opendive --help | head -1` closes the pipe early, which must not panic
        use std::io::Write;
        let _ = writeln!(std::io::stdout(), "{text}");
        return;
    }
    // Must run before GTK/WebKit (and any other thread) start.
    opendive_lib::platform_env::apply();
    opendive_lib::run()
}
