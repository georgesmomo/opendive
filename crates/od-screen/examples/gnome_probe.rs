//! Harmless GNOME Wayland probe (safe on a real desktop): creates the Mutter sessions, saves one
//! frame, times `capture` / `probe_change`, reads the cursor from the stream metadata, moves the
//! pointer by 2 px and back (no click, no key), closes the sessions.
//!
//! cargo run -p od-screen --example gnome_probe -- out.png

#[cfg(all(target_os = "linux", feature = "gnome-wayland"))]
fn main() {
    use od_screen::{CaptureOptions, CaptureTarget, ImageFormat, Screen, gnome};
    use std::time::{Duration, Instant};
    let out = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "gnome-probe.png".into());
    // SAFETY: single-threaded at this point
    unsafe { std::env::set_var("OPENDIVE_SCREEN_BACKEND", "gnome") };
    let t = Instant::now();
    let screen = Screen::new().expect("backend");
    let d = screen.displays().expect("displays");
    println!(
        "session + first frame: {:?}; displays {}",
        t.elapsed(),
        serde_json::to_string(&d).unwrap()
    );
    let mut opts = CaptureOptions {
        target: CaptureTarget::PrimaryScreen,
        max_width: 1280,
        format: ImageFormat::Jpeg,
        quality: 70,
        hide_self: None,
    };
    for i in 0..3 {
        let t = Instant::now();
        let f = screen.capture(&opts).expect("capture");
        let ct = t.elapsed();
        let t = Instant::now();
        let p = screen
            .probe_change(CaptureTarget::PrimaryScreen)
            .expect("probe");
        println!(
            "capture#{i} jpeg 1280w: {ct:?} ({} KiB); probe_change: {:?} -> {p:.4}",
            f.data_base64.len() * 3 / 4 / 1024,
            t.elapsed()
        );
    }
    opts.max_width = 0;
    opts.format = ImageFormat::Png;
    let f = screen.capture(&opts).expect("capture png");
    use base64::Engine as _;
    std::fs::write(
        &out,
        base64::engine::general_purpose::STANDARD
            .decode(&f.data_base64)
            .unwrap(),
    )
    .expect("write");
    println!("saved {out} ({}x{})", f.width, f.height);
    let s = gnome::shared().expect("session");
    println!("frames received so far: {}", s.frame_count());
    if std::env::var_os("OPENDIVE_SANDBOX").is_some() {
        // sandbox only: place the pointer first (a real desktop is never warped)
        s.pointer_motion(100.0, 100.0).expect("move");
        std::thread::sleep(Duration::from_millis(300));
    }
    if std::env::var_os("OD_PROBE_WATCH").is_some() {
        // read-only: sample the cursor metadata for 3 s
        for _ in 0..10 {
            println!("  cursor sample: {:?}", s.cursor());
            std::thread::sleep(Duration::from_millis(300));
        }
    }
    let c0 = s.cursor();
    println!(
        "cursor (stream metadata): {c0:?} (meta negotiated: {})",
        s.cursor_meta_negotiated()
    );
    if let Some((x, y)) = c0 {
        s.pointer_motion(x as f64 + 2.0, y as f64).expect("move");
        std::thread::sleep(Duration::from_millis(300));
        let c1 = s.cursor();
        s.pointer_motion(x as f64, y as f64).expect("move back");
        std::thread::sleep(Duration::from_millis(300));
        println!("after +2px: {c1:?}; after moving back: {:?}", s.cursor());
    } else {
        println!(
            "no cursor metadata (cursor not over the primary monitor, or not sent): pointer not moved"
        );
    }
    drop(s);
    gnome::close_shared();
    println!("sessions closed");
}

#[cfg(not(all(target_os = "linux", feature = "gnome-wayland")))]
fn main() {
    eprintln!("GNOME backend not built");
}
