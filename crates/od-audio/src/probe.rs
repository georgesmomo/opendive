//! Input level metering and the microphone probe ("Test microphone" in the settings, and the
//! `mic_check` example).
//!
//! The level shown to the user is the RMS of ~100 ms blocks **after removing the DC offset**
//! (one-pole high-pass, ~13 Hz at 16 kHz), mapped from dBFS to 0..1 by [`meter_level`]
//! (-60 dBFS → 0, 0 dBFS → 1). Without the high-pass a microphone with a constant offset reads as
//! loud even in a silent room (a 0.15 offset alone is -16 dBFS, i.e. a meter at 0.73).

use crate::capture::{AudioSource, SourceMsg};
use crate::condition::InputConditioner;
use crate::pcm::{dbfs, meter_level};
use crate::types::Result;
use serde::{Deserialize, Serialize};
use std::sync::mpsc;
use std::time::{Duration, Instant};

/// DC-blocking RMS meter emitting one level per `rate / 10` samples.
pub struct LevelMeter {
    block: usize,
    acc: f64,
    n: usize,
    x1: f32,
    y1: f32,
    r: f32,
    settle: usize,
}

/// Ignored at the start of a stream by [`LevelMeter`].
pub const SETTLE_MS: usize = 150;

impl LevelMeter {
    pub fn new(rate: u32) -> Self {
        // Pole for a ~13 Hz corner whatever the rate (0.995 at 16 kHz).
        let r =
            (1.0 - 2.0 * std::f32::consts::PI * 13.0 / rate.max(1000) as f32).clamp(0.9, 0.9999);
        LevelMeter {
            block: (rate / 10).max(1) as usize,
            acc: 0.0,
            n: 0,
            x1: 0.0,
            y1: 0.0,
            r,
            settle: (rate as usize * SETTLE_MS) / 1000,
        }
    }

    /// High-passes `x` and returns the completed block RMS values (linear). The first
    /// [`SETTLE_MS`] only prime the filter (devices often click when the stream opens).
    pub fn push_rms(&mut self, x: &[f32]) -> Vec<f32> {
        let mut out = Vec::new();
        for &s in x {
            let y = s - self.x1 + self.r * self.y1;
            self.x1 = s;
            self.y1 = y;
            if self.settle > 0 {
                self.settle -= 1;
                continue;
            }
            self.acc += (y * y) as f64;
            self.n += 1;
            if self.n >= self.block {
                out.push((self.acc / self.n as f64).sqrt() as f32);
                self.acc = 0.0;
                self.n = 0;
            }
        }
        out
    }

    /// Same as [`push_rms`](Self::push_rms) mapped to the 0..1 UI scale.
    pub fn push(&mut self, x: &[f32]) -> Vec<f32> {
        self.push_rms(x).into_iter().map(meter_level).collect()
    }
}

/// Result of [`probe_source`]. Serialised camelCase for the Tauri command.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InputProbe {
    /// "<device> @ <rate> Hz" (or the WAV file used instead of the mic).
    pub device: String,
    /// Native rate of the delivered frames (0 = nothing arrived).
    pub sample_rate: u32,
    pub duration_ms: u64,
    /// Callbacks (blocks) received from the device.
    pub blocks: u32,
    pub samples: u64,
    /// Longest wait between two blocks (continuity check; ≈ the device period when healthy).
    pub max_gap_ms: u64,
    /// Overall RMS after DC removal (what the meter shows), dBFS.
    pub rms_dbfs: f32,
    /// Overall RMS of the raw signal, dBFS (≫ `rms_dbfs` means a DC offset).
    pub raw_rms_dbfs: f32,
    pub peak_dbfs: f32,
    /// Mean sample value (DC offset), -1..1.
    pub dc_offset: f32,
    /// Meter levels (0..1) over the probe.
    pub level_mean: f32,
    pub level_max: f32,
    pub levels: u32,
    /// Digital silence (exact zeros) at the start of the stream, ms. PipeWire's ALSA plugin
    /// delivers some while the stream links: a VAD must not take it as the room's background.
    #[serde(default)]
    pub leading_silence_ms: u64,
    /// Peak of the first 150 ms (DC included), dBFS: the click many devices make when the stream
    /// opens. Higher than the room level = an opening transient a VAD could take for speech.
    #[serde(default)]
    pub open_peak_dbfs: f32,
}

/// Runs `source` for `duration`, measuring continuity and level; `on_level` gets the 0..1 meter
/// value ~10 times a second. The source is stopped before returning.
pub fn probe_source(
    source: Box<dyn AudioSource>,
    duration: Duration,
    on_level: impl FnMut(f32),
) -> Result<InputProbe> {
    probe_source_observed(source, duration, on_level, &mut |_, _| {})
}

/// [`probe_source`] that also hands every raw block (rate, mono samples) to `on_block` (the
/// voice-isolation meter of Settings → Voice).
pub fn probe_source_observed(
    mut source: Box<dyn AudioSource>,
    duration: Duration,
    mut on_level: impl FnMut(f32),
    on_block: &mut dyn FnMut(u32, &[f32]),
) -> Result<InputProbe> {
    let (tx, rx) = mpsc::channel::<SourceMsg>();
    source.start(tx)?;
    let t0 = Instant::now();
    let mut last = t0;
    let mut p = InputProbe {
        device: source.describe(),
        ..Default::default()
    };
    let mut meter: Option<LevelMeter> = None;
    let mut cond: Option<InputConditioner> = None;
    let (mut sum, mut sum2, mut peak) = (0.0f64, 0.0f64, 0.0f32);
    let mut hp_sum2 = 0.0f64;
    let mut hp_n = 0u64;
    let mut level_sum = 0.0f64;
    let mut error: Option<String> = None;
    let mut leading_zeros = 0u64;
    let mut in_leading = true;
    let mut opened = 0usize;
    let mut open_peak = 0.0f32;
    while t0.elapsed() < duration {
        let left = duration.saturating_sub(t0.elapsed());
        match rx.recv_timeout(left.min(Duration::from_millis(100))) {
            Ok(SourceMsg::Samples { rate, data }) => {
                let now = Instant::now();
                p.max_gap_ms = p.max_gap_ms.max((now - last).as_millis() as u64);
                last = now;
                p.blocks += 1;
                p.samples += data.len() as u64;
                p.sample_rate = rate;
                on_block(rate, &data);
                let m = meter.get_or_insert_with(|| LevelMeter::new(rate));
                let open_n = (rate as u64 * SETTLE_MS as u64 / 1000) as usize;
                for &s in &data {
                    if opened < open_n {
                        open_peak = open_peak.max(s.abs());
                        opened += 1;
                    }
                    if in_leading {
                        if s == 0.0 {
                            leading_zeros += 1;
                        } else {
                            in_leading = false;
                        }
                    }
                    sum += s as f64;
                    sum2 += (s * s) as f64;
                    peak = peak.max(s.abs());
                }
                // Same conditioning as a capture (start-up transient, DC, rumble), so the meter
                // shows what the VAD and the STT will get. Raw figures above stay raw.
                let c = cond.get_or_insert_with(|| InputConditioner::new(rate));
                let data = c.process(&data);
                for r in m.push_rms(&data) {
                    hp_sum2 += (r * r) as f64;
                    hp_n += 1;
                    let l = meter_level(r);
                    level_sum += l as f64;
                    p.level_max = p.level_max.max(l);
                    p.levels += 1;
                    on_level(l);
                }
            }
            Ok(SourceMsg::End) => break,
            Ok(SourceMsg::Error(e)) => {
                error.get_or_insert(e);
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    // A stalled device: the time since the last block also counts as a gap.
    p.max_gap_ms = p.max_gap_ms.max(last.elapsed().as_millis() as u64);
    source.stop();
    p.duration_ms = t0.elapsed().as_millis() as u64;
    if p.sample_rate > 0 {
        p.leading_silence_ms = leading_zeros * 1000 / p.sample_rate as u64;
    }
    p.open_peak_dbfs = dbfs(open_peak);
    if p.samples > 0 {
        let n = p.samples as f64;
        p.dc_offset = (sum / n) as f32;
        p.raw_rms_dbfs = dbfs((sum2 / n).sqrt() as f32);
        p.peak_dbfs = dbfs(peak);
    } else {
        p.raw_rms_dbfs = -100.0;
        p.peak_dbfs = -100.0;
    }
    p.rms_dbfs = if hp_n > 0 {
        dbfs((hp_sum2 / hp_n as f64).sqrt() as f32)
    } else {
        -100.0
    };
    p.level_mean = if p.levels > 0 {
        (level_sum / p.levels as f64) as f32
    } else {
        0.0
    };
    if p.samples == 0 {
        if let Some(e) = error {
            return Err(crate::types::AudioError::Device(e));
        }
    }
    Ok(p)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capture::BufferSource;

    #[test]
    fn dc_offset_does_not_read_as_loud() {
        // Silent room with a constant 0.15 offset: raw RMS is -16 dBFS, the meter must stay ~0.
        let mut m = LevelMeter::new(16000);
        let levels = m.push(&vec![0.15f32; 16000]);
        assert_eq!(levels.len(), 8); // 1 s minus the settling time, 100 ms blocks
        assert!(*levels.last().unwrap() < 0.05, "{levels:?}");
        assert!(meter_level(0.15) > 0.7); // what a meter without DC removal shows
    }

    #[test]
    fn tone_level_matches_rms() {
        let mut m = LevelMeter::new(16000);
        let x: Vec<f32> = (0..16000)
            .map(|i| 0.1 * (2.0 * std::f32::consts::PI * 440.0 * i as f32 / 16000.0).sin())
            .collect();
        let rms = m.push_rms(&x);
        // 0.1 amplitude sine → RMS 0.0707 (-23 dBFS)
        let last = *rms.last().unwrap();
        assert!((last - 0.0707).abs() < 0.005, "{last}");
    }

    #[test]
    fn probe_reports_continuity_and_level() {
        let x: Vec<f32> = (0..16000)
            .map(|i| 0.1 * (2.0 * std::f32::consts::PI * 300.0 * i as f32 / 16000.0).sin() + 0.2)
            .collect();
        let mut src = BufferSource::from_samples(x, 16000);
        src.leading_silence_ms = 0;
        src.trailing_silence_ms = 0;
        let mut seen = 0;
        let p = probe_source(Box::new(src), Duration::from_secs(2), |_| seen += 1).unwrap();
        assert_eq!(p.samples, 16000);
        assert_eq!(p.sample_rate, 16000);
        assert!(p.blocks >= 40);
        assert!(seen >= 8);
        assert!((p.dc_offset - 0.2).abs() < 0.01);
        assert!(p.raw_rms_dbfs > p.rms_dbfs + 6.0, "{p:?}");
        assert!(p.rms_dbfs > -30.0 && p.rms_dbfs < -20.0, "{p:?}");
    }
}
