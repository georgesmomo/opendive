//! cargo run -p od-audio --release --example transcribe -- in.wav [--lang fr|auto|fr,en] [--model whisper-base]
#[path = "common/mod.rs"]
mod common;
use od_audio::{Audio, AudioConfig, TranscribeOptions, pcm};
use std::sync::Arc;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let pos = common::positional(&args);
    let Some(input) = pos.first() else {
        eprintln!("usage: transcribe in.wav [--lang fr] [--model whisper-base]");
        std::process::exit(2);
    };
    let (samples, rate) = pcm::read_wav_file(std::path::Path::new(input)).expect("read wav");
    let audio = Audio::new(AudioConfig::new(common::models_dir()), Arc::new(|_| {}));
    let opts = TranscribeOptions {
        language: common::flag(&args, "--lang"),
        model: common::flag(&args, "--model"),
    };
    let model = opts
        .model
        .clone()
        .unwrap_or_else(|| audio.config().stt_model);
    let t = std::time::Instant::now();
    if let Err(e) = audio.preload(true, false) {
        eprintln!("{e}");
    }
    let load = t.elapsed().as_secs_f32();
    let t = std::time::Instant::now();
    match audio.transcribe_samples(&samples, rate, &opts) {
        Ok(r) => {
            let el = t.elapsed().as_secs_f32();
            let dur = samples.len() as f32 / rate as f32;
            println!("[{}] {}", r.language.unwrap_or_default(), r.text);
            eprintln!(
                "model {model}: load {load:.2}s, {dur:.2}s audio decoded in {el:.2}s, RTF {:.3}",
                el / dur.max(1e-3)
            );
        }
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(1);
        }
    }
}
