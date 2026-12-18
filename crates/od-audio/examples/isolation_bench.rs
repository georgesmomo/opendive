//! cargo run -p od-audio --example isolation_bench -- <out-dir> <file.wav>... [--levels off,light,standard,strict,max]
//!
//! Offline run of the capture chain of a hands-free capture on WAV files, exactly as
//! `engine.rs::capture_loop` does it (16 kHz resampling, start-up conditioning, then either the
//! plain energy detector (`off`) or the voice isolation: RNNoise at 48 kHz + near-voice gate +
//! segmenter). For every utterance cut, writes the conditioned audio (`*-light.wav`) and, with the
//! isolation on, the denoised audio (`*-clean.wav`), and prints one JSON line per utterance (start
//! / end time in the file, duration, isolation statistics) plus one summary line per run (CPU time
//! of the isolation vs the audio duration). Used by e2e/lib/isolation-bench.ts.
use od_audio::condition::InputConditioner;
use od_audio::isolation::{Decimate3, IsolationLevel, Isolator, SegmentStats};
use od_audio::pcm::{Resampler, SPEECH_RATE, read_wav_file, write_wav_file};
use od_audio::vad::{EnergyDetector, Segmenter, VadConfig, VadEvent};
use std::path::{Path, PathBuf};
use std::time::Instant;

fn level_of(s: &str) -> IsolationLevel {
    match s {
        "off" => IsolationLevel::Off,
        "light" => IsolationLevel::Light,
        "strict" => IsolationLevel::Strict,
        "max" => IsolationLevel::Max,
        _ => IsolationLevel::Standard,
    }
}

struct Cut {
    end_ms: f64,
    audio: Vec<f32>,
    stats: Option<SegmentStats>,
}

/// One pass over `x` (mono, `rate`); `denoised` = utterances carry the denoised stream.
fn run(x: &[f32], rate: u32, level: IsolationLevel, denoised: bool) -> (Vec<Cut>, f64, f64) {
    let cfg = VadConfig {
        isolation: level,
        send_denoised: denoised,
        ..Default::default()
    };
    let mut seg = Segmenter::new(Box::new(EnergyDetector::default()), cfg.clone());
    let mut iso = Isolator::new(level);
    let mut to16 = Resampler::new(rate, SPEECH_RATE);
    let mut dec = (rate == 3 * SPEECH_RATE).then(Decimate3::new);
    let mut cond = InputConditioner::new(SPEECH_RATE);
    let block = (rate / 100) as usize * 2; // 20 ms blocks, like a PipeWire period
    let mut cuts = Vec::new();
    let mut stats: Option<SegmentStats> = None;
    let mut done = 0usize;
    let t0 = Instant::now();
    let mut handle = |evs: Vec<VadEvent>, done: usize, cuts: &mut Vec<Cut>| {
        for e in evs {
            match e {
                VadEvent::Start => {}
                VadEvent::Stats(s) => stats = Some(s),
                VadEvent::End(a) => {
                    // the utterance ended `end_of_speech - post_roll` before the event
                    let t = done as f64 * 1000.0 / rate as f64;
                    let post = if level == IsolationLevel::Off {
                        cfg.post_roll_ms
                    } else {
                        od_audio::vad::ISO_POST_ROLL_MS
                    };
                    let end_ms = t - (cfg.end_of_speech_ms as f64 - post as f64);
                    cuts.push(Cut {
                        end_ms,
                        audio: a,
                        stats: stats.take(),
                    });
                }
            }
        }
    };
    for b in x.chunks(block) {
        done += b.len();
        // same as capture_loop: the exact ÷3 decimator for 48 kHz input
        let s16 = match dec.as_mut() {
            Some(d) => {
                let mut o = Vec::new();
                d.process(b, &mut o);
                o
            }
            None => to16.process(b),
        };
        let light = cond.process(&s16);
        let evs = match iso.as_mut() {
            Some(i) => {
                let w = i.push(rate, b, &light);
                seg.push_windows(&w, false)
            }
            None => seg.push(&light, false),
        };
        handle(evs, done, &mut cuts);
    }
    handle(seg.flush(), done, &mut cuts);
    let wall = t0.elapsed().as_secs_f64() * 1000.0;
    let iso_ms = iso
        .as_ref()
        .map(|i| i.cost().0.as_secs_f64() * 1000.0)
        .unwrap_or(0.0);
    let rnn_ms = iso
        .map(|i| i.rnn_cost().as_secs_f64() * 1000.0)
        .unwrap_or(0.0);
    RNN_MS.with(|c| c.set(rnn_ms));
    (cuts, wall, iso_ms)
}

thread_local! {
    static RNN_MS: std::cell::Cell<f64> = const { std::cell::Cell::new(0.0) };
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut levels = vec!["off", "light", "standard", "strict", "max"]
        .into_iter()
        .map(String::from)
        .collect::<Vec<_>>();
    let mut files = Vec::new();
    let mut out: Option<PathBuf> = None;
    let mut i = 0;
    while i < args.len() {
        if args[i] == "--levels" {
            levels = args[i + 1].split(',').map(String::from).collect();
            i += 2;
            continue;
        }
        if out.is_none() {
            out = Some(PathBuf::from(&args[i]));
        } else {
            files.push(PathBuf::from(&args[i]));
        }
        i += 1;
    }
    let out = out.expect("usage: isolation_bench <out-dir> <file.wav>...");
    std::fs::create_dir_all(&out).expect("out dir");
    for f in &files {
        let (x, rate) = read_wav_file(f).expect("read wav");
        let name = Path::new(f)
            .file_stem()
            .unwrap()
            .to_string_lossy()
            .to_string();
        let audio_ms = x.len() as f64 * 1000.0 / rate as f64;
        for l in &levels {
            let level = level_of(l);
            let (cuts, wall, iso_ms) = run(&x, rate, level, false);
            let rnn_ms = RNN_MS.with(|c| c.get());
            let clean = if level != IsolationLevel::Off {
                Some(run(&x, rate, level, true).0)
            } else {
                None
            };
            for (k, c) in cuts.iter().enumerate() {
                let dur = c.audio.len() as f64 * 1000.0 / SPEECH_RATE as f64;
                let light = out.join(format!("{name}-{l}-{k}-light.wav"));
                write_wav_file(&light, &c.audio, SPEECH_RATE).expect("write");
                let mut clean_path = String::new();
                if let Some(cc) = clean.as_ref().and_then(|v| v.get(k)) {
                    let p = out.join(format!("{name}-{l}-{k}-clean.wav"));
                    write_wav_file(&p, &cc.audio, SPEECH_RATE).expect("write");
                    clean_path = p.to_string_lossy().to_string();
                }
                println!(
                    "{}",
                    serde_json::json!({
                        "type": "segment",
                        "file": name,
                        "level": l,
                        "index": k,
                        "startMs": (c.end_ms - dur).round(),
                        "endMs": c.end_ms.round(),
                        "durationMs": dur.round(),
                        "stats": c.stats,
                        "light": light.to_string_lossy(),
                        "clean": clean_path,
                    })
                );
            }
            println!(
                "{}",
                serde_json::json!({
                    "type": "run",
                    "file": name,
                    "level": l,
                    "audioMs": audio_ms.round(),
                    "segments": cuts.len(),
                    "wallMs": (wall * 10.0).round() / 10.0,
                    "isolationCpuMs": (iso_ms * 10.0).round() / 10.0,
                    "cpuPercentOfOneCore": ((100.0 * iso_ms / audio_ms) * 100.0).round() / 100.0,
                    "rnnoisePercentOfOneCore": ((100.0 * rnn_ms / audio_ms) * 100.0).round() / 100.0,
                })
            );
        }
    }
}
