//! `Audio` handle wiring with injected sources/sinks: no device, no model needed.

use od_audio::capture::BufferSource;
use od_audio::playback::MemorySink;
use od_audio::{Audio, AudioConfig, AudioEvent, CaptureOptions, OutputMode, PcmChunk, pcm};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};

fn fake_speech(ms: u32, amp: f32) -> Vec<f32> {
    let n = (ms as usize * 16) as usize;
    (0..n)
        .map(|i| {
            let t = i as f32 / 16000.0;
            let env = 0.6 + 0.4 * (2.0 * std::f32::consts::PI * 4.0 * t).sin().abs();
            let s: f32 = (1..6)
                .map(|h| (2.0 * std::f32::consts::PI * 140.0 * h as f32 * t).sin() / h as f32)
                .sum();
            amp * env * s * 0.5
        })
        .collect()
}

fn models_dir() -> std::path::PathBuf {
    // An empty dir: no Silero → the energy VAD fallback is exercised.
    let d = std::env::temp_dir().join(format!("od-audio-api-{}", std::process::id()));
    std::fs::create_dir_all(&d).unwrap();
    d
}

fn audio_with_events() -> (Audio, mpsc::Receiver<AudioEvent>) {
    let (tx, rx) = mpsc::channel();
    let tx = Mutex::new(tx);
    let audio = Audio::new(
        AudioConfig::new(models_dir()),
        Arc::new(move |e| {
            let _ = tx.lock().unwrap().send(e);
        }),
    );
    (audio, rx)
}

fn collect_until(
    rx: &mpsc::Receiver<AudioEvent>,
    timeout: Duration,
    mut stop: impl FnMut(&[AudioEvent]) -> bool,
) -> Vec<AudioEvent> {
    let deadline = Instant::now() + timeout;
    let mut out = Vec::new();
    while Instant::now() < deadline {
        if let Ok(e) = rx.recv_timeout(Duration::from_millis(20)) {
            out.push(e);
            if stop(&out) {
                break;
            }
        }
    }
    out
}

#[test]
fn capture_from_buffer_emits_levels_and_segments_at_requested_rate() {
    let (audio, rx) = audio_with_events();
    let mut input = vec![0.0f32; 8000];
    input.extend(fake_speech(900, 0.3));
    input.extend(vec![0.0; 16000]);
    input.extend(fake_speech(700, 0.3));
    // Feed at 48 kHz to exercise the input resampler.
    let input48 = pcm::resample(&input, 16000, 48000);
    audio.set_source_factory(Box::new(move |_| {
        Ok(Box::new(BufferSource::from_samples(input48.clone(), 48000)))
    }));
    audio
        .start_capture(CaptureOptions {
            vad: true,
            raw: Some(true),
            sample_rate: Some(16000),
            end_of_speech_ms: Some(500),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(audio.vad_config().end_of_speech_ms, 500);
    let ev = collect_until(&rx, Duration::from_secs(10), |e| {
        e.iter()
            .filter(|x| matches!(x, AudioEvent::SpeechEnd(_)))
            .count()
            == 2
    });
    audio.stop_capture();
    let names: Vec<&str> = ev
        .iter()
        .map(|e| e.name())
        .filter(|n| *n == "speech-start" || *n == "speech-end")
        .collect();
    assert_eq!(
        names,
        ["speech-start", "speech-end", "speech-start", "speech-end"]
    );
    let segs: Vec<_> = ev
        .iter()
        .filter_map(|e| {
            if let AudioEvent::SpeechEnd(s) = e {
                Some(s.clone())
            } else {
                None
            }
        })
        .collect();
    assert_eq!(segs[0].audio.sample_rate, 16000);
    assert!(
        segs[0].duration_ms >= 900 && segs[0].duration_ms < 1500,
        "{}",
        segs[0].duration_ms
    );
    let (s, _) = pcm::decode_chunk(&segs[0].audio).unwrap();
    assert_eq!(s.len() as u64, segs[0].duration_ms * 16);
    assert!(
        ev.iter()
            .any(|e| matches!(e, AudioEvent::Level(l) if *l > 0.3))
    );
    let raw = ev
        .iter()
        .filter(|e| matches!(e, AudioEvent::RawAudio(_)))
        .count();
    assert!(raw >= 20, "raw chunks {raw}");
}

#[test]
fn playback_through_memory_sink_idle_stop_and_speaking_flag() {
    let (audio, rx) = audio_with_events();
    let sink = MemorySink::clocked(48000);
    let s2 = sink.clone();
    audio.set_sink_factory(Box::new(move |_| Box::new(s2.clone())));
    // 24 kHz chunks (OpenAI/ElevenLabs rate) through the contract path.
    let tone: Vec<f32> = (0..2400).map(|i| 0.3 * (i as f32 * 0.05).sin()).collect();
    for _ in 0..3 {
        audio.play(&pcm::encode_chunk(&tone, 24000)).unwrap();
    }
    assert!(audio.is_speaking());
    let ev = collect_until(&rx, Duration::from_secs(3), |e| {
        e.iter().any(|x| *x == AudioEvent::PlaybackIdle)
    });
    assert!(ev.contains(&AudioEvent::PlaybackIdle));
    let played = sink.recorded().iter().filter(|s| s.abs() > 1e-4).count();
    assert!((played as i64 - 14400).abs() < 300, "played {played}");

    // Barge-in: long audio, stop after 100 ms → silent within one 10 ms block.
    let long = vec![0.3f32; 24000 * 5];
    audio.play(&pcm::encode_chunk(&long, 24000)).unwrap();
    std::thread::sleep(Duration::from_millis(100));
    sink.clear_recorded();
    let t = Instant::now();
    audio.stop_playback();
    let ev = collect_until(&rx, Duration::from_secs(1), |e| {
        e.iter().any(|x| *x == AudioEvent::PlaybackIdle)
    });
    assert!(ev.contains(&AudioEvent::PlaybackIdle));
    assert!(t.elapsed() < Duration::from_millis(100));
    std::thread::sleep(Duration::from_millis(60));
    let after = sink.recorded();
    let loud_after = after.iter().skip(960).filter(|s| s.abs() > 1e-4).count();
    assert_eq!(loud_after, 0, "audio continued after stop");
    std::thread::sleep(Duration::from_millis(350));
    assert!(!audio.is_speaking());
    // bad input is a clean error
    assert!(
        audio
            .play(&PcmChunk {
                sample_rate: 16000,
                data_base64: "%%%".into()
            })
            .is_err()
    );
}

#[test]
fn local_engines_report_missing_models_clearly() {
    let (audio, _rx) = audio_with_events();
    let e = audio
        .local_transcribe(&pcm::encode_chunk(&[0.0; 1600], 16000), &Default::default())
        .unwrap_err();
    assert!(e.to_string().contains("not installed"), "{e}");
    let e = audio
        .local_synthesize("hello", &Default::default())
        .unwrap_err();
    assert!(
        e.to_string().contains("whisper") || e.to_string().contains("supertonic"),
        "{e}"
    );
    assert!(audio.local_models().iter().all(|m| !m.installed));
}

#[test]
fn env_overrides() {
    // SAFETY: test-local env mutation, no other test reads these vars.
    unsafe {
        std::env::set_var(od_audio::ENV_INPUT_WAV, "/tmp/in.wav");
        std::env::set_var(od_audio::ENV_OUTPUT, "wav:/tmp/out.wav");
    }
    let c = AudioConfig::new("/x").with_env();
    assert_eq!(
        c.input_wav.as_deref(),
        Some(std::path::Path::new("/tmp/in.wav"))
    );
    assert_eq!(c.output, OutputMode::Wav("/tmp/out.wav".into()));
    unsafe {
        std::env::set_var(od_audio::ENV_OUTPUT, "null");
    }
    assert_eq!(AudioConfig::new("/x").with_env().output, OutputMode::Null);
    unsafe {
        std::env::remove_var(od_audio::ENV_INPUT_WAV);
        std::env::remove_var(od_audio::ENV_OUTPUT);
    }
}
