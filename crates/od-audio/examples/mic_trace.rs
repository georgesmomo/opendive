//! cargo run -p od-audio --example mic_trace [-- --ms 3000] [--device <id>] [--conditioned]
//!
//! Opens the microphone through the app's own source (`MicSource`: cpal → ALSA `default` →
//! PipeWire) for `--ms` milliseconds and prints a time line of the signal level, to find where a
//! transient sits (stream start, stream stop, a click...). Nothing is recorded or kept: every
//! 5 ms window is reduced to (mean, rms, peak) on the fly and only those numbers are printed.
//!
//! Output: arrival of the first block, the first 400 ms window by window, every later window
//! louder than -20 dBFS (rms) or with |sample| >= 0.99, and the last 200 ms before the stop.
use od_audio::capture::{AudioSource, MicSource, SourceMsg};
use od_audio::condition::InputConditioner;
use std::sync::mpsc;
use std::time::{Duration, Instant};

struct Win {
    t_ms: f64,
    mean: f32,
    rms: f32,
    peak: f32,
    clipped: usize,
}

fn db(v: f32) -> f32 {
    if v <= 1e-9 { -180.0 } else { 20.0 * v.log10() }
}

fn line(w: &Win) -> String {
    format!(
        "t={:7.1} ms  mean {:+.4}  rms {:6.1} dBFS  peak {:6.1} dBFS  |x|>=0.99: {}",
        w.t_ms,
        w.mean,
        db(w.rms),
        db(w.peak),
        w.clipped
    )
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let arg = |k: &str| {
        args.iter()
            .position(|a| a == k)
            .and_then(|i| args.get(i + 1))
            .cloned()
    };
    let ms: u64 = arg("--ms").and_then(|v| v.parse().ok()).unwrap_or(3000);
    let (tx, rx) = mpsc::channel();
    let mut src = MicSource::new(arg("--device"));
    let t0 = Instant::now();
    if let Err(e) = src.start(tx) {
        println!("mic error: {e}");
        std::process::exit(1);
    }
    println!(
        "opened in {} ms: {}",
        t0.elapsed().as_millis(),
        src.describe()
    );
    let mut rate = 0u32;
    let mut first_block: Option<(u128, usize)> = None;
    let mut n: u64 = 0; // samples seen
    let mut acc: Vec<f32> = Vec::new();
    let mut wins: Vec<Win> = Vec::new();
    let mut blocks = 0usize;
    let conditioned = args.iter().any(|a| a == "--conditioned");
    let mut cond: Option<InputConditioner> = None;
    let mut raw_sat = 0usize;
    let deadline = Instant::now() + Duration::from_millis(ms);
    while Instant::now() < deadline {
        match rx.recv_timeout(Duration::from_millis(20)) {
            Ok(SourceMsg::Samples { rate: r, data }) => {
                rate = r;
                blocks += 1;
                if first_block.is_none() {
                    first_block = Some((t0.elapsed().as_millis(), data.len()));
                }
                let w = (r / 200) as usize; // 5 ms
                for v in &data {
                    if v.abs() >= 0.99 {
                        raw_sat += 1;
                    }
                }
                // --conditioned: what the app's pipeline sees after od_audio::condition.
                let data = match cond.as_mut() {
                    Some(c) => c.process(&data),
                    None if conditioned => cond.insert(InputConditioner::new(r)).process(&data),
                    None => data,
                };
                for v in data {
                    acc.push(v);
                    if acc.len() == w {
                        let mean = acc.iter().sum::<f32>() / w as f32;
                        let rms = (acc.iter().map(|x| x * x).sum::<f32>() / w as f32).sqrt();
                        let peak = acc.iter().fold(0.0f32, |m, x| m.max(x.abs()));
                        let clipped = acc.iter().filter(|x| x.abs() >= 0.99).count();
                        wins.push(Win {
                            t_ms: (n as f64) * 1000.0 / r as f64,
                            mean,
                            rms,
                            peak,
                            clipped,
                        });
                        n += w as u64;
                        acc.clear();
                    }
                }
            }
            Ok(SourceMsg::Error(e)) => println!("stream error: {e}"),
            Ok(SourceMsg::End) => break,
            Err(_) => {}
        }
    }
    let t_stop = Instant::now();
    src.stop();
    // Blocks delivered while stopping.
    let mut tail_samples = 0usize;
    let mut tail_peak = 0.0f32;
    while let Ok(m) = rx.try_recv() {
        if let SourceMsg::Samples { data, .. } = m {
            tail_samples += data.len();
            tail_peak = data.iter().fold(tail_peak, |m, x| m.max(x.abs()));
        }
    }
    println!(
        "rate {rate} Hz, {blocks} blocks, {:.0} ms of audio, stop took {} ms, {} samples after stop (peak {:.1} dBFS)",
        n as f64 * 1000.0 / rate.max(1) as f64,
        t_stop.elapsed().as_millis(),
        tail_samples,
        db(tail_peak)
    );
    if let Some((t, len)) = first_block {
        println!("first block after {t} ms, {len} samples");
    }
    println!("--- first 400 ms ---");
    for w in wins.iter().take_while(|w| w.t_ms < 400.0) {
        println!("{}", line(w));
    }
    println!("--- later windows louder than -20 dBFS or clipped ---");
    let mut shown = 0;
    for w in wins.iter().filter(|w| w.t_ms >= 400.0) {
        if (db(w.rms) > -20.0 || w.clipped > 0) && shown < 200 {
            println!("{}", line(w));
            shown += 1;
        }
    }
    println!("--- last 200 ms ---");
    let end = wins.last().map(|w| w.t_ms).unwrap_or(0.0);
    for w in wins.iter().filter(|w| w.t_ms > end - 200.0) {
        println!("{}", line(w));
    }
    let total_rms =
        (wins.iter().map(|w| w.rms * w.rms).sum::<f32>() / wins.len().max(1) as f32).sqrt();
    let body: Vec<&Win> = wins.iter().filter(|w| w.t_ms >= 400.0).collect();
    let body_rms =
        (body.iter().map(|w| w.rms * w.rms).sum::<f32>() / body.len().max(1) as f32).sqrt();
    let body_mean = body.iter().map(|w| w.mean).sum::<f32>() / body.len().max(1) as f32;
    println!(
        "summary: whole rms {:.1} dBFS, after 400 ms rms {:.1} dBFS, dc after 400 ms {:+.5}",
        db(total_rms),
        db(body_rms),
        body_mean
    );
    println!(
        "raw input: {:.0} ms at full scale (|x| >= 0.99){}",
        raw_sat as f64 * 1000.0 / rate.max(1) as f64,
        match &cond {
            Some(c) => format!(
                "; conditioned: {} ms muted, peak {:.1} dBFS",
                c.muted_ms(),
                db(wins.iter().fold(0.0f32, |m, w| m.max(w.peak)))
            ),
            None => String::new(),
        }
    );
}
