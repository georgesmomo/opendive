//! cargo run -p od-audio --example mic_check [-- --ms 2000] [--device <id>] [--beep]
//!
//! Opens the default (or given) input device for `--ms` milliseconds, keeps nothing, and prints
//! continuity (blocks, longest gap) and level (DC-free RMS, raw RMS, peak, DC offset, meter values).
//! `--beep` then plays a 0.4 s tone at -20 dBFS on the default output and waits for the idle event.
use od_audio::{Audio, AudioConfig, AudioEvent};
use std::sync::{Arc, mpsc};
use std::time::Duration;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let arg = |k: &str| {
        args.iter()
            .position(|a| a == k)
            .and_then(|i| args.get(i + 1))
            .cloned()
    };
    let ms: u64 = arg("--ms").and_then(|v| v.parse().ok()).unwrap_or(2000);
    let device = arg("--device");
    let (tx, rx) = mpsc::channel();
    let audio = Audio::new(
        AudioConfig::new(std::env::temp_dir()),
        Arc::new(move |e| {
            let _ = tx.send(e);
        }),
    );
    let mut levels = Vec::new();
    match audio.probe_input(device, Duration::from_millis(ms), |l| levels.push(l)) {
        Ok(p) => {
            println!("device: {}", p.device);
            println!(
                "frames: {} blocks, {} samples @ {} Hz in {} ms (expected ~{}), longest gap {} ms",
                p.blocks,
                p.samples,
                p.sample_rate,
                p.duration_ms,
                p.sample_rate as u64 * p.duration_ms / 1000,
                p.max_gap_ms
            );
            println!(
                "level: rms {:.1} dBFS (DC removed), raw rms {:.1} dBFS, peak {:.1} dBFS, dc offset {:.4}",
                p.rms_dbfs, p.raw_rms_dbfs, p.peak_dbfs, p.dc_offset
            );
            println!(
                "meter: {} values, mean {:.2}, max {:.2}; series {:?}",
                p.levels,
                p.level_mean,
                p.level_max,
                levels
                    .iter()
                    .map(|l| (l * 100.0).round() / 100.0)
                    .collect::<Vec<_>>()
            );
            println!(
                "leading digital silence: {} ms, peak of the first 150 ms {:.1} dBFS",
                p.leading_silence_ms, p.open_peak_dbfs
            );
            let ok = p.samples > 0 && p.max_gap_ms < 500;
            println!("continuous: {}", if ok { "yes" } else { "NO" });
        }
        Err(e) => {
            println!("mic error: {e}");
            std::process::exit(1);
        }
    }
    if args.iter().any(|a| a == "--beep") {
        let rate = 48000u32;
        let tone: Vec<f32> = (0..rate as usize * 2 / 5)
            .map(|i| 0.1 * (2.0 * std::f32::consts::PI * 660.0 * i as f32 / rate as f32).sin())
            .collect();
        let t = std::time::Instant::now();
        match audio.play_samples(&tone, rate) {
            Ok(()) => {
                let idle = loop {
                    match rx.recv_timeout(Duration::from_secs(3)) {
                        Ok(AudioEvent::PlaybackIdle) => break true,
                        Ok(_) => continue,
                        Err(_) => break false,
                    }
                };
                println!("playback: idle={idle} after {:?}", t.elapsed());
            }
            Err(e) => println!("playback error: {e}"),
        }
        audio.close_output();
    }
}
