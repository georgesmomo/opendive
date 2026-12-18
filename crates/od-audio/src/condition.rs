//! Input conditioning, applied to every microphone block before the meter, the VAD, the raw
//! frames and therefore the STT.
//!
//! Why: the laptop microphone of the first manual tests (Realtek ALC257 through PipeWire) starts
//! every capture opened after ≥ 3 s of idle (the HDA codec powers down after 1 s,
//! `snd_hda_intel power_save=1`) with a full-scale offset: samples pinned at +1.0 or -1.0 for
//! 90–350 ms, then an offset decaying with a time constant of ≈ 190 ms (measured 6 times out of 6
//! with `examples/mic_trace.rs`). It held no sound, but it dominated the whole-recording level
//! (-9 dBFS rms for a -23 dBFS voice) and the speech check took it for the voice, so a spoken take
//! was thrown away as "nothing heard".
//!
//!   1. Settling: the first samples of a capture are replaced by silence until 20 ms in a row are
//!      free of full-scale samples (at most 1.5 s: a microphone that really clips all the time is
//!      passed through). A warm start therefore only loses its first 20 ms.
//!   2. A 2nd-order Butterworth high-pass at 80 Hz (DC offset, the decaying offset, subsonic
//!      rumble: trackpad and table thumps), started on the first kept sample so it adds no step,
//!      plus a 10 ms fade-in after a muted start.
//!
//! The output has exactly as many samples as the input (timing is kept; muted samples are zeros).

/// |x| at or above this is "full scale" (the measured transient sat at exactly 1.0000).
pub const FULL_SCALE: f32 = 0.98;
const CLEAN_MS: u32 = 20;
const MAX_SETTLE_MS: u32 = 1500;
const FADE_MS: u32 = 10;
pub const HIGH_PASS_HZ: f32 = 80.0;

#[derive(Clone, Debug)]
struct Biquad {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
    x1: f32,
    x2: f32,
    y1: f32,
    y2: f32,
}

impl Biquad {
    /// RBJ cookbook high-pass, Q = 1/√2 (Butterworth).
    fn high_pass(rate: u32, fc: f32) -> Self {
        let w0 = 2.0 * std::f32::consts::PI * fc / rate.max(1) as f32;
        let (s, c) = w0.sin_cos();
        let alpha = s / (2.0 * std::f32::consts::FRAC_1_SQRT_2);
        let a0 = 1.0 + alpha;
        Biquad {
            b0: (1.0 + c) / 2.0 / a0,
            b1: -(1.0 + c) / a0,
            b2: (1.0 + c) / 2.0 / a0,
            a1: -2.0 * c / a0,
            a2: (1.0 - alpha) / a0,
            x1: 0.0,
            x2: 0.0,
            y1: 0.0,
            y2: 0.0,
        }
    }
    /// Starts from a steady input `x` (output 0): no step when the first sample is not 0.
    fn prime(&mut self, x: f32) {
        self.x1 = x;
        self.x2 = x;
        self.y1 = 0.0;
        self.y2 = 0.0;
    }
    #[inline]
    fn run(&mut self, x: f32) -> f32 {
        let y = self.b0 * x + self.b1 * self.x1 + self.b2 * self.x2
            - self.a1 * self.y1
            - self.a2 * self.y2;
        self.x2 = self.x1;
        self.x1 = x;
        self.y2 = self.y1;
        self.y1 = y;
        y
    }
}

#[derive(Clone, Debug)]
pub struct InputConditioner {
    rate: u32,
    settling: bool,
    seen: usize,
    clean_run: usize,
    saturated: usize,
    muted: usize,
    fade_len: usize,
    fade_pos: usize,
    hp: Biquad,
    primed: bool,
}

impl InputConditioner {
    pub fn new(rate: u32) -> Self {
        InputConditioner {
            rate,
            settling: true,
            seen: 0,
            clean_run: 0,
            saturated: 0,
            muted: 0,
            fade_len: 0,
            fade_pos: 0,
            hp: Biquad::high_pass(rate, HIGH_PASS_HZ),
            primed: false,
        }
    }

    pub fn rate(&self) -> u32 {
        self.rate
    }

    /// Samples replaced by silence at the start of the capture.
    pub fn muted_ms(&self) -> u64 {
        self.muted as u64 * 1000 / self.rate.max(1) as u64
    }

    /// Full-scale samples seen while settling (0 = clean start).
    pub fn saturated_ms(&self) -> u64 {
        self.saturated as u64 * 1000 / self.rate.max(1) as u64
    }

    pub fn process(&mut self, x: &[f32]) -> Vec<f32> {
        let clean_n = (self.rate * CLEAN_MS / 1000).max(1) as usize;
        let max_n = (self.rate * MAX_SETTLE_MS / 1000) as usize;
        let mut out = Vec::with_capacity(x.len());
        for &v in x {
            if self.settling {
                self.seen += 1;
                if v.abs() >= FULL_SCALE {
                    self.saturated += 1;
                    self.clean_run = 0;
                } else {
                    self.clean_run += 1;
                }
                if self.clean_run >= clean_n || self.seen >= max_n {
                    self.settling = false;
                    if self.saturated > 0 {
                        self.fade_len = (self.rate * FADE_MS / 1000) as usize;
                    }
                }
                self.muted += 1;
                out.push(0.0);
                continue;
            }
            if !self.primed {
                self.hp.prime(v);
                self.primed = true;
            }
            let mut y = self.hp.run(v);
            if self.fade_pos < self.fade_len {
                y *= self.fade_pos as f32 / self.fade_len as f32;
                self.fade_pos += 1;
            }
            out.push(y);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 16_000;

    fn rms(x: &[f32]) -> f32 {
        (x.iter().map(|v| v * v).sum::<f32>() / x.len().max(1) as f32).sqrt()
    }
    fn db(v: f32) -> f32 {
        20.0 * v.max(1e-9).log10()
    }
    fn tone(n: usize, f: f32, amp: f32, start: usize) -> Vec<f32> {
        (0..n)
            .map(|i| {
                amp * (2.0 * std::f32::consts::PI * f * (i + start) as f32 / RATE as f32).sin()
            })
            .collect()
    }
    /// The measured cold start: `sat_ms` at `pol`·1.0, then 0.95·e^(-t/190 ms).
    fn cold_start(sat_ms: usize, total_ms: usize, pol: f32) -> Vec<f32> {
        let sat = sat_ms * RATE as usize / 1000;
        let tau = 0.190 * RATE as f32;
        (0..total_ms * RATE as usize / 1000)
            .map(|i| {
                if i < sat {
                    pol
                } else {
                    pol * 0.95 * (-((i - sat) as f32) / tau).exp()
                }
            })
            .collect()
    }

    #[test]
    fn cold_start_transient_is_removed() {
        for (sat, pol) in [(90, -1.0), (255, -1.0), (345, 1.0)] {
            let mut c = InputConditioner::new(RATE);
            let mut x = cold_start(sat, 1400, pol);
            // speech-like tone at -23 dBFS rms right after the transient
            let speech = tone(RATE as usize, 220.0, 0.1, 0);
            x.extend(&speech);
            // fed in 512-sample blocks like cpal does
            let y: Vec<f32> = x.chunks(512).flat_map(|b| c.process(b)).collect();
            assert_eq!(y.len(), x.len());
            assert!(c.saturated_ms() as usize >= sat - 1, "saturation counted");
            assert!(
                c.muted_ms() as usize <= sat + 25,
                "muted {} ms for {sat} ms of saturation",
                c.muted_ms()
            );
            let peak = y.iter().fold(0.0f32, |m, v| m.max(v.abs()));
            assert!(peak < 0.2, "peak {peak} after conditioning");
            // the decaying offset before the speech is gone (< -40 dBFS)
            let t_end = 1400 * RATE as usize / 1000;
            let tail = &y[(sat + 100) * RATE as usize / 1000..t_end];
            assert!(db(rms(tail)) < -40.0, "offset left: {} dBFS", db(rms(tail)));
            // the speech is intact (within 1 dB)
            let sp = &y[t_end + 800..];
            assert!((db(rms(sp)) - db(rms(&speech[800..]))).abs() < 1.0);
        }
    }

    #[test]
    fn warm_start_loses_only_20_ms() {
        let mut c = InputConditioner::new(RATE);
        let x = tone(RATE as usize, 300.0, 0.05, 0);
        let y = c.process(&x);
        assert_eq!(c.muted_ms(), 20);
        assert_eq!(c.saturated_ms(), 0);
        assert!((db(rms(&y[4000..])) - db(rms(&x[4000..]))).abs() < 0.5);
    }

    #[test]
    fn dc_offset_and_rumble_are_filtered() {
        let mut c = InputConditioner::new(RATE);
        let x: Vec<f32> = tone(RATE as usize * 2, 8.0, 0.3, 0)
            .iter()
            .map(|v| v + 0.05)
            .collect();
        let y = c.process(&x);
        assert!(db(rms(&y[8000..])) < -40.0, "{} dBFS", db(rms(&y[8000..])));
    }

    #[test]
    fn a_mic_that_always_clips_is_passed_through() {
        let mut c = InputConditioner::new(RATE);
        let x: Vec<f32> = (0..RATE as usize * 3)
            .map(|i| if i % 2 == 0 { 1.0 } else { -1.0 })
            .collect();
        let y = c.process(&x);
        assert_eq!(c.muted_ms(), 1500);
        assert!(y[RATE as usize * 2..].iter().any(|v| v.abs() > 0.5));
    }
}
