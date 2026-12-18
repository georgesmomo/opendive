//! Playback: a gapless queue of PCM chunks (any sample rate, resampled to the sink rate),
//! instant stop (barge-in), idle notification and an "agent is speaking" signal, rendered by a
//! sink: the real output device (cpal), or an in-memory / null / WAV sink for tests and
//! headless runs.

use crate::capture::{device_name as device_name_of, find_device};
use crate::pcm::{Resampler, write_wav_file};
use crate::types::{AudioError, Result};
use cpal::traits::{DeviceTrait, StreamTrait};
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// Fills a mono f32 buffer at the sink's sample rate. Called from the audio thread.
pub type RenderFn = Arc<dyn Fn(&mut [f32]) + Send + Sync>;

/// Where queued audio goes.
pub trait AudioSink: Send {
    /// Opens the output and starts pulling from `render`. Returns the sink sample rate.
    fn start(&mut self, render: RenderFn) -> Result<u32>;
    fn stop(&mut self);
    fn describe(&self) -> String;
}

/// Samples ramped to zero on stop (~4 ms at 16 kHz, ~1.3 ms at 48 kHz): avoids a click.
const STOP_RAMP: usize = 64;
/// The VAD keeps treating the agent as speaking for this long after the last sample (room echo).
pub const ECHO_TAIL: Duration = Duration::from_millis(300);

struct QueueInner {
    rate: u32,
    samples: VecDeque<f32>,
    resamplers: HashMap<u32, Resampler>,
    active: bool,
    last_sample: f32,
    ramp_left: usize,
    last_audio_at: Option<Instant>,
    /// Jitter buffer: playback of a burst starts once this much audio is queued (or after
    /// `prebuffer_wait`), so a TTS stream that arrives in small network chunks does not stutter.
    prebuffer: Duration,
    prebuffer_wait: Duration,
    /// The current burst has started playing.
    primed: bool,
    burst_started: Option<Instant>,
    /// The queue ran dry while a burst was still being fed (cleared when read by the engine).
    starved: u32,
    /// With a jitter buffer: when the queue ran dry. The burst only ends (idle) after
    /// [`DRY_GRACE`] without new audio, so a late network chunk continues the same burst.
    dry_since: Option<Instant>,
    /// Incremented by `stop()`: a chunk resampled across a stop is dropped.
    stops: u64,
}

/// See `QueueInner::dry_since`.
const DRY_GRACE: Duration = Duration::from_millis(250);

/// The playback queue shared between the API (producer) and the sink's audio thread.
pub struct PlaybackQueue {
    inner: Mutex<QueueInner>,
    idle_tx: Mutex<Option<mpsc::Sender<()>>>,
    speaking: AtomicBool,
}

impl PlaybackQueue {
    pub fn new(rate: u32) -> Arc<Self> {
        Arc::new(PlaybackQueue {
            inner: Mutex::new(QueueInner {
                rate,
                samples: VecDeque::new(),
                resamplers: HashMap::new(),
                active: false,
                last_sample: 0.0,
                ramp_left: 0,
                last_audio_at: None,
                prebuffer: Duration::ZERO,
                prebuffer_wait: Duration::ZERO,
                primed: false,
                burst_started: None,
                starved: 0,
                dry_since: None,
                stops: 0,
            }),
            idle_tx: Mutex::new(None),
            speaking: AtomicBool::new(false),
        })
    }

    /// Notified (once per busy→idle transition) when the queue runs dry or is stopped.
    pub fn set_idle_notifier(&self, tx: mpsc::Sender<()>) {
        *self.idle_tx.lock().unwrap() = Some(tx);
    }

    fn notify_idle(&self) {
        if let Some(tx) = self.idle_tx.lock().unwrap().as_ref() {
            let _ = tx.send(());
        }
    }

    pub fn set_rate(&self, rate: u32) {
        let mut q = self.inner.lock().unwrap();
        if q.rate != rate {
            q.rate = rate;
            q.samples.clear();
            q.resamplers.clear();
        }
    }

    pub fn rate(&self) -> u32 {
        self.inner.lock().unwrap().rate
    }

    /// Jitter buffer (see `QueueInner::prebuffer`): start a burst once `ms` of audio is queued,
    /// or `wait_ms` after its first chunk at the latest (short sentences). 0 = play at once.
    pub fn set_prebuffer(&self, ms: u32, wait_ms: u32) {
        let mut q = self.inner.lock().unwrap();
        q.prebuffer = Duration::from_millis(ms as u64);
        q.prebuffer_wait = Duration::from_millis(wait_ms.max(ms) as u64);
    }

    /// Number of times playback ran dry in the middle of a burst since the last call.
    pub fn take_starved(&self) -> u32 {
        std::mem::take(&mut self.inner.lock().unwrap().starved)
    }

    /// Appends mono samples recorded at `rate`. Consecutive chunks at the same rate share one
    /// resampler so streaming TTS plays gaplessly.
    pub fn enqueue(&self, samples: &[f32], rate: u32) {
        if samples.is_empty() {
            return;
        }
        // Resample OUTSIDE the lock: the device callback takes the same lock, and resampling a
        // one-second TTS chunk takes tens of ms in a debug build — long enough for the output to
        // under-run (an audible hole right after the first network chunk of an answer).
        let (out_rate, mut resampler, stops) = {
            let mut q = self.inner.lock().unwrap();
            let out_rate = q.rate;
            let r = (rate != out_rate).then(|| {
                q.resamplers
                    .remove(&rate)
                    .unwrap_or_else(|| Resampler::new(rate, out_rate))
            });
            (out_rate, r, q.stops)
        };
        let converted = match resampler.as_mut() {
            Some(r) => r.process(samples),
            None => samples.to_vec(),
        };
        let mut q = self.inner.lock().unwrap();
        if q.stops != stops || q.rate != out_rate {
            return; // stopped (barge-in) or the sink changed meanwhile: drop this chunk
        }
        if let Some(r) = resampler {
            q.resamplers.insert(rate, r);
        }
        q.samples.extend(converted);
        if !q.active {
            q.primed = false;
            q.burst_started = Some(Instant::now());
        } else if q.dry_since.take().is_some() {
            // The producer was late: the queue ran dry mid-burst. Re-prime so the rest plays as
            // one piece instead of stuttering chunk by chunk.
            q.starved += 1;
            q.primed = false;
            q.burst_started = Some(Instant::now());
        }
        q.active = true;
        q.ramp_left = 0;
        self.speaking.store(true, Ordering::SeqCst);
    }

    /// Drops everything queued; the sink ramps to silence on its next callback (a few ms to a
    /// few tens of ms depending on the device buffer). Returns true if something was playing.
    pub fn stop(&self) -> bool {
        let was_active;
        {
            let mut q = self.inner.lock().unwrap();
            was_active = q.active;
            q.samples.clear();
            for r in q.resamplers.values_mut() {
                r.reset();
            }
            if q.active {
                q.ramp_left = STOP_RAMP;
            }
            q.active = false;
            q.primed = false;
            q.dry_since = None;
            q.stops += 1;
        }
        self.speaking.store(false, Ordering::SeqCst);
        if was_active {
            self.notify_idle();
        }
        was_active
    }

    /// Queued samples not yet rendered.
    pub fn pending(&self) -> usize {
        self.inner.lock().unwrap().samples.len()
    }

    /// True while queued audio is being played, and for [`ECHO_TAIL`] after it.
    pub fn is_speaking(&self) -> bool {
        if self.speaking.load(Ordering::SeqCst) {
            return true;
        }
        let q = self.inner.lock().unwrap();
        q.last_audio_at.is_some_and(|t| t.elapsed() < ECHO_TAIL)
    }

    /// Called by the sink's audio thread.
    pub fn render(&self, out: &mut [f32]) {
        let mut went_idle = false;
        {
            let mut q = self.inner.lock().unwrap();
            let mut i = 0;
            // Ramp down after a stop.
            while q.ramp_left > 0 && i < out.len() {
                let g = q.ramp_left as f32 / (STOP_RAMP + 1) as f32;
                out[i] = q.last_sample * g;
                q.ramp_left -= 1;
                i += 1;
            }
            if q.ramp_left == 0 && i > 0 && q.samples.is_empty() {
                q.last_sample = 0.0;
            }
            // Jitter buffer: hold a new burst back until enough is queued.
            if q.active && !q.primed {
                let need = (q.rate as u128 * q.prebuffer.as_millis() / 1000) as usize;
                let waited = q
                    .burst_started
                    .is_none_or(|t| t.elapsed() >= q.prebuffer_wait);
                if q.samples.len() >= need || waited {
                    q.primed = true;
                } else {
                    for o in &mut out[i..] {
                        *o = 0.0;
                    }
                    return;
                }
            }
            let had_audio = !q.samples.is_empty();
            while i < out.len() {
                match q.samples.pop_front() {
                    Some(s) => {
                        out[i] = s;
                        q.last_sample = s;
                    }
                    None => break,
                }
                i += 1;
            }
            for o in &mut out[i..] {
                *o = 0.0;
            }
            if had_audio {
                q.last_audio_at = Some(Instant::now());
            }
            if q.active && q.samples.is_empty() && !q.prebuffer.is_zero() {
                // Ran dry: end the burst only if nothing new arrives within the grace period.
                let since = *q.dry_since.get_or_insert_with(Instant::now);
                if since.elapsed() < DRY_GRACE {
                    return;
                }
                q.dry_since = None;
            }
            if q.active && q.samples.is_empty() {
                q.active = false;
                q.last_sample = 0.0;
                // Flush resampler state at the end of a stream of chunks.
                q.resamplers.clear();
                went_idle = true;
            }
        }
        if went_idle {
            self.speaking.store(false, Ordering::SeqCst);
            self.notify_idle();
        }
    }
}

// ───────────────────────────── in-memory sink ─────────────────────────────

/// Test / headless sink. Either pulled manually (`pull`) or clocked by a thread in real time.
/// Optionally records what was rendered (and writes it to a WAV file on stop).
#[derive(Clone)]
pub struct MemorySink {
    rate: u32,
    clocked: bool,
    record: bool,
    wav_path: Option<PathBuf>,
    render: Arc<Mutex<Option<RenderFn>>>,
    recorded: Arc<Mutex<Vec<f32>>>,
    running: Arc<AtomicBool>,
    thread: Arc<Mutex<Option<JoinHandle<()>>>>,
}

impl MemorySink {
    /// Manually pulled sink that records everything.
    pub fn manual(rate: u32) -> Self {
        Self::new(rate, false, true, None)
    }
    /// Real-time clocked sink that records everything.
    pub fn clocked(rate: u32) -> Self {
        Self::new(rate, true, true, None)
    }
    /// Real-time clocked sink that discards audio (headless app).
    pub fn null(rate: u32) -> Self {
        Self::new(rate, true, false, None)
    }
    /// Real-time clocked sink that writes what was played to a WAV file when stopped.
    pub fn wav_file(rate: u32, path: PathBuf) -> Self {
        Self::new(rate, true, true, Some(path))
    }

    fn new(rate: u32, clocked: bool, record: bool, wav_path: Option<PathBuf>) -> Self {
        MemorySink {
            rate,
            clocked,
            record,
            wav_path,
            render: Arc::new(Mutex::new(None)),
            recorded: Arc::new(Mutex::new(Vec::new())),
            running: Arc::new(AtomicBool::new(false)),
            thread: Arc::new(Mutex::new(None)),
        }
    }

    /// Renders `n` samples (manual mode) and returns them.
    pub fn pull(&self, n: usize) -> Vec<f32> {
        let mut buf = vec![0.0; n];
        if let Some(r) = self.render.lock().unwrap().as_ref() {
            r(&mut buf);
        }
        if self.record {
            self.recorded.lock().unwrap().extend_from_slice(&buf);
        }
        buf
    }

    pub fn recorded(&self) -> Vec<f32> {
        self.recorded.lock().unwrap().clone()
    }

    pub fn clear_recorded(&self) {
        self.recorded.lock().unwrap().clear();
    }

    pub fn is_started(&self) -> bool {
        self.render.lock().unwrap().is_some()
    }
}

impl AudioSink for MemorySink {
    fn start(&mut self, render: RenderFn) -> Result<u32> {
        *self.render.lock().unwrap() = Some(render);
        if self.clocked && !self.running.swap(true, Ordering::SeqCst) {
            let me = self.clone();
            let h = std::thread::Builder::new()
                .name("od-audio-memsink".into())
                .spawn(move || {
                    let block = (me.rate / 100) as usize; // 10 ms
                    let start = Instant::now();
                    let mut n = 0u32;
                    while me.running.load(Ordering::SeqCst) {
                        me.pull(block);
                        n += 1;
                        let due = start + Duration::from_millis(10) * n;
                        let now = Instant::now();
                        if due > now {
                            std::thread::sleep(due - now);
                        }
                    }
                })
                .map_err(AudioError::Io)?;
            *self.thread.lock().unwrap() = Some(h);
        }
        Ok(self.rate)
    }

    fn stop(&mut self) {
        self.running.store(false, Ordering::SeqCst);
        if let Some(h) = self.thread.lock().unwrap().take() {
            let _ = h.join();
        }
        *self.render.lock().unwrap() = None;
        if let Some(p) = &self.wav_path {
            let rec = self.recorded.lock().unwrap();
            if let Err(e) = write_wav_file(p, &rec, self.rate) {
                log::warn!("od-audio: cannot write {}: {e}", p.display());
            }
        }
    }

    fn describe(&self) -> String {
        match (&self.wav_path, self.record, self.clocked) {
            (Some(p), _, _) => format!("WAV sink {}", p.display()),
            (None, false, _) => "null sink".into(),
            (None, true, true) => "memory sink (clocked)".into(),
            (None, true, false) => "memory sink (manual)".into(),
        }
    }
}

// ───────────────────────────── real device ─────────────────────────────

/// The real output device through cpal. The stream lives on its own thread.
pub struct DeviceSink {
    device_id: Option<String>,
    stop_tx: Option<mpsc::Sender<()>>,
    thread: Option<JoinHandle<()>>,
    /// Stream errors (under-runs) since the stream opened; reported when it closes.
    errors: Arc<std::sync::atomic::AtomicU32>,
}

impl DeviceSink {
    pub fn new(device_id: Option<String>) -> Self {
        DeviceSink {
            device_id,
            stop_tx: None,
            thread: None,
            errors: Arc::new(std::sync::atomic::AtomicU32::new(0)),
        }
    }
}

fn build_output<T>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    render: RenderFn,
    errors: Arc<std::sync::atomic::AtomicU32>,
) -> Result<cpal::Stream>
where
    T: cpal::SizedSample + cpal::FromSample<f32>,
{
    let channels = config.channels as usize;
    let mut mono: Vec<f32> = Vec::new();
    device
        .build_output_stream::<T, _, _>(
            config,
            move |data: &mut [T], _| {
                let frames = data.len() / channels.max(1);
                mono.resize(frames, 0.0);
                render(&mut mono);
                for (frame, &s) in data.chunks_mut(channels.max(1)).zip(mono.iter()) {
                    let v: T = cpal::Sample::from_sample(s.clamp(-1.0, 1.0));
                    for c in frame.iter_mut() {
                        *c = v;
                    }
                }
            },
            move |e| {
                // One line per stream, then counted (the old code logged ~30 lines per answer).
                if errors.fetch_add(1, Ordering::Relaxed) == 0 {
                    log::warn!("od-audio: output stream error: {e}");
                }
            },
            None,
        )
        .map_err(|e| AudioError::Device(e.to_string()))
}

impl AudioSink for DeviceSink {
    fn start(&mut self, render: RenderFn) -> Result<u32> {
        self.stop();
        let (ready_tx, ready_rx) = mpsc::channel::<Result<u32>>();
        let (stop_tx, stop_rx) = mpsc::channel::<()>();
        let id = self.device_id.clone();
        self.errors.store(0, Ordering::Relaxed);
        let errors = self.errors.clone();
        let thread = std::thread::Builder::new()
            .name("od-audio-out".into())
            .spawn(move || {
                let open = || -> Result<(cpal::Stream, u32)> {
                    let device = find_device(id.as_deref(), false)?;
                    let sup = device
                        .default_output_config()
                        .map_err(|e| AudioError::Device(e.to_string()))?;
                    let mut config: cpal::StreamConfig = sup.config();
                    // Device buffer: ~83 ms periods (cpal uses 2 periods: ~170 ms in all). The
                    // former 10 ms (`rate / 100`: 480 frames, 20 ms in all) under-ran constantly
                    // through PipeWire's ALSA plugin ("buffer underrun" ×30 per answer, choppy
                    // speech) while the webview kept the CPU busy; 40 ms periods still under-ran
                    // 3 times when the stream started (measured on the PipeWire test rig: 80-107 ms
                    // holes in the recording). Barge-in stops within one buffer (≤ 170 ms).
                    config.buffer_size = match sup.buffer_size() {
                        cpal::SupportedBufferSize::Range { min, max } => {
                            cpal::BufferSize::Fixed((config.sample_rate / 12).clamp(*min, *max))
                        }
                        cpal::SupportedBufferSize::Unknown => cpal::BufferSize::Default,
                    };
                    let rate = config.sample_rate;
                    log::info!(
                        "od-audio: opening output {} @ {} Hz, {} ch, {:?}, buffer {:?}",
                        device_name_of(&device),
                        rate,
                        config.channels,
                        sup.sample_format(),
                        config.buffer_size
                    );
                    let e = errors.clone();
                    let build = |cfg: cpal::StreamConfig| match sup.sample_format() {
                        cpal::SampleFormat::F32 => {
                            build_output::<f32>(&device, cfg, render.clone(), e.clone())
                        }
                        cpal::SampleFormat::I16 => {
                            build_output::<i16>(&device, cfg, render.clone(), e.clone())
                        }
                        cpal::SampleFormat::I32 => {
                            build_output::<i32>(&device, cfg, render.clone(), e.clone())
                        }
                        cpal::SampleFormat::U16 => {
                            build_output::<u16>(&device, cfg, render.clone(), e.clone())
                        }
                        cpal::SampleFormat::F64 => {
                            build_output::<f64>(&device, cfg, render.clone(), e.clone())
                        }
                        other => Err(AudioError::Device(format!(
                            "unsupported sample format {other}"
                        ))),
                    };
                    let stream = match build(config) {
                        Ok(s) => s,
                        Err(_) => build(cpal::StreamConfig {
                            buffer_size: cpal::BufferSize::Default,
                            ..config
                        })?,
                    };
                    stream
                        .play()
                        .map_err(|e| AudioError::Device(e.to_string()))?;
                    Ok((stream, rate))
                };
                match open() {
                    Ok((stream, rate)) => {
                        let _ = ready_tx.send(Ok(rate));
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
            Ok(Ok(rate)) => {
                self.stop_tx = Some(stop_tx);
                self.thread = Some(thread);
                Ok(rate)
            }
            Ok(Err(e)) => {
                let _ = thread.join();
                Err(e)
            }
            Err(_) => Err(AudioError::Device(
                "the audio output did not open within 5 s".into(),
            )),
        }
    }

    fn stop(&mut self) {
        if let Some(tx) = self.stop_tx.take() {
            let _ = tx.send(());
        }
        if let Some(t) = self.thread.take() {
            let _ = t.join();
            let n = self.errors.swap(0, Ordering::Relaxed);
            if n > 0 {
                log::warn!("od-audio: the output stream reported {n} under-run(s) while open");
            }
        }
    }

    fn describe(&self) -> String {
        format!(
            "audio output {}",
            self.device_id.as_deref().unwrap_or("(default)")
        )
    }
}

impl Drop for DeviceSink {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(n: usize, rate: u32) -> Vec<f32> {
        (0..n)
            .map(|i| 0.5 * (2.0 * std::f32::consts::PI * 300.0 * i as f32 / rate as f32).sin())
            .collect()
    }

    fn setup(rate: u32) -> (Arc<PlaybackQueue>, MemorySink, mpsc::Receiver<()>) {
        let q = PlaybackQueue::new(rate);
        let (tx, rx) = mpsc::channel();
        q.set_idle_notifier(tx);
        let mut sink = MemorySink::manual(rate);
        let q2 = q.clone();
        sink.start(Arc::new(move |out: &mut [f32]| q2.render(out)))
            .unwrap();
        (q, sink, rx)
    }

    #[test]
    fn queue_plays_in_order_gaplessly_and_signals_idle() {
        let (q, sink, idle) = setup(16000);
        let a = tone(1600, 16000);
        let b = tone(800, 16000);
        q.enqueue(&a, 16000);
        q.enqueue(&b, 16000);
        assert!(q.is_speaking());
        let mut got = Vec::new();
        for _ in 0..30 {
            got.extend(sink.pull(160));
        }
        assert_eq!(&got[..1600], &a[..]);
        assert_eq!(&got[1600..2400], &b[..]);
        assert!(got[2400..].iter().all(|&s| s == 0.0));
        assert!(idle.try_recv().is_ok(), "idle notified");
        assert!(idle.try_recv().is_err(), "only once");
        std::thread::sleep(ECHO_TAIL + Duration::from_millis(50));
        assert!(!q.is_speaking());
    }

    #[test]
    fn chunks_at_other_rates_are_resampled_continuously() {
        let (q, sink, _idle) = setup(48000);
        // 24 kHz stream split in odd chunks: output must be a clean continuous tone.
        let src = tone(24000, 24000);
        for c in src.chunks(997) {
            q.enqueue(c, 24000);
        }
        let mut got = Vec::new();
        while q.pending() > 0 {
            got.extend(sink.pull(480));
        }
        assert!((got.len() as i64 - 48000).abs() < 600, "{}", got.len());
        // No discontinuities: max sample-to-sample jump of a 300 Hz tone at 48 kHz is ~0.02.
        let max_jump = got[100..got.len() - 600]
            .windows(2)
            .map(|w| (w[1] - w[0]).abs())
            .fold(0.0, f32::max);
        assert!(max_jump < 0.03, "jump {max_jump}");
    }

    #[test]
    fn stop_silences_quickly_and_drops_queue() {
        let (q, sink, idle) = setup(48000);
        q.enqueue(&tone(48000 * 3, 48000), 48000);
        sink.pull(480); // 10 ms played
        let t = Instant::now();
        assert!(q.stop());
        assert!(t.elapsed() < Duration::from_millis(5));
        assert_eq!(q.pending(), 0);
        assert!(!q.is_speaking() || q.pending() == 0);
        assert!(idle.try_recv().is_ok());
        // Next device buffer: a ≤64-sample ramp then silence.
        let next = sink.pull(480);
        assert!(next[64..].iter().all(|&s| s == 0.0));
        assert!(
            next[..64]
                .windows(2)
                .all(|w| w[1].abs() <= w[0].abs() + 1e-6)
        );
        assert!(!q.stop(), "second stop is a no-op");
        // Playback works again after a stop.
        q.enqueue(&tone(480, 48000), 48000);
        assert!(sink.pull(480).iter().any(|&s| s != 0.0));
    }

    #[test]
    fn jitter_buffer_waits_for_enough_audio_then_plays_late_chunks_in_one_burst() {
        let (q, sink, idle) = setup(16000);
        q.set_prebuffer(250, 400);
        // 100 ms queued: below the 250 ms prebuffer → silence, still active (not idle).
        q.enqueue(&tone(1600, 16000), 16000);
        assert!(sink.pull(160).iter().all(|&s| s == 0.0));
        assert!(idle.try_recv().is_err());
        // Up to 300 ms queued → plays.
        q.enqueue(&tone(3200, 16000), 16000);
        let mut got = Vec::new();
        for _ in 0..30 {
            got.extend(sink.pull(160)); // 300 ms rendered: everything queued
        }
        assert!(got.iter().filter(|&&s| s != 0.0).count() > 4500);
        // Ran dry: within the grace period the burst is not over …
        assert!(idle.try_recv().is_err(), "idle during the grace period");
        assert!(q.is_speaking());
        // … a late chunk counts as a starvation and re-primes instead of starting a new burst.
        q.enqueue(&tone(4800, 16000), 16000);
        assert_eq!(q.take_starved(), 1);
        std::thread::sleep(DRY_GRACE + Duration::from_millis(30));
        for _ in 0..40 {
            sink.pull(160);
        }
        std::thread::sleep(DRY_GRACE + Duration::from_millis(30));
        sink.pull(160);
        assert!(idle.try_recv().is_ok(), "idle after the grace period");
    }

    #[test]
    fn jitter_buffer_plays_a_short_sentence_after_the_wait() {
        let (q, sink, _idle) = setup(16000);
        q.set_prebuffer(100, 100);
        q.enqueue(&tone(800, 16000), 16000); // 50 ms only
        assert!(sink.pull(160).iter().all(|&s| s == 0.0));
        std::thread::sleep(Duration::from_millis(130));
        assert!(sink.pull(160).iter().any(|&s| s != 0.0));
    }

    #[test]
    fn clocked_sink_plays_in_real_time() {
        let q = PlaybackQueue::new(16000);
        let (tx, idle) = mpsc::channel();
        q.set_idle_notifier(tx);
        let mut sink = MemorySink::clocked(16000);
        let q2 = q.clone();
        sink.start(Arc::new(move |out: &mut [f32]| q2.render(out)))
            .unwrap();
        let t = Instant::now();
        q.enqueue(&tone(4000, 16000), 16000); // 250 ms
        idle.recv_timeout(Duration::from_secs(2)).unwrap();
        let el = t.elapsed();
        assert!(
            el >= Duration::from_millis(230) && el < Duration::from_millis(600),
            "{el:?}"
        );
        sink.stop();
        assert!(sink.recorded().iter().filter(|&&s| s != 0.0).count() > 3900);
    }
}
