//! List windows / installed apps, focus or launch.
//!
//! cargo run -p od-input --example windows                 # windows + active window (JSON)
//! cargo run -p od-input --example windows -- installed    # installed apps
//! cargo run -p od-input --example windows -- focus <id>
//! cargo run -p od-input --example windows -- launch "Text Editor" [args…]
//! cargo run -p od-input --example windows -- resolve "Text Editor"   (Linux: which .desktop)

use od_input::Apps;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let apps = Apps::new().unwrap_or_else(|e| die(e));
    match args.first().map(String::as_str) {
        None => {
            let w = apps.windows().unwrap_or_else(|e| die(e));
            println!("{}", serde_json::to_string_pretty(&w).unwrap());
            println!(
                "active: {}",
                serde_json::to_string(&apps.active_window().unwrap_or_else(|e| die(e))).unwrap()
            );
        }
        Some("installed") => {
            let v = apps.installed().unwrap_or_else(|e| die(e));
            for a in &v {
                println!("{}", serde_json::to_string(a).unwrap());
            }
            eprintln!("{} apps", v.len());
        }
        Some("focus") => apps.focus(&args[1]).unwrap_or_else(|e| die(e)),
        Some("launch") => apps.launch(&args[1], &args[2..]).unwrap_or_else(|e| die(e)),
        #[cfg(target_os = "linux")]
        Some("resolve") => {
            let e = od_input::apps::desktop::scan();
            match od_input::apps::desktop::resolve(&e, &args[1]) {
                Some(x) => println!("{} ({}) exec={:?}", x.id, x.name, x.exec),
                None => die("no match"),
            }
        }
        Some(o) => die(format!("unknown command {o}")),
    }
}

fn die(e: impl std::fmt::Display) -> ! {
    eprintln!("error: {e}");
    std::process::exit(1)
}
