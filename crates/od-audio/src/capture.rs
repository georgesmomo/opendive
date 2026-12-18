//! Audio sources: the microphone (cpal) or a WAV file / in-memory buffer (tests, headless runs).
//!
//! A source pushes mono f32 blocks at its native rate into a channel; the capture pipeline in
//! `engine.rs` resamples to 16 kHz, meters, runs the VAD and emits events.

use crate::pcm::{downmix, read_wav_file};
use crate::types::{AudioDevice, AudioError, Result};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::thread::JoinHandle;
use std::time::Duration;

pub enum SourceMsg {
    /// Mono samples at `rate`.
    Samples {
        rate: u32,
        data: Vec<f32>,
    },
    /// The source ended (end of file). The pipeline flushes the VAD.
    End,
    Error(String),
}

pub type SourceTx = mpsc::Sender<SourceMsg>;

/// Where captured audio comes from.
pub trait AudioSource: Send {
    /// Starts producing. Returns once the source is running (or failed to open).
    fn start(&mut self, tx: SourceTx) -> Result<()>;
    /// Stops producing; idempotent.
    fn stop(&mut self);
    fn describe(&self) -> String;
}

// ───────────────────────────── devices ─────────────────────────────

pub(crate) fn device_name(d: &cpal::Device) -> String {
    d.description()
        .map(|x| x.name().to_string())
        .unwrap_or_else(|_| d.to_string())
}

fn device_id(d: &cpal::Device) -> Option<String> {
    d.id().ok().map(|id| id.to_string())
}

/// Lists capture devices. Blocks ~10–300 ms (backend enumeration).
pub fn list_input_devices() -> Result<Vec<AudioDevice>> {
    let host = cpal::default_host();
    let default_id = host.default_input_device().and_then(|d| device_id(&d));
    let devices = host
        .input_devices()
        .map_err(|e| AudioError::Device(e.to_string()))?;
    Ok(devices
        .filter_map(|d| {
            let id = device_id(&d)?;
            Some(AudioDevice {
                default: Some(&id) == default_id.as_ref(),
                name: device_name(&d),
                id,
            })
        })
        .collect())
}

/// Lists playback devices. Blocks ~10–300 ms.
pub fn list_output_devices() -> Result<Vec<AudioDevice>> {
    let host = cpal::default_host();
    let default_id = host.default_output_device().and_then(|d| device_id(&d));
    let devices = host
        .output_devices()
        .map_err(|e| AudioError::Device(e.to_string()))?;
    Ok(devices
        .filter_map(|d| {
            let id = device_id(&d)?;
            Some(AudioDevice {
                default: Some(&id) == default_id.as_ref(),
                name: device_name(&d),
                id,
            })
        })
        .collect())
}

pub(crate) fn find_device(id: Option<&str>, input: bool) -> Result<cpal::Device> {
    let host = cpal::default_host();
    let fallback = || {
        if input {
            host.default_input_device()
        } else {
            host.default_output_device()
        }
    };
    let kind = if input { "microphone" } else { "audio output" };
    match id.filter(|s| !s.is_empty()) {
        None => fallback().ok_or_else(|| AudioError::Device(format!("no default {kind} found"))),
        Some(id) => {
            if let Ok(parsed) = id.parse::<cpal::DeviceId>() {
                if let Some(d) = host.device_by_id(&parsed) {
                    return Ok(d);
                }
            }
            // The device may have been unplugged: fall back to the default one.
            log::warn!("od-audio: {kind} \"{id}\" not found, using the default device");
            fallback().ok_or_else(|| AudioError::Device(format!("{kind} \"{id}\" not found")))
        }
    }
}

// ───────────────────────────── microphone ─────────────────────────────

/// Microphone through cpal (ALSA/PipeWire on Linux, CoreAudio on macOS, WASAPI on Windows).
/// The cpal stream lives on its own thread (streams are not `Send` on every backend).
pub struct MicSource {
    device_id: Option<String>,
    /// "<device name> @ <rate> Hz" once opened.
    opened: Option<String>,
    stop_tx: Option<mpsc::Sender<()>>,
    thread: Option<JoinHandle<()>>,
}

impl MicSource {
    pub fn new(device_id: Option<String>) -> Self {
        MicSource {
            device_id,
            opened: None,
            stop_tx: None,
            thread: None,
        }
    }
}

fn build_input<T>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    tx: SourceTx,
) -> Result<cpal::Stream>
where
    T: cpal::SizedSample,
    f32: cpal::FromSample<T>,
{
    let channels = config.channels as usize;
    let rate = config.sample_rate;
    let err_tx = tx.clone();
    device
        .build_input_stream::<T, _, _>(
            config,
            move |data: &[T], _| {
                let f: Vec<f32> = data
                    .iter()
                    .map(|s| cpal::Sample::to_sample::<f32>(*s))
                    .collect();
                let _ = tx.send(SourceMsg::Samples {
                    rate,
                    data: downmix(&f, channels),
                });
            },
            move |e| {
                let _ = err_tx.send(SourceMsg::Error(e.to_string()));
            },
            None,
        )
        .map_err(|e| AudioError::Device(e.to_string()))
}

impl AudioSource for MicSource {
    fn start(&mut self, tx: SourceTx) -> Result<()> {
        self.stop();
        let (ready_tx, ready_rx) = mpsc::channel::<Result<String>>();
        let (stop_tx, stop_rx) = mpsc::channel::<()>();
        let id = self.device_id.clone();
        let thread = std::thread::Builder::new()
            .name("od-audio-mic".into())
            .spawn(move || {
                let open = || -> Result<(cpal::Stream, String)> {
                    let device = find_device(id.as_deref(), true)?;
                    let sup = device
                        .default_input_config()
                        .map_err(|e| AudioError::Device(e.to_string()))?;
                    let config: cpal::StreamConfig = sup.config();
                    let stream = match sup.sample_format() {
                        cpal::SampleFormat::F32 => build_input::<f32>(&device, config, tx)?,
                        cpal::SampleFormat::I16 => build_input::<i16>(&device, config, tx)?,
                        cpal::SampleFormat::I32 => build_input::<i32>(&device, config, tx)?,
                        cpal::SampleFormat::U16 => build_input::<u16>(&device, config, tx)?,
                        cpal::SampleFormat::U8 => build_input::<u8>(&device, config, tx)?,
                        cpal::SampleFormat::I8 => build_input::<i8>(&device, config, tx)?,
                        cpal::SampleFormat::F64 => build_input::<f64>(&device, config, tx)?,
                        other => {
                            return Err(AudioError::Device(format!(
                                "unsupported sample format {other}"
                            )));
                        }
                    };
                    stream
                        .play()
                        .map_err(|e| AudioError::Device(e.to_string()))?;
                    // Logged once per capture: what the next manual test needs to know about the
                    // device (a "garbage transcript" report starts here).
                    Ok((
                        stream,
                        format!(
                            "{} @ {} Hz, {} ch, {:?} (device id {})",
                            device_name(&device),
                            sup.sample_rate(),
                            sup.channels(),
                            sup.sample_format(),
                            device_id(&device).unwrap_or_else(|| "?".into())
                        ),
                    ))
                };
                match open() {
                    Ok((stream, desc)) => {
                        let _ = ready_tx.send(Ok(desc));
                        let _ = stop_rx.recv();
                        drop(stream);
                    }
                    Err(e) => {
                        let _ = ready_tx.send(Err(e));
                    }
                }
            })
            .map_err(AudioError::Io)?;
        match ready_rx.recv_timeout(Duration::from_secs(5)) {
            Ok(Ok(desc)) => {
                log::info!("od-audio: capturing from {desc}");
                self.opened = Some(desc);
                self.stop_tx = Some(stop_tx);
                self.thread = Some(thread);
                Ok(())
            }
            Ok(Err(e)) => {
                let _ = thread.join();
                Err(e)
            }
            Err(_) => Err(AudioError::Device(
                "the microphone did not open within 5 s".into(),
            )),
        }
    }

    fn stop(&mut self) {
        if let Some(tx) = self.stop_tx.take() {
            let _ = tx.send(());
        }
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }

    fn describe(&self) -> String {
        match &self.opened {
            Some(d) => d.clone(),
            None => format!(
                "microphone {}",
                self.device_id.as_deref().unwrap_or("(default)")
            ),
        }
    }
}

impl Drop for MicSource {
    fn drop(&mut self) {
        self.stop();
    }
}

// ───────────────────────────── file / buffer ─────────────────────────────

/// Feeds a WAV file or a sample buffer as if it were a microphone. Used by every test and by
/// headless end-to-end runs (`OPENDIVE_AUDIO_INPUT_WAV`).
pub struct BufferSource {
    samples: Arc<Vec<f32>>,
    rate: u32,
    /// Pace blocks in real time (true for the app, false = as fast as possible for tests).
    pub realtime: bool,
    /// Block length in ms.
    pub block_ms: u32,
    /// Silence appended after the audio so the VAD sees the end of speech.
    pub trailing_silence_ms: u32,
    /// Silence before the audio.
    pub leading_silence_ms: u32,
    label: String,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl BufferSource {
    pub fn from_samples(samples: Vec<f32>, rate: u32) -> Self {
        BufferSource {
            samples: Arc::new(samples),
            rate,
            realtime: false,
            block_ms: 20,
            trailing_silence_ms: 1500,
            leading_silence_ms: 300,
            label: "buffer".into(),
            stop: Arc::new(AtomicBool::new(false)),
            thread: None,
        }
    }

    pub fn from_wav(path: impl Into<PathBuf>) -> Result<Self> {
        let path = path.into();
        let (samples, rate) = read_wav_file(&path)?;
        let mut s = Self::from_samples(samples, rate);
        s.label = format!("WAV file {}", path.display());
        Ok(s)
    }

    pub fn realtime(mut self, on: bool) -> Self {
        self.realtime = on;
        self
    }
}

impl AudioSource for BufferSource {
    fn start(&mut self, tx: SourceTx) -> Result<()> {
        self.stop();
        self.stop.store(false, Ordering::SeqCst);
        let stop = self.stop.clone();
        let samples = self.samples.clone();
        let rate = self.rate;
        let block = ((rate as u64 * self.block_ms as u64) / 1000).max(1) as usize;
        let realtime = self.realtime;
        let lead = (rate as u64 * self.leading_silence_ms as u64 / 1000) as usize;
        let trail = (rate as u64 * self.trailing_silence_ms as u64 / 1000) as usize;
        let block_dur = Duration::from_millis(self.block_ms as u64);
        self.thread = Some(
            std::thread::Builder::new()
                .name("od-audio-file".into())
                .spawn(move || {
                    let total = lead + samples.len() + trail;
                    let start = std::time::Instant::now();
                    let mut pos = 0usize;
                    let mut n_block = 0u32;
                    while pos < total {
                        if stop.load(Ordering::SeqCst) {
                            return;
                        }
                        let end = (pos + block).min(total);
                        let data: Vec<f32> = (pos..end)
                            .map(|i| {
                                if i >= lead && i - lead < samples.len() {
                                    samples[i - lead]
                                } else {
                                    0.0
                                }
                            })
                            .collect();
                        if tx.send(SourceMsg::Samples { rate, data }).is_err() {
                            return;
                        }
                        pos = end;
                        n_block += 1;
                        if realtime {
                            let due = start + block_dur * n_block;
                            let now = std::time::Instant::now();
                            if due > now {
                                std::thread::sleep(due - now);
                            }
                        }
                    }
                    let _ = tx.send(SourceMsg::End);
                })
                .map_err(AudioError::Io)?,
        );
        Ok(())
    }

    fn stop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }

    fn describe(&self) -> String {
        self.label.clone()
    }
}

impl Drop for BufferSource {
    fn drop(&mut self) {
        self.stop();
    }
}
