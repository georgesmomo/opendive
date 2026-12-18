//! Capture once and write the image.
//!
//! cargo run -p od-screen --example capture -- --target active-window --max-width 1280 out.jpg
//!   --target active-window|primary-screen|all-screens|<n>   (default primary-screen)
//!   --max-width N (default 1280, 0 = full)   --quality N (default 70)
//!   --format jpeg|webp|png (default: from the file extension)
//!   --repeat N   capture N times and print timings (+ probe timings)
//! Prints the Frame JSON without `dataBase64`, and the displays.

use od_screen::{CaptureOptions, CaptureTarget, ImageFormat, Screen};
use std::time::Instant;

fn main() {
    env_logger_lite();
    let mut opts = CaptureOptions {
        target: CaptureTarget::PrimaryScreen,
        max_width: 1280,
        format: ImageFormat::Jpeg,
        quality: 70,
        hide_self: None,
    };
    let mut out = None;
    let mut fmt_set = false;
    let mut repeat = 1;
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        let mut val = || args.next().expect("missing value");
        match a.as_str() {
            "--target" => {
                let v = val();
                opts.target = match v.as_str() {
                    "active-window" => CaptureTarget::ActiveWindow,
                    "primary-screen" => CaptureTarget::PrimaryScreen,
                    "all-screens" => CaptureTarget::AllScreens,
                    n => CaptureTarget::Display(
                        n.trim_start_matches("display:")
                            .parse()
                            .expect("bad target"),
                    ),
                }
            }
            "--max-width" => opts.max_width = val().parse().expect("number"),
            "--quality" => opts.quality = val().parse().expect("number"),
            "--format" => {
                opts.format = serde_json::from_value(serde_json::Value::String(val()))
                    .expect("jpeg|webp|png");
                fmt_set = true;
            }
            "--repeat" => repeat = val().parse().expect("number"),
            "--hide-self" => opts.hide_self = Some(true),
            p => out = Some(p.to_string()),
        }
    }
    let out = out.unwrap_or_else(|| "capture.jpg".into());
    if !fmt_set {
        opts.format = if out.ends_with(".png") {
            ImageFormat::Png
        } else if out.ends_with(".webp") {
            ImageFormat::Webp
        } else {
            ImageFormat::Jpeg
        };
    }
    let t = Instant::now();
    let screen = Screen::new().unwrap_or_else(|e| die(e));
    eprintln!(
        "backend {} ready in {:?}",
        screen.backend_name(),
        t.elapsed()
    );
    let displays = screen.displays().unwrap_or_else(|e| die(e));
    eprintln!("displays: {}", serde_json::to_string(&displays).unwrap());
    let mut frame = None;
    for i in 0..repeat {
        let t = Instant::now();
        let f = screen.capture(&opts).unwrap_or_else(|e| die(e));
        let ct = t.elapsed();
        let t = Instant::now();
        let p = screen.probe_change(opts.target).unwrap_or_else(|e| die(e));
        eprintln!(
            "#{i}: capture {:?} ({} KiB, change {:.4}), probe {:?} -> {:.4}",
            ct,
            f.data_base64.len() * 3 / 4 / 1024,
            f.change_ratio,
            t.elapsed(),
            p
        );
        frame = Some(f);
    }
    let mut f = frame.unwrap();
    use base64::Engine as _;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&f.data_base64)
        .unwrap();
    std::fs::write(&out, bytes).unwrap_or_else(|e| die(e));
    f.data_base64 = format!("<{} base64 chars>", f.data_base64.len());
    println!("{}", serde_json::to_string_pretty(&f).unwrap());
}

fn die(e: impl std::fmt::Display) -> ! {
    eprintln!("error: {e}");
    std::process::exit(1)
}

fn env_logger_lite() {
    struct L;
    impl log::Log for L {
        fn enabled(&self, _: &log::Metadata) -> bool {
            true
        }
        fn log(&self, r: &log::Record) {
            eprintln!("[{}] {}", r.level(), r.args());
        }
        fn flush(&self) {}
    }
    if std::env::var_os("OD_LOG").is_some() {
        static LOGGER: L = L;
        let _ = log::set_logger(&LOGGER);
        log::set_max_level(log::LevelFilter::Debug);
    }
}
