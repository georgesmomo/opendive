//! Sample format conversion, base64 `PcmChunk` codec, WAV I/O and a streaming resampler.

use crate::types::{AudioError, PcmChunk, Result};
use base64::Engine as _;
use std::path::Path;

/// Sample rate used by the VAD, the speech segments and Whisper.
pub const SPEECH_RATE: u32 = 16_000;

#[inline]
pub fn f32_to_i16(s: f32) -> i16 {
    let v = (s * 32767.0).round();
    v.clamp(-32768.0, 32767.0) as i16
}

#[inline]
pub fn i16_to_f32(s: i16) -> f32 {
    s as f32 / 32768.0
}

pub fn f32_slice_to_i16(src: &[f32]) -> Vec<i16> {
    src.iter().map(|&s| f32_to_i16(s)).collect()
}

pub fn i16_slice_to_f32(src: &[i16]) -> Vec<f32> {
    src.iter().map(|&s| i16_to_f32(s)).collect()
}

/// Interleaved multi-channel → mono (average).
pub fn downmix(interleaved: &[f32], channels: usize) -> Vec<f32> {
    if channels <= 1 {
        return interleaved.to_vec();
    }
    interleaved
        .chunks_exact(channels)
        .map(|f| f.iter().sum::<f32>() / channels as f32)
        .collect()
}

/// Little-endian i16 bytes.
pub fn i16_to_le_bytes(samples: &[i16]) -> Vec<u8> {
    let mut out = Vec::with_capacity(samples.len() * 2);
    for s in samples {
        out.extend_from_slice(&s.to_le_bytes());
    }
    out
}

pub fn le_bytes_to_i16(bytes: &[u8]) -> Vec<i16> {
    bytes
        .chunks_exact(2)
        .map(|b| i16::from_le_bytes([b[0], b[1]]))
        .collect()
}

/// f32 mono samples → contract `PcmChunk` (16-bit LE, base64).
pub fn encode_chunk(samples: &[f32], sample_rate: u32) -> PcmChunk {
    let bytes = i16_to_le_bytes(&f32_slice_to_i16(samples));
    PcmChunk {
        sample_rate,
        data_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
    }
}

pub fn encode_chunk_i16(samples: &[i16], sample_rate: u32) -> PcmChunk {
    PcmChunk {
        sample_rate,
        data_base64: base64::engine::general_purpose::STANDARD.encode(i16_to_le_bytes(samples)),
    }
}

/// Contract `PcmChunk` → f32 mono samples. Also accepts a base64 WAV file (RIFF header) for
/// robustness: cloud TTS engines sometimes hand back WAV bytes.
pub fn decode_chunk(chunk: &PcmChunk) -> Result<(Vec<f32>, u32)> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(chunk.data_base64.trim())
        .map_err(|e| AudioError::InvalidInput(format!("bad base64 PCM: {e}")))?;
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WAVE" {
        return read_wav_bytes(&bytes);
    }
    if chunk.sample_rate == 0 {
        return Err(AudioError::InvalidInput("sampleRate must be > 0".into()));
    }
    Ok((
        i16_slice_to_f32(&le_bytes_to_i16(&bytes)),
        chunk.sample_rate,
    ))
}

fn read_wav<R: std::io::Read>(reader: hound::WavReader<R>) -> Result<(Vec<f32>, u32)> {
    let spec = reader.spec();
    let channels = spec.channels.max(1) as usize;
    let interleaved: Vec<f32> = match (spec.sample_format, spec.bits_per_sample) {
        (hound::SampleFormat::Float, _) => reader
            .into_samples::<f32>()
            .collect::<std::result::Result<_, _>>()
            .map_err(|e| AudioError::InvalidInput(e.to_string()))?,
        (hound::SampleFormat::Int, bits) => {
            let scale = 1.0 / (1u64 << (bits.saturating_sub(1))) as f32;
            reader
                .into_samples::<i32>()
                .map(|s| s.map(|v| v as f32 * scale))
                .collect::<std::result::Result<_, _>>()
                .map_err(|e| AudioError::InvalidInput(e.to_string()))?
        }
    };
    Ok((downmix(&interleaved, channels), spec.sample_rate))
}

/// Reads any PCM/float WAV as mono f32 (channels averaged) + its sample rate.
pub fn read_wav_file(path: &Path) -> Result<(Vec<f32>, u32)> {
    let r = hound::WavReader::open(path).map_err(|e| {
        AudioError::InvalidInput(format!("cannot read WAV {}: {e}", path.display()))
    })?;
    read_wav(r)
}

pub fn read_wav_bytes(bytes: &[u8]) -> Result<(Vec<f32>, u32)> {
    let r = hound::WavReader::new(std::io::Cursor::new(bytes))
        .map_err(|e| AudioError::InvalidInput(format!("bad WAV data: {e}")))?;
    read_wav(r)
}

/// Writes mono 16-bit PCM WAV.
pub fn write_wav_file(path: &Path, samples: &[f32], sample_rate: u32) -> Result<()> {
    let spec = hound::WavSpec {
        channels: 1,
        sample_rate,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let mut w = hound::WavWriter::create(path, spec)
        .map_err(|e| AudioError::Io(std::io::Error::other(e.to_string())))?;
    for &s in samples {
        w.write_sample(f32_to_i16(s))
            .map_err(|e| AudioError::Io(std::io::Error::other(e.to_string())))?;
    }
    w.finalize()
        .map_err(|e| AudioError::Io(std::io::Error::other(e.to_string())))?;
    Ok(())
}

/// Root-mean-square of a block.
pub fn rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    (samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32).sqrt()
}

/// RMS → dBFS (floor -100).
pub fn dbfs(rms: f32) -> f32 {
    if rms <= 1e-5 {
        -100.0
    } else {
        20.0 * rms.log10()
    }
}

/// UI meter level 0..1 from a (DC-free) RMS: -50 dBFS → 0, -10 dBFS → 1.
///
/// Measured on a laptop microphone (PipeWire, 48 kHz): room noise ≈ -44 dBFS → 0.15, normal
/// speech at arm's length ≈ -30…-20 dBFS → 0.5…0.75. The former -60…0 dBFS span put a quiet room
/// at 0.3 and speech rarely above 0.6.
pub fn meter_level(rms: f32) -> f32 {
    ((dbfs(rms) + 50.0) / 40.0).clamp(0.0, 1.0)
}

/// Streaming band-limited resampler (windowed-sinc interpolation, Blackman window).
///
/// Stateful: feed consecutive blocks with [`Resampler::process`] and the output is continuous
/// (no clicks at block boundaries); [`Resampler::flush`] emits the tail. When downsampling the
/// kernel is widened so it also acts as the anti-aliasing low-pass filter.
pub struct Resampler {
    from: u32,
    to: u32,
    /// Input samples per output sample.
    step: f64,
    /// Normalised cut-off (≤ 1) relative to the input Nyquist.
    cutoff: f64,
    /// Kernel half-width in input samples.
    half: usize,
    buf: Vec<f32>,
    /// Position of the next output sample, in input samples relative to `buf[0]`.
    pos: f64,
}

const ZERO_CROSSINGS: usize = 12;

impl Resampler {
    pub fn new(from: u32, to: u32) -> Self {
        let step = from as f64 / to as f64;
        let cutoff = if to < from {
            (to as f64 / from as f64) * 0.95
        } else {
            1.0
        };
        let half = (ZERO_CROSSINGS as f64 / cutoff).ceil() as usize;
        Resampler {
            from,
            to,
            step,
            cutoff,
            half,
            buf: vec![0.0; half],
            pos: half as f64,
        }
    }

    pub fn from_rate(&self) -> u32 {
        self.from
    }
    pub fn to_rate(&self) -> u32 {
        self.to
    }

    pub fn reset(&mut self) {
        self.buf.clear();
        self.buf.resize(self.half, 0.0);
        self.pos = self.half as f64;
    }

    #[inline]
    fn kernel(&self, x: f64) -> f64 {
        // x in input samples; windowed sinc with cut-off `cutoff`.
        let w = self.half as f64;
        if x.abs() >= w {
            return 0.0;
        }
        let t = x * self.cutoff;
        let sinc = if t.abs() < 1e-9 {
            1.0
        } else {
            (std::f64::consts::PI * t).sin() / (std::f64::consts::PI * t)
        };
        // Blackman window over [-w, w]
        let n = (x + w) / (2.0 * w);
        let win = 0.42 - 0.5 * (2.0 * std::f64::consts::PI * n).cos()
            + 0.08 * (4.0 * std::f64::consts::PI * n).cos();
        sinc * win * self.cutoff
    }

    fn run(&mut self, out: &mut Vec<f32>) {
        let half = self.half as f64;
        while self.pos + half < self.buf.len() as f64 {
            let center = self.pos.floor() as isize;
            let lo = (center - self.half as isize + 1).max(0) as usize;
            let hi = ((center + self.half as isize) as usize).min(self.buf.len() - 1);
            let mut acc = 0.0f64;
            for k in lo..=hi {
                acc += self.buf[k] as f64 * self.kernel(self.pos - k as f64);
            }
            out.push(acc as f32);
            self.pos += self.step;
        }
        // Drop input that no future output can reach.
        let keep_from = (self.pos.floor() as isize - self.half as isize).max(0) as usize;
        if keep_from > 0 {
            self.buf.drain(..keep_from);
            self.pos -= keep_from as f64;
        }
    }

    /// Resamples one block. Output length ≈ input × to/from (exact over the whole stream).
    pub fn process(&mut self, input: &[f32]) -> Vec<f32> {
        if self.from == self.to {
            return input.to_vec();
        }
        let mut out = Vec::with_capacity((input.len() as f64 / self.step) as usize + 2);
        self.buf.extend_from_slice(input);
        self.run(&mut out);
        out
    }

    /// Emits the remaining output (pads with silence) and resets the state.
    pub fn flush(&mut self) -> Vec<f32> {
        if self.from == self.to {
            return Vec::new();
        }
        let mut out = Vec::new();
        // Only emit outputs that correspond to real input (not the padding).
        let real_end = self.buf.len() as f64;
        self.buf.extend(std::iter::repeat_n(0.0, self.half + 1));
        let half = self.half as f64;
        while self.pos < real_end && self.pos + half < self.buf.len() as f64 {
            let center = self.pos.floor() as isize;
            let lo = (center - self.half as isize + 1).max(0) as usize;
            let hi = ((center + self.half as isize) as usize).min(self.buf.len() - 1);
            let mut acc = 0.0f64;
            for k in lo..=hi {
                acc += self.buf[k] as f64 * self.kernel(self.pos - k as f64);
            }
            out.push(acc as f32);
            self.pos += self.step;
        }
        self.reset();
        out
    }
}

/// One-shot resampling of a whole buffer.
pub fn resample(input: &[f32], from: u32, to: u32) -> Vec<f32> {
    if from == to {
        return input.to_vec();
    }
    let mut r = Resampler::new(from, to);
    let mut out = r.process(input);
    out.extend(r.flush());
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine(freq: f32, rate: u32, secs: f32, amp: f32) -> Vec<f32> {
        let n = (rate as f32 * secs) as usize;
        (0..n)
            .map(|i| amp * (2.0 * std::f32::consts::PI * freq * i as f32 / rate as f32).sin())
            .collect()
    }

    /// Amplitude of `freq` in `x` (single-bin DFT).
    fn tone_amp(x: &[f32], freq: f32, rate: u32) -> f32 {
        let (mut re, mut im) = (0.0f64, 0.0f64);
        for (i, &s) in x.iter().enumerate() {
            let ph = 2.0 * std::f64::consts::PI * freq as f64 * i as f64 / rate as f64;
            re += s as f64 * ph.cos();
            im += s as f64 * ph.sin();
        }
        (2.0 * (re * re + im * im).sqrt() / x.len() as f64) as f32
    }

    #[test]
    fn i16_f32_roundtrip_and_clamp() {
        for v in [-32768i16, -1, 0, 1, 12345, 32767] {
            assert!((f32_to_i16(i16_to_f32(v)) as i32 - v as i32).abs() <= 1);
        }
        assert_eq!(f32_to_i16(2.0), 32767);
        assert_eq!(f32_to_i16(-2.0), -32768);
    }

    #[test]
    fn chunk_base64_roundtrip_and_wav_payload() {
        let s = sine(440.0, 16000, 0.1, 0.5);
        let c = encode_chunk(&s, 16000);
        let (d, rate) = decode_chunk(&c).unwrap();
        assert_eq!(rate, 16000);
        assert_eq!(d.len(), s.len());
        assert!(s.iter().zip(&d).all(|(a, b)| (a - b).abs() < 1e-3));
        // A base64 WAV is accepted too.
        let dir = std::env::temp_dir().join(format!("od-audio-pcm-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("x.wav");
        write_wav_file(&p, &s, 24000).unwrap();
        let bytes = std::fs::read(&p).unwrap();
        let c2 = PcmChunk {
            sample_rate: 0,
            data_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
        };
        let (d2, r2) = decode_chunk(&c2).unwrap();
        assert_eq!(r2, 24000);
        assert_eq!(d2.len(), s.len());
        std::fs::remove_dir_all(&dir).ok();
        assert!(
            decode_chunk(&PcmChunk {
                sample_rate: 16000,
                data_base64: "@@".into()
            })
            .is_err()
        );
    }

    #[test]
    fn downmix_stereo() {
        assert_eq!(downmix(&[1.0, 0.0, 0.5, 0.5], 2), vec![0.5, 0.5]);
    }

    #[test]
    fn resample_lengths_and_tone_preserved() {
        for (from, to) in [
            (48000u32, 16000u32),
            (44100, 16000),
            (16000, 48000),
            (24000, 44100),
            (22050, 16000),
        ] {
            let x = sine(440.0, from, 1.0, 0.5);
            let y = resample(&x, from, to);
            let expect = (x.len() as f64 * to as f64 / from as f64).round() as i64;
            assert!(
                (y.len() as i64 - expect).abs() <= 2,
                "{from}->{to}: {} vs {expect}",
                y.len()
            );
            let a = tone_amp(&y[y.len() / 10..y.len() * 9 / 10], 440.0, to);
            assert!((a - 0.5).abs() < 0.02, "{from}->{to}: amp {a}");
        }
    }

    #[test]
    fn downsampling_removes_aliases() {
        // 7 kHz is above the 16 kHz Nyquist margin? No: 7k < 8k passes; 10 kHz must be removed.
        let x = sine(10_000.0, 48000, 0.5, 0.5);
        let y = resample(&x, 48000, 16000);
        assert!(rms(&y[200..y.len() - 200]) < 0.01, "alias rms {}", rms(&y));
    }

    #[test]
    fn streaming_equals_one_shot() {
        let x = sine(300.0, 44100, 0.5, 0.4);
        let whole = resample(&x, 44100, 16000);
        let mut r = Resampler::new(44100, 16000);
        let mut parts = Vec::new();
        for block in x.chunks(441) {
            parts.extend(r.process(block));
        }
        parts.extend(r.flush());
        assert!((parts.len() as i64 - whole.len() as i64).abs() <= 1);
        assert!(parts.iter().zip(&whole).all(|(a, b)| (a - b).abs() < 1e-4));
    }

    #[test]
    fn meter_levels() {
        assert_eq!(meter_level(0.0), 0.0);
        assert!((meter_level(1.0) - 1.0).abs() < 1e-6);
        assert!((meter_level(0.001) - 0.0).abs() < 1e-3); // -60 dB
        assert!((meter_level(0.0031623) - 0.0).abs() < 1e-3); // -50 dB
        assert!((meter_level(0.1) - 0.75).abs() < 1e-3); // -20 dB
        assert!((meter_level(0.31623) - 1.0).abs() < 1e-3); // -10 dB
    }
}
