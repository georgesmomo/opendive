//! cargo run -p od-audio --release --example listen -- [--wav in.wav] [--seconds 2] [--lang auto] [--eos 700]
//! Mic (or WAV) → VAD → prints speech segments and their local transcripts.
//! With the mic it stops after --seconds (default 2); nothing is recorded to disk.
#[path = "common/mod.rs"]
mod common;
use od_audio::capture::BufferSource;
use od_audio::{Audio, AudioConfig, AudioEvent, CaptureOptions, TranscribeOptions, pcm};
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let wav = common::flag(&args, "--wav");
    let secs: f32 = common::flag(&args, "--seconds")
        .and_then(|s| s.parse().ok())
        .unwrap_or(2.0);
    let (tx, rx) = mpsc::channel();
    let audio = Audio::new(
        AudioConfig::new(common::models_dir()),
        Arc::new(move |e| {
            let _ = tx.send(e);
        }),
    );
    if let Some(ms) = common::flag(&args, "--eos").and_then(|s| s.parse().ok()) {
        audio.set_end_of_speech_ms(ms);
    }
    if let Some(w) = wav.clone() {
        audio.set_source_factory(Box::new(move |_| {
            Ok(Box::new(BufferSource::from_wav(w.clone())?))
        }));
    }
    let lang = common::flag(&args, "--lang");
    audio
        .start_capture(CaptureOptions {
            vad: true,
            ..Default::default()
        })
        .expect("start capture");
    let started = Instant::now();
    let mut levels = Vec::new();
    loop {
        let timeout = if wav.is_some() {
            Duration::from_secs(30)
        } else {
            Duration::from_secs_f32(secs).saturating_sub(started.elapsed())
        };
        let Ok(e) = rx.recv_timeout(timeout.max(Duration::from_millis(1))) else {
            break;
        };
        match e {
            AudioEvent::Level(l) => levels.push(l),
            AudioEvent::SpeechStart => {
                println!("[{:6.2}s] speech start", started.elapsed().as_secs_f32())
            }
            AudioEvent::SpeechEnd(seg) => {
                let (s, r) = pcm::decode_chunk(&seg.audio).unwrap();
                let t = Instant::now();
                let tr = audio.transcribe_samples(
                    &s,
                    r,
                    &TranscribeOptions {
                        language: lang.clone(),
                        model: None,
                    },
                );
                println!(
                    "[{:6.2}s] speech end: {} ms → {:?} ({:.2}s)",
                    started.elapsed().as_secs_f32(),
                    seg.duration_ms,
                    tr.map(|t| t.text).unwrap_or_else(|e| e.to_string()),
                    t.elapsed().as_secs_f32()
                );
            }
            AudioEvent::Error(m) => eprintln!("error: {m}"),
            _ => {}
        }
        if wav.is_none() && started.elapsed().as_secs_f32() >= secs {
            break;
        }
    }
    audio.stop_capture();
    if !levels.is_empty() {
        let max = levels.iter().cloned().fold(0.0, f32::max);
        println!("{} level events, max level {:.2}", levels.len(), max);
    }
}
