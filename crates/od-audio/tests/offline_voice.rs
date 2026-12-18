//! Offline voice stack with real models (downloaded into `$OPENDIVE_MODELS_DIR` or
//! `~/.cache/opendive/models`, e.g. `cargo run -p od-audio --release --example models --
//! download silero-vad whisper-base supertonic-3`). Ignored by default; run with
//! `cargo test -p od-audio --release --test offline_voice -- --ignored --nocapture --test-threads 1`.

use od_audio::capture::BufferSource;
use od_audio::vad::{Segmenter, VadConfig, VadEvent, make_detector};
use od_audio::{
    Audio, AudioConfig, AudioEvent, CaptureOptions, SynthesizeOptions, TranscribeOptions, pcm,
};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};

fn models_dir() -> PathBuf {
    std::env::var_os("OPENDIVE_MODELS_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(std::env::var_os("HOME").unwrap()).join(".cache/opendive/models")
        })
}

fn audio() -> (Audio, mpsc::Receiver<AudioEvent>) {
    let (tx, rx) = mpsc::channel();
    let tx = Mutex::new(tx);
    let a = Audio::new(
        AudioConfig::new(models_dir()),
        Arc::new(move |e| {
            let _ = tx.lock().unwrap().send(e);
        }),
    );
    for id in ["silero-vad", "whisper-base", "supertonic-3"] {
        assert!(
            a.models().is_installed(id),
            "model {id} missing: run the `models download` example first"
        );
    }
    (a, rx)
}

/// Lower-case, no accents/punctuation, single spaces.
fn norm(s: &str) -> String {
    let map = |c: char| match c {
        'à' | 'â' | 'ä' => 'a',
        'é' | 'è' | 'ê' | 'ë' => 'e',
        'î' | 'ï' => 'i',
        'ô' | 'ö' => 'o',
        'ù' | 'û' | 'ü' => 'u',
        'ç' => 'c',
        c if c.is_alphanumeric() => c,
        _ => ' ',
    };
    s.to_lowercase()
        .chars()
        .map(map)
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn word_error_rate(reference: &str, hyp: &str) -> f32 {
    let r: Vec<&str> = reference.split(' ').collect();
    let h: Vec<&str> = hyp.split(' ').collect();
    let mut d = vec![vec![0usize; h.len() + 1]; r.len() + 1];
    for i in 0..=r.len() {
        d[i][0] = i;
    }
    for j in 0..=h.len() {
        d[0][j] = j;
    }
    for i in 1..=r.len() {
        for j in 1..=h.len() {
            let c = if r[i - 1] == h[j - 1] { 0 } else { 1 };
            d[i][j] = (d[i - 1][j] + 1)
                .min(d[i][j - 1] + 1)
                .min(d[i - 1][j - 1] + c);
        }
    }
    d[r.len()][h.len()] as f32 / r.len() as f32
}

/// The key proof: TTS → file source → VAD → STT, English and French.
#[test]
#[ignore]
fn round_trip_tts_vad_stt_english_and_french() {
    let (audio, rx) = audio();
    let cases = [
        (
            "en",
            "Please open the browser and search for the weather in Paris.",
        ),
        (
            "fr",
            "Bonjour, peux-tu ouvrir le navigateur et chercher la météo de demain ?",
        ),
    ];
    for (lang, text) in cases {
        let t = Instant::now();
        let (speech, rate) = audio
            .synthesize_samples(
                text,
                &SynthesizeOptions {
                    language: Some(lang.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        let synth = t.elapsed();
        let dur = speech.len() as f32 / rate as f32;
        // Feed it as a microphone would: 44.1 kHz stream with silence and a little noise.
        let mut seed = 42u32;
        let mut input: Vec<f32> = speech.clone();
        for s in input.iter_mut() {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            *s += 0.002 * ((seed >> 8) as f32 / (1u32 << 24) as f32 - 0.5);
        }
        let src_input = input.clone();
        audio.set_source_factory(Box::new(move |_| {
            Ok(Box::new(BufferSource::from_samples(
                src_input.clone(),
                rate,
            )))
        }));
        audio
            .start_capture(CaptureOptions {
                vad: true,
                ..Default::default()
            })
            .unwrap();
        let t = Instant::now();
        let mut segs = Vec::new();
        let mut starts = 0;
        while t.elapsed() < Duration::from_secs(30) {
            match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(AudioEvent::SpeechStart) => starts += 1,
                Ok(AudioEvent::SpeechEnd(s)) => {
                    segs.push(s);
                    break;
                }
                _ => {}
            }
        }
        audio.stop_capture();
        assert_eq!(starts, 1, "{lang}: one speech start");
        assert_eq!(segs.len(), 1, "{lang}: one utterance");
        let seg = &segs[0];
        let t = Instant::now();
        let r = audio
            .local_transcribe(
                &seg.audio,
                &TranscribeOptions {
                    language: None,
                    model: None,
                },
            )
            .unwrap();
        let stt = t.elapsed();
        let wer = word_error_rate(&norm(text), &norm(&r.text));
        println!(
            "[{lang}] TTS {dur:.2}s audio in {:.2}s (RTF {:.2}, incl. load) | VAD segment {} ms | STT {:.2}s (RTF {:.2}, incl. load) | detected {:?}\n      said: {text}\n     heard: {}\n       WER: {:.0}%",
            synth.as_secs_f32(),
            synth.as_secs_f32() / dur,
            seg.duration_ms,
            stt.as_secs_f32(),
            stt.as_secs_f32() / (seg.duration_ms as f32 / 1000.0),
            r.language,
            r.text,
            wer * 100.0
        );
        // The TTS output has ~0.3 s of silence at each end that the VAD trims.
        assert!(
            seg.duration_ms as f32 >= dur * 1000.0 * 0.7,
            "{lang}: VAD cut the utterance short"
        );
        assert_eq!(
            r.language.as_deref(),
            Some(lang),
            "{lang}: language detection"
        );
        assert!(
            wer <= 0.2,
            "{lang}: transcript too far from the text ({:.0}% WER)",
            wer * 100.0
        );
    }
}

/// Silero VAD on real (synthesised) speech with pauses and noise; compared with the energy VAD.
#[test]
#[ignore]
fn vad_segments_real_speech() {
    let (audio, _rx) = audio();
    let sentences = [
        "Open the terminal.",
        "Ensuite, ferme toutes les fenêtres du navigateur.",
        "Thanks!",
    ];
    let mut stream = vec![0.0f32; 8000];
    for s in sentences {
        let (x, r) = audio
            .synthesize_samples(s, &SynthesizeOptions::default())
            .unwrap();
        stream.extend(pcm::resample(&x, r, 16000));
        stream.extend(vec![0.0f32; 16000]); // 1 s pause
    }
    let mut seed = 9u32;
    for s in stream.iter_mut() {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        *s += 0.003 * ((seed >> 8) as f32 / (1u32 << 24) as f32 - 0.5);
    }
    let silero = models_dir().join("silero-vad/silero_vad.onnx");
    for (name, det) in [
        ("silero", make_detector(Some(&silero))),
        ("energy", make_detector(None)),
    ] {
        assert_eq!(det.name(), name);
        let mut seg = Segmenter::new(det, VadConfig::default());
        let t = Instant::now();
        let mut ev = Vec::new();
        for b in stream.chunks(320) {
            ev.extend(seg.push(b, false));
        }
        ev.extend(seg.flush());
        let el = t.elapsed();
        let lens: Vec<u64> = ev
            .iter()
            .filter_map(|e| {
                if let VadEvent::End(s) = e {
                    Some(s.len() as u64 / 16)
                } else {
                    None
                }
            })
            .collect();
        println!(
            "{name}: {} segments {:?} ms, {:.1} ms CPU for {:.1} s audio",
            lens.len(),
            lens,
            el.as_secs_f32() * 1000.0,
            stream.len() as f32 / 16000.0
        );
        assert_eq!(lens.len(), 3, "{name}");
        assert_eq!(
            ev.iter().filter(|e| matches!(e, VadEvent::Start)).count(),
            3
        );
    }
}

/// Real-time factors of the local models on this machine (steady state, after load).
#[test]
#[ignore]
fn benchmark_real_time_factors() {
    let (audio, _rx) = audio();
    let text_en = "The quick brown fox jumps over the lazy dog, then it opens the settings window and changes the theme.";
    let text_fr = "Le rapide renard brun saute par-dessus le chien paresseux, puis il ouvre les réglages et change le thème.";
    let mut clips = Vec::new();
    for tts in ["supertonic-3"] {
        if !audio.models().is_installed(tts) {
            println!("{tts}: not installed, skipped");
            continue;
        }
        let t = Instant::now();
        let opts = |l: &str| SynthesizeOptions {
            model: Some(tts.into()),
            language: Some(l.into()),
            ..Default::default()
        };
        audio.synthesize_samples("Hi.", &opts("en")).unwrap();
        let load = t.elapsed().as_secs_f32();
        for (l, text) in [("en", text_en), ("fr", text_fr)] {
            let t = Instant::now();
            let (x, r) = audio.synthesize_samples(text, &opts(l)).unwrap();
            let el = t.elapsed().as_secs_f32();
            let dur = x.len() as f32 / r as f32;
            println!(
                "TTS {tts:13} [{l}] load {load:.2}s  {dur:.2}s audio in {el:.2}s  RTF {:.3}",
                el / dur
            );
            clips.push((l, pcm::resample(&x, r, 16000)));
        }
    }
    for stt in ["whisper-tiny", "whisper-base", "whisper-small"] {
        if !audio.models().is_installed(stt) {
            println!("{stt}: not installed, skipped");
            continue;
        }
        let t = Instant::now();
        audio
            .transcribe_samples(
                &clips[0].1[..16000],
                16000,
                &TranscribeOptions {
                    model: Some(stt.into()),
                    language: Some("en".into()),
                },
            )
            .unwrap();
        let load = t.elapsed().as_secs_f32();
        for (l, clip) in &clips {
            let t = Instant::now();
            let r = audio
                .transcribe_samples(
                    clip,
                    16000,
                    &TranscribeOptions {
                        model: Some(stt.into()),
                        language: None,
                    },
                )
                .unwrap();
            let el = t.elapsed().as_secs_f32();
            let dur = clip.len() as f32 / 16000.0;
            println!(
                "STT {stt:13} [{l}] load {load:.2}s  {dur:.2}s audio in {el:.2}s  RTF {:.3}  → {}",
                el / dur,
                r.text
            );
        }
    }
}
