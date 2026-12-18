//! cargo run -p od-audio --release --example say -- "text" out.wav [--lang fr] [--voice F1] [--speed 1.0] [--model supertonic-3]
//! Writes the synthesised speech to a WAV file (never plays it).
#[path = "common/mod.rs"]
mod common;
use od_audio::{Audio, AudioConfig, SynthesizeOptions, pcm};
use std::sync::Arc;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let pos = common::positional(&args);
    let (Some(text), Some(out)) = (pos.first(), pos.get(1)) else {
        eprintln!(
            "usage: say \"text\" out.wav [--lang fr] [--voice F1] [--speed 1.0] [--model id]"
        );
        std::process::exit(2);
    };
    let audio = Audio::new(AudioConfig::new(common::models_dir()), Arc::new(|_| {}));
    let opts = SynthesizeOptions {
        voice: common::flag(&args, "--voice"),
        speed: common::flag(&args, "--speed").and_then(|s| s.parse().ok()),
        model: common::flag(&args, "--model"),
        language: common::flag(&args, "--lang"),
    };
    let t = std::time::Instant::now();
    match audio.synthesize_samples(text, &opts) {
        Ok((samples, rate)) => {
            let el = t.elapsed().as_secs_f32();
            let dur = samples.len() as f32 / rate as f32;
            pcm::write_wav_file(std::path::Path::new(out), &samples, rate).expect("write wav");
            println!(
                "{out}: {dur:.2}s @ {rate} Hz, synthesis {el:.2}s (incl. model load), RTF {:.3}",
                el / dur.max(1e-3)
            );
        }
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(1);
        }
    }
}
