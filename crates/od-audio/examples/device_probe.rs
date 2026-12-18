//! cargo run -p od-audio --example device_probe
//! Lists devices, measures ~1 s of mic level (nothing kept), and proves the real output path
//! opens by playing 100 ms of digital silence.
use od_audio::{Audio, AudioConfig, AudioEvent, CaptureOptions};
use std::sync::{Arc, mpsc};
use std::time::Duration;

fn main() {
    let (tx, rx) = mpsc::channel();
    let audio = Audio::new(
        AudioConfig::new(std::env::temp_dir()),
        Arc::new(move |e| {
            let _ = tx.send(e);
        }),
    );
    let t = std::time::Instant::now();
    match audio.input_devices() {
        Ok(d) => println!(
            "inputs ({:?}): {}",
            t.elapsed(),
            d.iter()
                .map(|d| format!("{}{}", d.id, if d.default { "*" } else { "" }))
                .collect::<Vec<_>>()
                .join(", ")
        ),
        Err(e) => println!("inputs: {e}"),
    }
    match audio.output_devices() {
        Ok(d) => println!(
            "outputs: {}",
            d.iter()
                .map(|d| format!("{}{}", d.id, if d.default { "*" } else { "" }))
                .collect::<Vec<_>>()
                .join(", ")
        ),
        Err(e) => println!("outputs: {e}"),
    }
    let t = std::time::Instant::now();
    match audio.start_capture(CaptureOptions {
        vad: false,
        ..Default::default()
    }) {
        Ok(()) => {
            println!("mic opened in {:?}", t.elapsed());
            std::thread::sleep(Duration::from_millis(1000));
            audio.stop_capture();
            let levels: Vec<f32> = rx
                .try_iter()
                .filter_map(|e| {
                    if let AudioEvent::Level(l) = e {
                        Some(l)
                    } else {
                        None
                    }
                })
                .collect();
            println!(
                "mic level probe: {} events in 1 s, mean {:.2}, max {:.2}",
                levels.len(),
                levels.iter().sum::<f32>() / levels.len().max(1) as f32,
                levels.iter().cloned().fold(0.0, f32::max)
            );
        }
        Err(e) => println!("mic: {e}"),
    }
    let t = std::time::Instant::now();
    match audio.play_samples(&vec![0.0f32; 4800], 48000) {
        Ok(()) => {
            println!("output opened in {:?}", t.elapsed());
            let idle = rx.recv_timeout(Duration::from_secs(2)).map(|e| e.name());
            println!("playback finished: {idle:?} after {:?}", t.elapsed());
        }
        Err(e) => println!("output: {e}"),
    }
    audio.close_output();
}
