//! Voice isolation: neural noise suppression (RNNoise, pure-Rust port `nnnoiseless`) and a
//! near-voice gate, applied to the microphone before the VAD decides anything.
//!
//! Why: the laptop microphone of the user hears a room at -35…-41 dBFS with bursts to -20 dBFS
//! (keyboard, door, voices) and the user's voice at -21…-23 dBFS. An energy VAD cut an "utterance"
//! for every burst; in the conversation mode each one could reach the recogniser and, while a
//! task ran, become an instruction.
//!
//! Chain (per capture, nothing system-wide, nothing loaded into PipeWire):
//!
//!   input (any rate) ─► 48 kHz ─► conditioner (start-up transient, 80 Hz high-pass)
//!                     ─► RNNoise (10 ms frames: denoised audio + a voice probability)
//!                     ─► 16 kHz "clean" stream
//!   the existing 16 kHz "light" stream (conditioned only) is kept alongside: by default it is what
//!   the recogniser receives (an aggressive denoiser can hurt Whisper), the clean stream and the
//!   probability are what the detection uses.
//!
//! [`Isolator`] pairs both streams into 30 ms [`IsoWindow`]s and decides, window by window,
//! whether it is near speech: RNNoise voice probability ≥ the level's threshold, the denoised level
//! ≥ the tracked (denoised) background + a margin, and the plain level ≥ an absolute minimum. The
//! utterance-level checks (voiced duration, level relative to the user's own voice) are done on
//! the [`SegmentStats`] of each utterance, in the app.

use crate::condition::InputConditioner;
use crate::pcm::{Resampler, SPEECH_RATE, dbfs, meter_level, rms};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::time::{Duration, Instant};

pub use nnnoiseless::DenoiseState;

/// RNNoise works on 48 kHz, 10 ms frames.
pub const DENOISE_RATE: u32 = 48_000;
const FRAME: usize = DenoiseState::FRAME_SIZE;
/// Window of the decisions: 30 ms at 16 kHz (= 3 RNNoise frames).
pub const WINDOW: usize = 480;
const FRAMES_PER_WINDOW: usize = 3;
/// ~1.5 s of windows for the background (minimum) tracking.
const FLOOR_WINDOWS: usize = 50;

/// How strict the voice isolation is ("Isolation de la voix" in Settings → Voice).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum IsolationLevel {
    /// No suppression: the former energy VAD (or Silero when installed).
    Off,
    /// Permissive: quiet microphones, quiet rooms.
    Light,
    Standard,
    /// The app's default (chosen on the bench).
    #[default]
    Strict,
    /// Only a clear, close voice.
    Max,
}

/// Window-level thresholds of a level.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct IsolationParams {
    /// RNNoise voice probability a window needs (mean of its three 10 ms frames).
    pub voice_prob: f32,
    /// dB above the denoised background the denoised window must reach.
    pub snr_db: f32,
    /// Absolute level (dBFS, plain signal) below which nothing is speech.
    pub min_dbfs: f32,
    /// A window more than this many dB below the tracked near-voice level is a far voice (a TV,
    /// someone across the room): not speech, so it neither starts nor prolongs an utterance.
    pub below_near_db: f32,
    /// Near-voice level assumed before any voice was heard, and its floor (strict / max: the
    /// level measured on the user's laptop microphone, so a TV talking first is "far"); -100 = none.
    pub assumed_near_dbfs: f32,
}

impl IsolationLevel {
    pub fn params(self) -> Option<IsolationParams> {
        let p = |voice_prob, snr_db, min_dbfs, below_near_db, assumed_near_dbfs| {
            Some(IsolationParams {
                voice_prob,
                snr_db,
                min_dbfs,
                below_near_db,
                assumed_near_dbfs,
            })
        };
        match self {
            IsolationLevel::Off => None,
            // 0.3.1 (Lot V3): `below_near_db` widened (was 20 / 14 / 11 / 8) and the near-voice
            // level follows the user's typical level, not their loudest take: the same person
            // varies by 15 dB and more between takes, the old window rule cut their quiet takes
            // into pieces ("near voice 240 ms < 360 ms"). The far decision is the app's
            // (packages/core/src/voice/judge.ts); the window rule only keeps far voices from
            // starting / prolonging an utterance.
            IsolationLevel::Light => p(0.45, 6.0, -62.0, 26.0, -100.0),
            IsolationLevel::Standard => p(0.6, 9.0, -56.0, 20.0, -100.0),
            IsolationLevel::Strict => p(0.7, 12.0, -50.0, 16.0, -24.0),
            IsolationLevel::Max => p(0.8, 15.0, -44.0, 12.0, -23.0),
        }
    }
    pub fn as_str(self) -> &'static str {
        match self {
            IsolationLevel::Off => "off",
            IsolationLevel::Light => "light",
            IsolationLevel::Standard => "standard",
            IsolationLevel::Strict => "strict",
            IsolationLevel::Max => "max",
        }
    }
}

/// 48 kHz → 16 kHz by an exact factor of 3: a precomputed windowed-sinc low-pass (cut-off
/// 7.2 kHz, 63 taps) evaluated on every third sample. ~20× cheaper than the generic
/// [`Resampler`], which computes its kernel on the fly (it runs all the time in a conversation).
pub struct Decimate3 {
    taps: Vec<f32>,
    hist: Vec<f32>,
    phase: usize,
    pos: usize,
}

impl Default for Decimate3 {
    fn default() -> Self {
        Self::new()
    }
}

impl Decimate3 {
    pub fn new() -> Self {
        let n = 63usize;
        let fc = 7200.0 / 48_000.0; // normalised cut-off (cycles / sample)
        let mid = (n - 1) as f64 / 2.0;
        let mut taps: Vec<f64> = (0..n)
            .map(|i| {
                let x = i as f64 - mid;
                let sinc = if x == 0.0 {
                    2.0 * fc
                } else {
                    (2.0 * std::f64::consts::PI * fc * x).sin() / (std::f64::consts::PI * x)
                };
                let w = 0.42 - 0.5 * (2.0 * std::f64::consts::PI * i as f64 / (n - 1) as f64).cos()
                    + 0.08 * (4.0 * std::f64::consts::PI * i as f64 / (n - 1) as f64).cos();
                sinc * w
            })
            .collect();
        let sum: f64 = taps.iter().sum();
        for t in &mut taps {
            *t /= sum;
        }
        Decimate3 {
            taps: taps.into_iter().map(|t| t as f32).collect(),
            // ring buffer written twice (i and i + n): the last n samples are always contiguous
            hist: vec![0.0; 2 * n],
            phase: 0,
            pos: 0,
        }
    }

    pub fn process(&mut self, x: &[f32], out: &mut Vec<f32>) {
        let n = self.taps.len();
        for &v in x {
            self.hist[self.pos] = v;
            self.hist[self.pos + n] = v;
            self.pos = (self.pos + 1) % n;
            self.phase += 1;
            if self.phase == 3 {
                self.phase = 0;
                let w = &self.hist[self.pos..self.pos + n];
                out.push(w.iter().zip(&self.taps).map(|(a, b)| a * b).sum());
            }
        }
    }
}

/// RNNoise at 48 kHz fed from any input rate; output resampled to 16 kHz.
pub struct Denoiser {
    to48: Option<Resampler>,
    cond: InputConditioner,
    state: Box<DenoiseState<'static>>,
    buf: Vec<f32>,
    out_buf: [f32; FRAME],
    to16: Decimate3,
    /// Time spent in RNNoise alone.
    rnn: Duration,
    first: bool,
    /// Time spent in RNNoise + resampling (CPU cost, logged at the end of a capture).
    busy: Duration,
    frames: u64,
}

impl Default for Denoiser {
    fn default() -> Self {
        Self::new()
    }
}

impl Denoiser {
    pub fn new() -> Self {
        Denoiser {
            to48: None,
            cond: InputConditioner::new(DENOISE_RATE),
            state: DenoiseState::new(),
            buf: Vec::with_capacity(FRAME * 4),
            out_buf: [0.0; FRAME],
            to16: Decimate3::new(),
            rnn: Duration::ZERO,
            first: true,
            busy: Duration::ZERO,
            frames: 0,
        }
    }

    /// Feeds mono samples at `rate`; appends the denoised 16 kHz samples to `clean` and one voice
    /// probability per 10 ms frame to `probs`.
    pub fn push(&mut self, rate: u32, data: &[f32], clean: &mut Vec<f32>, probs: &mut Vec<f32>) {
        let t0 = Instant::now();
        if self.to48.as_ref().map(|r| r.from_rate()) != Some(rate) {
            self.to48 = Some(Resampler::new(rate, DENOISE_RATE));
        }
        let x48 = self.to48.as_mut().unwrap().process(data);
        let x48 = self.cond.process(&x48);
        self.buf.extend(x48.iter().map(|v| v * 32768.0));
        let mut out48 = Vec::with_capacity(self.buf.len());
        let mut off = 0;
        while self.buf.len() - off >= FRAME {
            let t1 = Instant::now();
            let p = self
                .state
                .process_frame(&mut self.out_buf, &self.buf[off..off + FRAME]);
            self.rnn += t1.elapsed();
            off += FRAME;
            self.frames += 1;
            if self.first {
                // the first frame holds fade-in artefacts
                self.first = false;
                out48.extend(std::iter::repeat_n(0.0, FRAME));
                probs.push(0.0);
                continue;
            }
            out48.extend(self.out_buf.iter().map(|v| v / 32768.0));
            probs.push(p);
        }
        self.buf.drain(..off);
        self.to16.process(&out48, clean);
        self.busy += t0.elapsed();
    }

    /// CPU time spent so far and the audio duration processed.
    pub fn cost(&self) -> (Duration, Duration) {
        (self.busy, Duration::from_millis(self.frames * 10))
    }

    /// Part of [`cost`](Self::cost) spent in RNNoise itself.
    pub fn rnn_cost(&self) -> Duration {
        self.rnn
    }
}

/// One 30 ms decision window.
#[derive(Clone, Debug, PartialEq)]
pub struct IsoWindow {
    /// Conditioned (not denoised) 16 kHz samples.
    pub light: Vec<f32>,
    /// Denoised 16 kHz samples.
    pub clean: Vec<f32>,
    /// Mean RNNoise voice probability.
    pub prob: f32,
    /// Near speech according to the level's thresholds.
    pub speech: bool,
    pub level_db: f32,
    pub clean_db: f32,
    /// Tracked background of the plain signal.
    pub floor_db: f32,
    /// Tracked background of the denoised signal.
    pub clean_floor_db: f32,
    /// Brightness of the plain window: energy of its first difference over its energy, dB (a
    /// rising spectral tilt is higher). A voice across the room reaches the microphone darker
    /// (air absorption, reverberation) than the same voice close to it.
    pub hf_db: f32,
    /// Clear voice, but taken for a far voice (quieter than the tracked near voice).
    pub far: bool,
}

/// First-difference energy over energy, dB (−100 for silence).
pub fn brightness_db(x: &[f32]) -> f32 {
    let mut e = 0.0f64;
    let mut d = 0.0f64;
    let mut prev = x.first().copied().unwrap_or(0.0);
    for &v in x {
        e += (v as f64) * (v as f64);
        let dv = (v - prev) as f64;
        d += dv * dv;
        prev = v;
    }
    if e <= 1e-12 {
        return -100.0;
    }
    (10.0 * (d.max(1e-20) / e).log10()) as f32
}

/// Running minimum-based background estimate (fast down, slow up, pulled to the recent minimum).
#[derive(Clone, Debug)]
struct Floor {
    db: f32,
    init: bool,
    recent: VecDeque<f32>,
}

impl Floor {
    fn new() -> Self {
        Floor {
            db: -60.0,
            init: false,
            recent: VecDeque::with_capacity(FLOOR_WINDOWS),
        }
    }
    fn update(&mut self, db: f32, speech: bool) {
        let db = db.max(-90.0);
        if !self.init {
            self.db = db.max(-80.0);
            self.init = true;
        }
        if self.recent.len() == FLOOR_WINDOWS {
            self.recent.pop_front();
        }
        self.recent.push_back(db);
        if db < self.db {
            self.db = 0.7 * self.db + 0.3 * db;
        } else if !speech {
            self.db = 0.99 * self.db + 0.01 * db;
        }
        if self.recent.len() >= FLOOR_WINDOWS / 2 {
            let min = self.recent.iter().copied().fold(f32::INFINITY, f32::min);
            if min > self.db {
                self.db += 0.05 * (min - self.db);
            }
        }
        self.db = self.db.max(-90.0);
    }
}

/// Denoiser + window pairing + near-voice decision.
pub struct Isolator {
    level: IsolationLevel,
    params: IsolationParams,
    denoiser: Denoiser,
    light: Vec<f32>,
    clean: Vec<f32>,
    probs: VecDeque<f32>,
    floor: Floor,
    clean_floor: Floor,
    scratch: Vec<f32>,
    /// Tracked near-voice level (dBFS), -100 = not known yet.
    near_db: f32,
}

impl Isolator {
    /// `None` for [`IsolationLevel::Off`].
    pub fn new(level: IsolationLevel) -> Option<Self> {
        let params = level.params()?;
        Some(Isolator {
            level,
            params,
            denoiser: Denoiser::new(),
            light: Vec::new(),
            clean: Vec::new(),
            probs: VecDeque::new(),
            floor: Floor::new(),
            clean_floor: Floor::new(),
            scratch: Vec::new(),
            near_db: params.assumed_near_dbfs,
        })
    }

    pub fn level(&self) -> IsolationLevel {
        self.level
    }

    /// Live change of the strictness (Off is handled by the caller: drop the isolator).
    pub fn set_level(&mut self, level: IsolationLevel) {
        if let Some(p) = level.params() {
            self.level = level;
            self.params = p;
            self.near_db = self.near_db.max(p.assumed_near_dbfs);
        }
    }

    pub fn cost(&self) -> (Duration, Duration) {
        self.denoiser.cost()
    }

    pub fn rnn_cost(&self) -> Duration {
        self.denoiser.rnn_cost()
    }

    /// `raw` = the source block (mono, `rate`), `light16` = the same block resampled to 16 kHz and
    /// conditioned (what the meter and the raw frames already use). Returns the complete windows.
    pub fn push(&mut self, rate: u32, raw: &[f32], light16: &[f32]) -> Vec<IsoWindow> {
        self.light.extend_from_slice(light16);
        let mut probs = std::mem::take(&mut self.scratch);
        probs.clear();
        self.denoiser.push(rate, raw, &mut self.clean, &mut probs);
        self.probs.extend(probs.iter().copied());
        self.scratch = probs;
        // The clean stream lags the light one (48 kHz resampling + RNNoise framing, ≈ 10–20 ms):
        // keep them paired; drop the excess if they ever drift by more than ~0.5 s.
        let max_lead = WINDOW * 16;
        if self.light.len() > self.clean.len() + max_lead {
            let d = self.light.len() - self.clean.len() - WINDOW;
            self.light.drain(..d);
        }
        if self.clean.len() > self.light.len() + max_lead {
            let d = self.clean.len() - self.light.len() - WINDOW;
            self.clean.drain(..d);
            let f = (d / 160).min(self.probs.len());
            self.probs.drain(..f);
        }
        let mut out = Vec::new();
        while self.light.len() >= WINDOW
            && self.clean.len() >= WINDOW
            && self.probs.len() >= FRAMES_PER_WINDOW
        {
            let light: Vec<f32> = self.light.drain(..WINDOW).collect();
            let clean: Vec<f32> = self.clean.drain(..WINDOW).collect();
            let prob =
                self.probs.drain(..FRAMES_PER_WINDOW).sum::<f32>() / FRAMES_PER_WINDOW as f32;
            out.push(self.decide(light, clean, prob));
        }
        out
    }

    fn decide(&mut self, light: Vec<f32>, clean: Vec<f32>, prob: f32) -> IsoWindow {
        let level_db = dbfs(rms(&light));
        let clean_db = dbfs(rms(&clean));
        let p = self.params;
        let voice = prob >= p.voice_prob
            && clean_db >= self.clean_floor.db + p.snr_db
            && level_db >= p.min_dbfs;
        // Near-voice level: the typical level of the clear voice heard lately. Rises slowly
        // towards louder speech (≈ 0.6 s of it for two thirds of the way: one loud word does not
        // make every later, softer take "far"), relaxes by 0.5 dB/s. A voice far below it is
        // someone else, farther away.
        if voice && prob >= 0.8 && level_db > self.near_db {
            self.near_db = if self.near_db < -90.0 {
                level_db
            } else {
                self.near_db + 0.05 * (level_db - self.near_db)
            };
        } else {
            // never relaxes below the level's assumed near voice (strict / max)
            self.near_db = (self.near_db - 0.015).max(p.assumed_near_dbfs);
        }
        let speech = voice && level_db >= self.near_db - p.below_near_db;
        self.floor.update(level_db, speech || prob >= 0.5);
        self.clean_floor.update(clean_db, speech || prob >= 0.5);
        let hf_db = brightness_db(&light);
        let far = voice && !speech;
        IsoWindow {
            far,
            light,
            clean,
            prob,
            speech,
            level_db,
            clean_db,
            floor_db: self.floor.db,
            clean_floor_db: self.clean_floor.db,
            hf_db,
        }
    }
}

/// What the live meter shows (~10 Hz): level, how voice-like it is, and whether the isolation
/// currently takes it for the user's voice. (`VoiceActivity` in the contract, `od://audio/activity`.)
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceActivity {
    /// 0..1 meter level of the plain signal.
    pub level: f32,
    /// Highest RNNoise voice probability of the period.
    pub voice: f32,
    /// At least one window of the period counted as near speech.
    pub speech: bool,
    pub level_dbfs: f32,
    pub noise_dbfs: f32,
    pub isolation: IsolationLevel,
}

/// Aggregates windows into [`VoiceActivity`] reports (one per 3 windows = 90 ms).
#[derive(Default)]
pub struct ActivityMeter {
    n: usize,
    max_rms: f32,
    voice: f32,
    speech: bool,
    floor: f32,
}

impl ActivityMeter {
    pub fn push(&mut self, w: &IsoWindow, level: IsolationLevel) -> Option<VoiceActivity> {
        self.n += 1;
        self.max_rms = self.max_rms.max(rms(&w.light));
        self.voice = self.voice.max(w.prob);
        self.speech |= w.speech;
        self.floor = w.floor_db;
        if self.n < 3 {
            return None;
        }
        let a = VoiceActivity {
            level: meter_level(self.max_rms),
            voice: (self.voice * 100.0).round() / 100.0,
            speech: self.speech,
            level_dbfs: (dbfs(self.max_rms) * 10.0).round() / 10.0,
            noise_dbfs: (self.floor * 10.0).round() / 10.0,
            isolation: level,
        };
        *self = ActivityMeter::default();
        Some(a)
    }
}

/// Utterance statistics computed by the segmenter when the isolation is on (the app's gate uses
/// them: voiced duration, level relative to the user's voice, signal-to-noise).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SegmentStats {
    pub isolation: IsolationLevel,
    /// Windows taken for near speech, ms.
    pub voiced_ms: u32,
    /// Mean level of those windows (plain signal), dBFS.
    pub voice_dbfs: f32,
    /// Background of the plain signal at the end of the utterance, dBFS.
    pub noise_dbfs: f32,
    /// Denoised voice level over the denoised background, dB.
    pub snr_db: f32,
    /// Mean RNNoise voice probability over the voiced windows.
    pub voice_prob: f32,
    /// The audio of the segment is the denoised stream (else the conditioned one).
    pub denoised: bool,
    /// Brightness of the voiced windows (energy-weighted [`IsoWindow::hf_db`]), dB; a voice far
    /// away is darker. Absent from older natives (the app then ignores this cue).
    #[serde(default)]
    pub brightness_db: Option<f32>,
    /// Windows that were clear voice but quieter than the near-voice level the native tracks
    /// ("far" windows, not counted in `voiced_ms`), ms.
    #[serde(default)]
    pub far_ms: Option<u32>,
    /// Depth of the gaps between syllables: loudest windows (85th percentile) minus quietest
    /// (15th percentile) between the first and the last voiced window, plain / denoised, dB.
    /// Reverberation (a voice across the room) fills the gaps: a far voice is shallower.
    #[serde(default)]
    pub dip_db: Option<f32>,
    #[serde(default)]
    pub clean_dip_db: Option<f32>,
}

/// Accumulates [`SegmentStats`] over the windows of an utterance.
#[derive(Clone, Debug, Default)]
pub struct StatsAcc {
    voiced: u32,
    far: u32,
    energy: f64,
    clean_energy: f64,
    hf_energy: f64,
    prob: f64,
    floor: f32,
    clean_floor: f32,
    /// (plain, denoised) level of every window since the first voiced one, and the count kept
    /// up to the last voiced one.
    levels: Vec<(f32, f32)>,
    span: usize,
}

fn dip(mut v: Vec<f32>) -> Option<f32> {
    if v.len() < 6 {
        return None;
    }
    v.sort_by(|a, b| a.total_cmp(b));
    let q = |p: f32| v[((v.len() - 1) as f32 * p).round() as usize];
    Some(((q(0.85) - q(0.15)) * 10.0).round() / 10.0)
}

impl StatsAcc {
    pub fn push(&mut self, w: &IsoWindow, counted: bool) {
        self.floor = w.floor_db;
        self.clean_floor = w.clean_floor_db;
        if counted || !self.levels.is_empty() {
            self.levels.push((w.level_db, w.clean_db));
            if counted {
                self.span = self.levels.len();
            }
        }
        if !counted {
            if w.far {
                self.far += 1;
            }
            return;
        }
        self.voiced += 1;
        let e = 10f64.powf(w.level_db as f64 / 10.0);
        self.energy += e;
        self.hf_energy += e * 10f64.powf(w.hf_db as f64 / 10.0);
        self.clean_energy += 10f64.powf(w.clean_db as f64 / 10.0);
        self.prob += w.prob as f64;
    }
    pub fn finish(&self, level: IsolationLevel, denoised: bool) -> SegmentStats {
        let n = self.voiced.max(1) as f64;
        let r1 = |x: f64| (x * 10.0).round() / 10.0;
        let (voice, clean) = if self.voiced == 0 {
            (-100.0, -100.0)
        } else {
            (
                10.0 * (self.energy / n).log10(),
                10.0 * (self.clean_energy / n).log10(),
            )
        };
        SegmentStats {
            isolation: level,
            voiced_ms: self.voiced * (WINDOW as u32 * 1000 / SPEECH_RATE),
            voice_dbfs: r1(voice) as f32,
            noise_dbfs: r1(self.floor as f64) as f32,
            snr_db: r1(clean - self.clean_floor as f64) as f32,
            voice_prob: ((self.prob / n) * 100.0).round() as f32 / 100.0,
            denoised,
            brightness_db: (self.voiced > 0 && self.energy > 0.0)
                .then(|| r1(10.0 * (self.hf_energy / self.energy).log10()) as f32),
            far_ms: Some(self.far * (WINDOW as u32 * 1000 / SPEECH_RATE)),
            dip_db: dip(self.levels[..self.span].iter().map(|l| l.0).collect()),
            clean_dip_db: dip(self.levels[..self.span].iter().map(|l| l.1).collect()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const R: u32 = 48_000;

    /// Vowel-like harmonic signal with a pitch contour and syllable modulation.
    fn voice(ms: u32, amp: f32, rate: u32) -> Vec<f32> {
        let n = (rate as u64 * ms as u64 / 1000) as usize;
        let mut ph = 0.0f32;
        (0..n)
            .map(|i| {
                let t = i as f32 / rate as f32;
                let f0 = 130.0 + 25.0 * (2.0 * std::f32::consts::PI * 1.3 * t).sin();
                ph += 2.0 * std::f32::consts::PI * f0 / rate as f32;
                let env = (2.0 * std::f32::consts::PI * 3.5 * t).sin().abs().powf(0.6);
                let s: f32 = (1..14)
                    .map(|h| {
                        // crude formants around 600 and 1800 Hz
                        let f = f0 * h as f32;
                        let g = (-((f - 600.0) / 350.0).powi(2)).exp()
                            + 0.6 * (-((f - 1800.0) / 500.0).powi(2)).exp()
                            + 0.05;
                        g * (ph * h as f32).sin()
                    })
                    .sum();
                amp * env * s * 0.4
            })
            .collect()
    }

    fn noise(ms: u32, amp: f32, rate: u32, seed: &mut u32) -> Vec<f32> {
        (0..(rate as u64 * ms as u64 / 1000) as usize)
            .map(|_| {
                *seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                amp * ((*seed >> 8) as f32 / (1u32 << 24) as f32 * 2.0 - 1.0)
            })
            .collect()
    }

    fn run(level: IsolationLevel, x: &[f32]) -> Vec<IsoWindow> {
        let mut iso = Isolator::new(level).unwrap();
        let mut to16 = Resampler::new(R, SPEECH_RATE);
        let mut cond = InputConditioner::new(SPEECH_RATE);
        let mut out = Vec::new();
        for b in x.chunks(960) {
            let l = cond.process(&to16.process(b));
            out.extend(iso.push(R, b, &l));
        }
        out
    }

    #[test]
    fn levels_are_ordered_from_permissive_to_strict() {
        let ls = [
            IsolationLevel::Light,
            IsolationLevel::Standard,
            IsolationLevel::Strict,
            IsolationLevel::Max,
        ];
        for w in ls.windows(2) {
            let (a, b) = (w[0].params().unwrap(), w[1].params().unwrap());
            assert!(a.voice_prob < b.voice_prob && a.snr_db < b.snr_db && a.min_dbfs < b.min_dbfs);
        }
        assert!(IsolationLevel::Off.params().is_none());
        assert_eq!(IsolationLevel::default(), IsolationLevel::Strict);
        assert_eq!(
            serde_json::to_string(&IsolationLevel::Max).unwrap(),
            "\"max\""
        );
    }

    #[test]
    fn far_window_rule_is_ordered_and_wider_than_in_0_3_0() {
        let b: Vec<f32> = [
            IsolationLevel::Light,
            IsolationLevel::Standard,
            IsolationLevel::Strict,
            IsolationLevel::Max,
        ]
        .iter()
        .map(|l| l.params().unwrap().below_near_db)
        .collect();
        assert!(b.windows(2).all(|w| w[0] > w[1]), "{b:?}");
        // 0.3.0: 20 / 14 / 11 / 8 cut the user's own softer takes into pieces
        assert!(b[2] >= 16.0 && b[3] >= 12.0, "{b:?}");
    }

    #[test]
    fn a_softer_take_after_a_loud_one_keeps_its_voiced_windows() {
        // the same voice, loud (-15 dBFS-ish) then 14 dB softer two seconds later: the soft take
        // must still be near speech (the user's own variation, 18/12 log), not "far"
        let mut seed = 5;
        let mut x = noise(500, 0.001, R, &mut seed);
        x.extend(voice(1500, 0.5, R));
        x.extend(noise(2000, 0.001, R, &mut seed));
        let soft_from = x.len();
        x.extend(voice(1500, 0.1, R));
        x.extend(noise(500, 0.001, R, &mut seed));
        let w = run(IsolationLevel::Strict, &x);
        let start = soft_from / (R as usize / SPEECH_RATE as usize) / WINDOW;
        let soft = &w[start..(start + 50).min(w.len())];
        let voiced = soft.iter().filter(|w| w.speech).count();
        let far = soft.iter().filter(|w| w.far).count();
        assert!(
            voiced >= 2 * far && voiced >= 10,
            "{voiced} near / {far} far windows"
        );
        let br = brightness_db(&soft[10].light);
        assert!(br > -40.0 && br < 3.0, "brightness {br}");
    }

    #[test]
    fn windows_pair_the_two_streams_and_keep_the_timing() {
        let mut seed = 3;
        let x = noise(3000, 0.01, R, &mut seed);
        let w = run(IsolationLevel::Standard, &x);
        // 3 s = 100 windows of 30 ms; the clean stream lags by a few ms only
        assert!((97..=100).contains(&w.len()), "{} windows", w.len());
        assert!(
            w.iter()
                .all(|w| w.light.len() == WINDOW && w.clean.len() == WINDOW)
        );
    }

    #[test]
    fn stationary_noise_alone_is_not_speech() {
        let mut seed = 9;
        // -35 dBFS white-ish noise (a loud fan) for 4 s
        let x = noise(4000, 0.03, R, &mut seed);
        for level in [IsolationLevel::Standard, IsolationLevel::Strict] {
            let w = run(level, &x);
            let n = w.iter().skip(10).filter(|w| w.speech).count();
            assert!(n <= 2, "{level:?}: {n} noise windows taken for speech");
        }
        // the denoiser removes most of it
        let w = run(IsolationLevel::Standard, &x);
        let tail = &w[40..];
        let light = tail.iter().map(|w| w.level_db).sum::<f32>() / tail.len() as f32;
        let clean = tail.iter().map(|w| w.clean_db).sum::<f32>() / tail.len() as f32;
        assert!(
            clean < light - 6.0,
            "light {light:.1} dBFS, clean {clean:.1} dBFS"
        );
    }

    #[test]
    fn decimator_keeps_speech_band_and_removes_aliases() {
        let tone = |f: f32| -> f32 {
            let x: Vec<f32> = (0..48_000)
                .map(|i| (2.0 * std::f32::consts::PI * f * i as f32 / 48_000.0).sin() * 0.5)
                .collect();
            let mut d = Decimate3::new();
            let mut y = Vec::new();
            d.process(&x[..20_000], &mut y);
            d.process(&x[20_000..], &mut y);
            assert_eq!(y.len(), 16_000);
            dbfs(rms(&y[1000..]))
        };
        let pass = tone(1000.0);
        assert!(
            (pass - dbfs(0.5 / 2f32.sqrt())).abs() < 0.5,
            "1 kHz {pass:.1} dBFS"
        );
        assert!(tone(12_000.0) < pass - 40.0);
    }

    #[test]
    fn denoiser_cost_is_measured() {
        let mut seed = 1;
        let x = noise(2000, 0.01, R, &mut seed);
        let mut iso = Isolator::new(IsolationLevel::Standard).unwrap();
        let mut to16 = Resampler::new(R, SPEECH_RATE);
        for b in x.chunks(960) {
            let l = to16.process(b);
            iso.push(R, b, &l);
        }
        let (busy, audio) = iso.cost();
        assert!(audio >= Duration::from_millis(1900));
        assert!(busy > Duration::ZERO);
    }

    #[test]
    fn stats_accumulate_voiced_windows() {
        let mut seed = 2;
        let mut x = noise(1500, 0.002, R, &mut seed);
        x.extend(voice(1500, 0.2, R));
        x.extend(noise(800, 0.002, R, &mut seed));
        let w = run(IsolationLevel::Light, &x);
        let mut acc = StatsAcc::default();
        for w in &w {
            acc.push(w, w.speech);
        }
        let s = acc.finish(IsolationLevel::Light, false);
        assert_eq!(s.isolation, IsolationLevel::Light);
        assert_eq!(s.voiced_ms % 30, 0);
        // whatever RNNoise makes of a synthetic vowel, the numbers are consistent
        if s.voiced_ms > 0 {
            assert!(s.voice_dbfs > s.noise_dbfs, "{s:?}");
        }
    }

    #[test]
    fn activity_meter_reports_every_three_windows() {
        let mut seed = 4;
        let x = noise(900, 0.01, R, &mut seed);
        let w = run(IsolationLevel::Standard, &x);
        let mut m = ActivityMeter::default();
        let n = w
            .iter()
            .filter_map(|w| m.push(w, IsolationLevel::Standard))
            .count();
        assert_eq!(n, w.len() / 3);
    }
}
