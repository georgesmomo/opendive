//! Voice activity detection: a per-window speech detector (Silero neural VAD through
//! sherpa-onnx, or an adaptive energy detector when the model is missing) and a segmenter that
//! turns window decisions into utterances (pre-roll, end-of-speech silence, min/max length,
//! stricter gating while the agent is speaking).

use crate::isolation::{IsoWindow, IsolationLevel, SegmentStats, StatsAcc};
use crate::pcm::{SPEECH_RATE, dbfs, rms};
use std::collections::VecDeque;
use std::path::Path;

/// Decides, window by window (16 kHz mono), whether there is speech.
pub trait SpeechDetector: Send {
    /// Window length in samples at 16 kHz.
    fn window(&self) -> usize;
    fn is_speech(&mut self, window: &[f32]) -> bool;
    fn reset(&mut self);
    fn name(&self) -> &'static str;
}

/// Silero VAD (v4/v5 ONNX) run by sherpa-onnx. ~0.1 ms per 32 ms window on one core.
pub struct SileroDetector {
    vad: sherpa_onnx::VoiceActivityDetector,
}

impl SileroDetector {
    pub fn new(model: &Path, threshold: f32) -> Option<Self> {
        let mut cfg = sherpa_onnx::VadModelConfig::default();
        cfg.silero_vad = sherpa_onnx::SileroVadModelConfig {
            model: Some(model.to_string_lossy().into_owned()),
            threshold,
            // Short internal hysteresis: the segmenter applies the user's end-of-speech silence.
            min_silence_duration: 0.1,
            min_speech_duration: 0.03,
            window_size: 512,
            max_speech_duration: 600.0,
        };
        cfg.sample_rate = SPEECH_RATE as i32;
        cfg.num_threads = 1;
        cfg.provider = Some("cpu".into());
        let vad = sherpa_onnx::VoiceActivityDetector::create(&cfg, 60.0)?;
        Some(SileroDetector { vad })
    }
}

impl SpeechDetector for SileroDetector {
    fn window(&self) -> usize {
        512
    }
    fn is_speech(&mut self, window: &[f32]) -> bool {
        self.vad.accept_waveform(window);
        let detected = self.vad.detected();
        // We only use the running decision; drop sherpa's own segments to bound memory.
        while !self.vad.is_empty() {
            self.vad.pop();
        }
        detected
    }
    fn reset(&mut self) {
        self.vad.reset();
    }
    fn name(&self) -> &'static str {
        "silero"
    }
}

/// Fallback when no neural VAD is installed: speech = energy well above an adaptive noise
/// floor. Works in quiet rooms; noisier environments should install Silero.
pub struct EnergyDetector {
    noise_db: f32,
    /// dB above the noise floor that counts as speech.
    margin_db: f32,
    /// Absolute minimum level for speech.
    min_db: f32,
    hangover: u32,
    hang_left: u32,
    initialised: bool,
    /// Levels of the last [`FLOOR_WINDOWS`] windows: their minimum is the background level even
    /// while someone talks (speech always has short pauses).
    recent: VecDeque<f32>,
}

/// ~1.5 s of 30 ms windows.
const FLOOR_WINDOWS: usize = 50;

impl Default for EnergyDetector {
    fn default() -> Self {
        EnergyDetector {
            noise_db: -60.0,
            margin_db: 12.0,
            // Was -48 dBFS: a laptop microphone at a low input volume (27 % ≈ -34 dB) delivers
            // speech around -55…-45 dBFS, which never started an utterance. The relative margin
            // above the tracked background does the real work.
            min_db: -66.0,
            hangover: 0,
            hang_left: 0,
            initialised: false,
            recent: VecDeque::with_capacity(FLOOR_WINDOWS),
        }
    }
}

impl SpeechDetector for EnergyDetector {
    fn window(&self) -> usize {
        480 // 30 ms
    }
    fn is_speech(&mut self, window: &[f32]) -> bool {
        let db = dbfs(rms(window));
        if !self.initialised {
            self.noise_db = db.max(-70.0);
            self.initialised = true;
        }
        if self.recent.len() == FLOOR_WINDOWS {
            self.recent.pop_front();
        }
        self.recent.push_back(db);
        let speech = db > self.noise_db + self.margin_db && db > self.min_db;
        // Track the floor: fast down, slow up on non-speech, and towards the recent minimum
        // otherwise. Without the last rule a floor initialised too low (the first window was
        // digital silence) or a background that got louder kept every window "speech": the
        // utterance never ended and tap-to-talk listened until its time limit.
        if db < self.noise_db {
            self.noise_db = 0.7 * self.noise_db + 0.3 * db;
        } else if !speech {
            self.noise_db = 0.995 * self.noise_db + 0.005 * db;
        }
        if self.recent.len() >= FLOOR_WINDOWS / 2 {
            let min = self.recent.iter().copied().fold(f32::INFINITY, f32::min);
            if min > self.noise_db {
                self.noise_db += 0.05 * (min - self.noise_db);
            }
        }
        self.noise_db = self.noise_db.max(-80.0);
        if speech {
            self.hang_left = self.hangover;
            true
        } else if self.hang_left > 0 {
            self.hang_left -= 1;
            true
        } else {
            false
        }
    }
    fn reset(&mut self) {
        *self = EnergyDetector::default();
    }
    fn name(&self) -> &'static str {
        "energy"
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct VadConfig {
    /// Silence that ends an utterance (`VoiceSettings.endOfSpeechMs`).
    pub end_of_speech_ms: u32,
    /// Audio kept before the detected start so the first syllable is not cut.
    pub pre_roll_ms: u32,
    /// Trailing silence kept after the last speech window.
    pub post_roll_ms: u32,
    /// Speech must last this long before `SpeechStart` fires (shorter blips are ignored).
    pub min_speech_ms: u32,
    /// Utterances are force-cut at this length (a new one starts if speech continues).
    pub max_speech_ms: u32,
    /// While the agent is speaking a window only counts as speech above this level (dBFS)
    /// and `min_speech_ms` is doubled: crude protection against the agent hearing itself.
    pub playback_min_dbfs: f32,
    /// Voice isolation (RNNoise + near-voice gate, see `isolation.rs`). The library default is
    /// `Off` (plain detector, as before); the app always passes the user's setting (default
    /// `Standard`).
    pub isolation: IsolationLevel,
    /// With the isolation on: utterances carry the denoised audio instead of the conditioned one.
    pub send_denoised: bool,
}

impl Default for VadConfig {
    fn default() -> Self {
        VadConfig {
            end_of_speech_ms: 700,
            pre_roll_ms: 300,
            post_roll_ms: 200,
            min_speech_ms: 120,
            max_speech_ms: 30_000,
            playback_min_dbfs: -32.0,
            isolation: IsolationLevel::Off,
            send_denoised: false,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum VadEvent {
    Start,
    /// Statistics of the utterance that ends right after (isolation on only).
    Stats(SegmentStats),
    /// Complete utterance, 16 kHz mono.
    End(Vec<f32>),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum State {
    Idle,
    /// Speech seen but not confirmed yet.
    Candidate,
    Speaking,
}

/// Window decisions → utterances.
pub struct Segmenter {
    detector: Box<dyn SpeechDetector>,
    cfg: VadConfig,
    state: State,
    pending: Vec<f32>,
    pre: VecDeque<f32>,
    current: Vec<f32>,
    speech_ms: u32,
    silence_ms: u32,
    /// Index in `current` right after the last speech window.
    last_speech_end: usize,
    /// Isolation mode (`push_windows`): the denoised twin of `pre` / `current` (same lengths).
    pre_clean: VecDeque<f32>,
    current_clean: Vec<f32>,
    stats: StatsAcc,
    /// The last input came through `push_windows`.
    iso_mode: bool,
}

/// Trailing audio kept after the last near-speech window with the isolation on.
pub const ISO_POST_ROLL_MS: u32 = 550;

const fn ms_to_samples(ms: u32) -> usize {
    (ms as usize * SPEECH_RATE as usize) / 1000
}

impl Segmenter {
    pub fn new(detector: Box<dyn SpeechDetector>, cfg: VadConfig) -> Self {
        Segmenter {
            detector,
            cfg,
            state: State::Idle,
            pending: Vec::new(),
            pre: VecDeque::new(),
            current: Vec::new(),
            speech_ms: 0,
            silence_ms: 0,
            last_speech_end: 0,
            pre_clean: VecDeque::new(),
            current_clean: Vec::new(),
            stats: StatsAcc::default(),
            iso_mode: false,
        }
    }

    pub fn detector_name(&self) -> &'static str {
        self.detector.name()
    }

    pub fn config(&self) -> &VadConfig {
        &self.cfg
    }

    pub fn set_config(&mut self, cfg: VadConfig) {
        self.cfg = cfg;
    }

    pub fn in_speech(&self) -> bool {
        self.state == State::Speaking
    }

    pub fn reset(&mut self) {
        self.detector.reset();
        self.state = State::Idle;
        self.pending.clear();
        self.pre.clear();
        self.current.clear();
        self.pre_clean.clear();
        self.current_clean.clear();
        self.stats = StatsAcc::default();
        self.speech_ms = 0;
        self.silence_ms = 0;
    }

    /// Isolation mode: feeds decided windows (see [`crate::isolation::Isolator`]) instead of raw
    /// samples; the window decision replaces the detector's.
    pub fn push_windows(&mut self, windows: &[IsoWindow], playing: bool) -> Vec<VadEvent> {
        let mut events = Vec::new();
        if !self.iso_mode {
            // switching from the plain detector: start clean (no half utterance across modes)
            self.reset();
            self.iso_mode = true;
        }
        for w in windows {
            let win_ms = (w.light.len() as u32 * 1000) / SPEECH_RATE;
            let mut speech = w.speech;
            if playing && speech && w.level_db < self.cfg.playback_min_dbfs {
                speech = false;
            }
            self.step(&w.light, Some(w), speech, win_ms, playing, &mut events);
        }
        events
    }

    /// Feeds 16 kHz mono samples. `playing` = the agent's voice is currently being played.
    pub fn push(&mut self, samples: &[f32], playing: bool) -> Vec<VadEvent> {
        if self.iso_mode {
            self.reset();
            self.iso_mode = false;
        }
        let mut events = Vec::new();
        self.pending.extend_from_slice(samples);
        let w = self.detector.window();
        let win_ms = (w as u32 * 1000) / SPEECH_RATE;
        let mut offset = 0;
        while self.pending.len() - offset >= w {
            let window: Vec<f32> = self.pending[offset..offset + w].to_vec();
            offset += w;
            let mut speech = self.detector.is_speech(&window);
            if playing && speech && dbfs(rms(&window)) < self.cfg.playback_min_dbfs {
                speech = false;
            }
            self.step(&window, None, speech, win_ms, playing, &mut events);
        }
        self.pending.drain(..offset);
        events
    }

    fn step(
        &mut self,
        window: &[f32],
        iso: Option<&IsoWindow>,
        speech: bool,
        win_ms: u32,
        playing: bool,
        events: &mut Vec<VadEvent>,
    ) {
        let min_speech = if playing {
            self.cfg.min_speech_ms * 2
        } else {
            self.cfg.min_speech_ms
        };
        match self.state {
            State::Idle => {
                if speech {
                    self.state = State::Candidate;
                    self.current.clear();
                    self.current.extend(self.pre.drain(..));
                    self.current.extend_from_slice(window);
                    if let Some(w) = iso {
                        self.current_clean.clear();
                        self.current_clean.extend(self.pre_clean.drain(..));
                        self.current_clean.extend_from_slice(&w.clean);
                        self.stats = StatsAcc::default();
                        self.stats.push(w, true);
                    }
                    self.last_speech_end = self.current.len();
                    self.speech_ms = win_ms;
                    self.silence_ms = 0;
                    if self.speech_ms >= min_speech {
                        self.state = State::Speaking;
                        events.push(VadEvent::Start);
                    }
                } else {
                    let max = ms_to_samples(self.cfg.pre_roll_ms);
                    self.pre.extend(window.iter().copied());
                    while self.pre.len() > max {
                        self.pre.pop_front();
                    }
                    if let Some(w) = iso {
                        self.pre_clean.extend(w.clean.iter().copied());
                        while self.pre_clean.len() > max {
                            self.pre_clean.pop_front();
                        }
                    }
                }
            }
            State::Candidate => {
                self.current.extend_from_slice(window);
                if let Some(w) = iso {
                    self.current_clean.extend_from_slice(&w.clean);
                    self.stats.push(w, speech);
                }
                if speech {
                    self.speech_ms += win_ms;
                    self.silence_ms = 0;
                    self.last_speech_end = self.current.len();
                    if self.speech_ms >= min_speech {
                        self.state = State::Speaking;
                        events.push(VadEvent::Start);
                    }
                } else {
                    self.silence_ms += win_ms;
                    // A blip followed by silence: forget it, keep the tail as pre-roll.
                    if self.silence_ms >= 200 {
                        self.state = State::Idle;
                        let max = ms_to_samples(self.cfg.pre_roll_ms);
                        let start = self.current.len().saturating_sub(max);
                        self.pre = self.current[start..].iter().copied().collect();
                        self.current.clear();
                        if iso.is_some() {
                            let start = self.current_clean.len().saturating_sub(max);
                            self.pre_clean = self.current_clean[start..].iter().copied().collect();
                            self.current_clean.clear();
                        }
                    }
                }
            }
            State::Speaking => {
                self.current.extend_from_slice(window);
                if let Some(w) = iso {
                    self.current_clean.extend_from_slice(&w.clean);
                    self.stats.push(w, speech);
                }
                if speech {
                    self.silence_ms = 0;
                    self.speech_ms += win_ms;
                    self.last_speech_end = self.current.len();
                } else {
                    self.silence_ms += win_ms;
                }
                if self.silence_ms >= self.cfg.end_of_speech_ms {
                    self.finish(events);
                } else if self.current.len() >= ms_to_samples(self.cfg.max_speech_ms) {
                    let still_speaking = speech;
                    self.finish(events);
                    if still_speaking {
                        // Continue as a new utterance right away.
                        self.state = State::Speaking;
                        self.speech_ms = min_speech;
                        self.last_speech_end = 0;
                        events.push(VadEvent::Start);
                    }
                }
            }
        }
    }

    fn finish(&mut self, events: &mut Vec<VadEvent>) {
        // The isolation only counts clear near-voice windows as speech: the soft end of a sentence
        // ("… à Lyon") often is not one. Keep more of what follows the last speech window.
        let post = if self.iso_mode {
            self.cfg.post_roll_ms.max(ISO_POST_ROLL_MS)
        } else {
            self.cfg.post_roll_ms
        };
        let end = (self.last_speech_end + ms_to_samples(post)).min(self.current.len());
        let mut utt: Vec<f32> = self.current.drain(..).collect();
        // Keep the dropped trailing silence as pre-roll of the next utterance.
        let tail: Vec<f32> = utt.split_off(end);
        let max = ms_to_samples(self.cfg.pre_roll_ms);
        self.pre = tail[tail.len().saturating_sub(max)..]
            .iter()
            .copied()
            .collect();
        if self.iso_mode {
            let mut clean: Vec<f32> = self.current_clean.drain(..).collect();
            let ctail = clean.split_off(end.min(clean.len()));
            self.pre_clean = ctail[ctail.len().saturating_sub(max)..]
                .iter()
                .copied()
                .collect();
            let denoised = self.cfg.send_denoised;
            events.push(VadEvent::Stats(
                self.stats.finish(self.cfg.isolation, denoised),
            ));
            self.stats = StatsAcc::default();
            if denoised {
                utt = clean;
            }
        }
        events.push(VadEvent::End(utt));
        self.state = State::Idle;
        self.speech_ms = 0;
        self.silence_ms = 0;
        self.last_speech_end = 0;
    }

    /// End of stream: closes an utterance in progress.
    pub fn flush(&mut self) -> Vec<VadEvent> {
        let mut events = Vec::new();
        if self.state == State::Speaking {
            self.finish(&mut events);
        }
        self.state = State::Idle;
        self.pending.clear();
        events
    }
}

/// Picks Silero when the model file exists, else the energy detector.
pub fn make_detector(silero_model: Option<&Path>) -> Box<dyn SpeechDetector> {
    if let Some(p) = silero_model {
        if p.is_file() {
            if let Some(d) = SileroDetector::new(p, 0.5) {
                return Box::new(d);
            }
            log::warn!(
                "od-audio: could not load Silero VAD from {}, using the energy VAD",
                p.display()
            );
        }
    }
    Box::new(EnergyDetector::default())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Synthetic "speech": a harmonic buzz with syllable-like amplitude modulation.
    pub(crate) fn fake_speech(ms: u32, amp: f32) -> Vec<f32> {
        let n = ms_to_samples(ms);
        (0..n)
            .map(|i| {
                let t = i as f32 / SPEECH_RATE as f32;
                let env = 0.6 + 0.4 * (2.0 * std::f32::consts::PI * 4.0 * t).sin().abs();
                let f0 = 140.0;
                let s: f32 = (1..6)
                    .map(|h| (2.0 * std::f32::consts::PI * f0 * h as f32 * t).sin() / h as f32)
                    .sum();
                amp * env * s * 0.5
            })
            .collect()
    }

    fn noise(ms: u32, amp: f32, seed: &mut u32) -> Vec<f32> {
        (0..ms_to_samples(ms))
            .map(|_| {
                *seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                amp * ((*seed >> 8) as f32 / (1u32 << 24) as f32 * 2.0 - 1.0)
            })
            .collect()
    }

    fn run(seg: &mut Segmenter, audio: &[f32], playing: bool) -> Vec<VadEvent> {
        let mut ev = Vec::new();
        for block in audio.chunks(160) {
            ev.extend(seg.push(block, playing));
        }
        ev
    }

    fn energy_segmenter(cfg: VadConfig) -> Segmenter {
        Segmenter::new(Box::new(EnergyDetector::default()), cfg)
    }

    #[test]
    fn energy_vad_cuts_two_utterances_with_pre_roll() {
        let mut seed = 1;
        let mut audio = noise(500, 0.001, &mut seed);
        audio.extend(fake_speech(800, 0.3));
        audio.extend(noise(1000, 0.001, &mut seed));
        audio.extend(fake_speech(1200, 0.3));
        audio.extend(noise(1000, 0.001, &mut seed));
        let mut seg = energy_segmenter(VadConfig::default());
        let ev = run(&mut seg, &audio, false);
        let kinds: Vec<&str> = ev
            .iter()
            .map(|e| {
                if matches!(e, VadEvent::Start) {
                    "S"
                } else {
                    "E"
                }
            })
            .collect();
        assert_eq!(kinds, ["S", "E", "S", "E"]);
        let lens: Vec<usize> = ev
            .iter()
            .filter_map(|e| {
                if let VadEvent::End(s) = e {
                    Some(s.len())
                } else {
                    None
                }
            })
            .collect();
        // speech + up to 300 ms pre-roll + 200 ms post-roll (+ detector hangover)
        let ms = |n: usize| n as u32 * 1000 / SPEECH_RATE;
        assert!(
            ms(lens[0]) >= 1000 && ms(lens[0]) <= 1450,
            "first {} ms",
            ms(lens[0])
        );
        assert!(
            ms(lens[1]) >= 1400 && ms(lens[1]) <= 1850,
            "second {} ms",
            ms(lens[1])
        );
    }

    #[test]
    fn quiet_microphone_speech_is_detected() {
        // Laptop mic at a low input volume: speech ≈ -55 dBFS over a -75 dBFS background.
        let mut seed = 11;
        let mut audio = noise(600, 0.0003, &mut seed);
        audio.extend(fake_speech(900, 0.003));
        audio.extend(noise(1200, 0.0003, &mut seed));
        let mut seg = energy_segmenter(VadConfig::default());
        let ev = run(&mut seg, &audio, false);
        assert!(
            matches!(ev.first(), Some(VadEvent::Start)),
            "{} events",
            ev.len()
        );
        assert!(matches!(ev.last(), Some(VadEvent::End(_))));
    }

    #[test]
    fn utterance_ends_when_the_background_gets_louder() {
        // Digital silence first (floor initialised at -70), then a steady -36 dBFS background
        // (fan, the user's measured ambient) with one sentence: the detector must learn the new
        // background and close the utterance instead of staying "in speech" forever.
        let mut seed = 5;
        let mut audio = vec![0.0; ms_to_samples(300)];
        audio.extend(noise(1500, 0.027, &mut seed));
        audio.extend(fake_speech(1000, 0.3));
        audio.extend(noise(3000, 0.027, &mut seed));
        let mut seg = energy_segmenter(VadConfig::default());
        let ev = run(&mut seg, &audio, false);
        assert!(
            ev.iter().any(|e| matches!(e, VadEvent::End(_))),
            "no end of utterance: {} events",
            ev.len()
        );
        assert!(!seg.in_speech(), "still in speech at the end");
    }

    #[test]
    fn short_blips_are_ignored_and_end_of_speech_is_configurable() {
        let mut seed = 7;
        let mut audio = noise(400, 0.001, &mut seed);
        audio.extend(fake_speech(30, 0.3)); // click
        audio.extend(noise(600, 0.001, &mut seed));
        let mut seg = energy_segmenter(VadConfig {
            min_speech_ms: 150,
            ..Default::default()
        });
        assert!(run(&mut seg, &audio, false).is_empty());

        // Pause of 500 ms inside a sentence: one utterance with eos=700, two with eos=300.
        let mut s = noise(300, 0.001, &mut seed);
        s.extend(fake_speech(600, 0.3));
        s.extend(noise(500, 0.001, &mut seed));
        s.extend(fake_speech(600, 0.3));
        s.extend(noise(1200, 0.001, &mut seed));
        let ends = |eos| {
            let mut seg = energy_segmenter(VadConfig {
                end_of_speech_ms: eos,
                ..Default::default()
            });
            run(&mut seg, &s, false)
                .iter()
                .filter(|e| matches!(e, VadEvent::End(_)))
                .count()
        };
        assert_eq!(ends(700), 1);
        assert_eq!(ends(300), 2);
    }

    #[test]
    fn max_length_force_cuts_and_flush_closes() {
        let mut seed = 3;
        let mut audio = noise(300, 0.001, &mut seed);
        audio.extend(fake_speech(2500, 0.3));
        let mut seg = energy_segmenter(VadConfig {
            max_speech_ms: 1000,
            ..Default::default()
        });
        let mut ev = run(&mut seg, &audio, false);
        ev.extend(seg.flush());
        let ends: Vec<usize> = ev
            .iter()
            .filter_map(|e| {
                if let VadEvent::End(s) = e {
                    Some(s.len())
                } else {
                    None
                }
            })
            .collect();
        assert!(ends.len() >= 3, "{ends:?}");
        assert!(ends.iter().all(|&n| n <= ms_to_samples(1000) + 512));
        let starts = ev.iter().filter(|e| matches!(e, VadEvent::Start)).count();
        assert_eq!(starts, ends.len());
    }

    fn iso_win(speech: bool, v: f32) -> IsoWindow {
        IsoWindow {
            light: vec![v; 480],
            clean: vec![v * 0.5; 480],
            prob: if speech { 0.9 } else { 0.1 },
            speech,
            level_db: dbfs(v),
            clean_db: dbfs(v * 0.5),
            floor_db: -50.0,
            clean_floor_db: -60.0,
            hf_db: -10.0,
            far: false,
        }
    }

    fn iso_run(cfg: VadConfig, playing: bool) -> Vec<VadEvent> {
        let mut w: Vec<IsoWindow> = (0..20).map(|_| iso_win(false, 0.001)).collect();
        w.extend((0..30).map(|_| iso_win(true, 0.1)));
        w.extend((0..40).map(|_| iso_win(false, 0.001)));
        let mut seg = energy_segmenter(cfg);
        let mut ev = Vec::new();
        for c in w.chunks(7) {
            ev.extend(seg.push_windows(c, playing));
        }
        ev
    }

    #[test]
    fn isolation_windows_cut_one_utterance_with_stats() {
        let cfg = VadConfig {
            isolation: IsolationLevel::Standard,
            ..Default::default()
        };
        let ev = iso_run(cfg.clone(), false);
        assert_eq!(
            ev.len(),
            3,
            "{:?}",
            ev.iter().map(std::mem::discriminant).collect::<Vec<_>>()
        );
        assert!(matches!(ev[0], VadEvent::Start));
        let VadEvent::Stats(s) = &ev[1] else {
            panic!("no stats")
        };
        assert_eq!(s.voiced_ms, 900);
        assert_eq!(s.isolation, IsolationLevel::Standard);
        assert!(!s.denoised);
        assert!((s.voice_dbfs - -20.0).abs() < 0.2, "{s:?}");
        assert!((s.snr_db - (dbfs(0.05) + 60.0)).abs() < 0.2, "{s:?}");
        let VadEvent::End(a) = &ev[2] else {
            panic!("no end")
        };
        // 300 ms pre-roll + 900 ms speech + the longer post-roll of the isolation mode
        assert_eq!(a.len(), ms_to_samples(1200 + ISO_POST_ROLL_MS));
        assert!(a.iter().any(|&x| x == 0.1));

        // denoised audio sent instead, same timing
        let ev = iso_run(
            VadConfig {
                send_denoised: true,
                ..cfg.clone()
            },
            false,
        );
        let VadEvent::End(a) = &ev[2] else {
            panic!("no end")
        };
        assert_eq!(a.len(), ms_to_samples(1200 + ISO_POST_ROLL_MS));
        assert!(a.iter().all(|&x| x <= 0.05 + 1e-6));

        // while the answer plays, a window must also be loud (-20 dBFS passes, -60 would not)
        assert_eq!(iso_run(cfg, true).len(), 3);
    }

    #[test]
    fn switching_between_plain_and_isolated_input_starts_clean() {
        let mut seg = energy_segmenter(VadConfig::default());
        let mut seed = 1;
        let mut audio = noise(300, 0.001, &mut seed);
        audio.extend(fake_speech(400, 0.3));
        let _ = run(&mut seg, &audio, false); // in an utterance now
        let ev = seg.push_windows(&[iso_win(false, 0.001)], false);
        assert!(ev.is_empty());
        assert!(!seg.in_speech());
    }

    #[test]
    fn quiet_echo_is_gated_while_playing() {
        let mut seed = 5;
        let mut audio = noise(400, 0.001, &mut seed);
        audio.extend(fake_speech(1000, 0.01)); // ~ -45 dBFS: speaker bleed
        audio.extend(noise(1000, 0.001, &mut seed));
        let mut seg = energy_segmenter(VadConfig::default());
        assert!(run(&mut seg, &audio, true).is_empty());
        let mut seg = energy_segmenter(VadConfig::default());
        assert_eq!(run(&mut seg, &audio, false).len(), 2);
        // Loud, close speech still barges in.
        let mut loud = noise(400, 0.001, &mut seed);
        loud.extend(fake_speech(800, 0.4));
        loud.extend(noise(1000, 0.001, &mut seed));
        let mut seg = energy_segmenter(VadConfig::default());
        assert_eq!(run(&mut seg, &loud, true).len(), 2);
    }
}
