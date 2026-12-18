//! The `Audio` handle: everything `AudioApi` needs, behind one `Send + Sync` object.

use crate::capture::{
    AudioSource, BufferSource, MicSource, SourceMsg, list_input_devices, list_output_devices,
};
use crate::condition::InputConditioner;
use crate::isolation::{ActivityMeter, Decimate3, IsolationLevel, Isolator, SegmentStats};
use crate::models::{DEFAULT_STT, DEFAULT_TTS, DEFAULT_VAD, ModelManager};
use crate::pcm::{
    Resampler, SPEECH_RATE, dbfs, decode_chunk, encode_chunk, meter_level, resample, rms,
};
use crate::playback::{AudioSink, DeviceSink, MemorySink, PlaybackQueue};
use crate::probe::{InputProbe, LevelMeter, probe_source};
use crate::stt::LocalStt;
use crate::tts::LocalTts;
use crate::types::*;
use crate::vad::{Segmenter, VadConfig, VadEvent, make_detector};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread::JoinHandle;
use std::time::Duration;

/// Receives every [`AudioEvent`], in order, on a dedicated dispatcher thread (never on an
/// audio thread). The Tauri layer emits `od://audio/<event.name()>` with `event.payload()`.
pub type EventCallback = Arc<dyn Fn(AudioEvent) + Send + Sync>;

pub type SourceFactory = Box<dyn Fn(&CaptureOptions) -> Result<Box<dyn AudioSource>> + Send + Sync>;
pub type SinkFactory = Box<dyn Fn(Option<&str>) -> Box<dyn AudioSink> + Send + Sync>;

/// Env var: capture from this WAV (real-time paced) instead of the microphone.
pub const ENV_INPUT_WAV: &str = "OPENDIVE_AUDIO_INPUT_WAV";
/// Env var: `null` = discard playback, `wav:/path/out.wav` = write playback to a file,
/// `device` (default) = speakers.
pub const ENV_OUTPUT: &str = "OPENDIVE_AUDIO_OUTPUT";

#[derive(Clone, Debug, PartialEq)]
pub enum OutputMode {
    Device,
    Null,
    Wav(PathBuf),
}

#[derive(Clone, Debug)]
pub struct AudioConfig {
    /// Where local models live (e.g. `<app data dir>/models`).
    pub models_dir: PathBuf,
    /// Default local STT / TTS / VAD models (catalogue ids).
    pub stt_model: String,
    pub tts_model: String,
    pub vad_model: String,
    pub vad: VadConfig,
    /// Threads per local model (Whisper / TTS). Default: half the cores, 2..=4.
    pub num_threads: i32,
    /// `Some` = capture from this WAV instead of the mic (see [`ENV_INPUT_WAV`]).
    pub input_wav: Option<PathBuf>,
    pub output: OutputMode,
}

impl AudioConfig {
    pub fn new(models_dir: impl Into<PathBuf>) -> Self {
        let cores = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4) as i32;
        AudioConfig {
            models_dir: models_dir.into(),
            stt_model: DEFAULT_STT.into(),
            tts_model: DEFAULT_TTS.into(),
            vad_model: DEFAULT_VAD.into(),
            vad: VadConfig::default(),
            num_threads: (cores / 2).clamp(2, 4),
            input_wav: None,
            output: OutputMode::Device,
        }
    }

    /// Applies [`ENV_INPUT_WAV`] / [`ENV_OUTPUT`] (headless end-to-end runs).
    pub fn with_env(mut self) -> Self {
        if let Some(p) = std::env::var_os(ENV_INPUT_WAV).filter(|p| !p.is_empty()) {
            self.input_wav = Some(PathBuf::from(p));
        }
        if let Ok(v) = std::env::var(ENV_OUTPUT) {
            self.output = match v.trim() {
                "null" | "none" => OutputMode::Null,
                s if s.starts_with("wav:") => OutputMode::Wav(PathBuf::from(&s[4..])),
                _ => OutputMode::Device,
            };
        }
        self
    }
}

/// The output device is closed after this long without anything to play.
pub const OUTPUT_IDLE_CLOSE: Duration = Duration::from_secs(2);
/// Jitter buffer of the device output (see `PlaybackQueue::set_prebuffer`).
const DEVICE_PREBUFFER_MS: u32 = 250;
const DEVICE_PREBUFFER_WAIT_MS: u32 = 400;

fn close_output_if_idle(inner: &Inner) {
    let mut out = inner.output.lock().unwrap();
    if out.sink.is_none()
        || !out.is_device
        || inner.queue.pending() > 0
        || inner.queue.is_speaking()
    {
        return;
    }
    if let Some(mut s) = out.sink.take() {
        s.stop();
        let starved = inner.queue.take_starved();
        log::info!(
            "od-audio: output closed after {} ms idle (playback ran dry {starved}× mid-sentence since it opened)",
            OUTPUT_IDLE_CLOSE.as_millis()
        );
    }
}

struct Capture {
    source: Box<dyn AudioSource>,
    stop: Arc<AtomicBool>,
    worker: JoinHandle<()>,
}

struct Output {
    sink: Option<Box<dyn AudioSink>>,
    device_id: Option<String>,
    /// The open sink is the real device (closed when idle; test sinks stay open).
    is_device: bool,
}

struct Inner {
    cfg: Mutex<AudioConfig>,
    events: Mutex<mpsc::Sender<AudioEvent>>,
    models: ModelManager,
    stt: LocalStt,
    tts: LocalTts,
    capture: Mutex<Option<Capture>>,
    output: Mutex<Output>,
    queue: Arc<PlaybackQueue>,
    vad_cfg: Arc<Mutex<VadConfig>>,
    vad_version: Arc<AtomicU64>,
    source_factory: Mutex<Option<SourceFactory>>,
    sink_factory: Mutex<Option<SinkFactory>>,
}

/// Native audio service. Cheap to clone (`Arc`), `Send + Sync`.
///
/// Blocking behaviour (call the slow ones from a worker thread / `spawn_blocking`):
/// - `input_devices` / `output_devices`: 10–300 ms (backend enumeration).
/// - `start_capture`: until the device is open, typically < 300 ms (≤ 5 s timeout).
/// - `stop_capture`: < 50 ms.
/// - `play`: decode + resample, ~1 ms per second of audio; the first call opens the output
///   device (~100 ms). Returns when queued, not when played.
/// - `stop_playback`: immediate; audio goes silent at the next device callback (≈10–20 ms).
/// - `local_transcribe` / `local_synthesize`: model load on first use (0.2–2 s) then
///   real-time factor × duration (see README in the crate docs). **Never on the UI thread.**
/// - `download_local_model`: the whole download (seconds to minutes).
/// - `local_models`, `is_speaking`, setters: immediate.
#[derive(Clone)]
pub struct Audio {
    inner: Arc<Inner>,
}

impl Audio {
    pub fn new(config: AudioConfig, on_event: EventCallback) -> Self {
        let (tx, rx) = mpsc::channel::<AudioEvent>();
        std::thread::Builder::new()
            .name("od-audio-events".into())
            .spawn(move || {
                for e in rx {
                    on_event(e);
                }
            })
            .expect("spawn od-audio event thread");

        let models = ModelManager::new(&config.models_dir);
        let ptx = tx.clone();
        models.set_progress_callback(Arc::new(move |s| {
            let _ = ptx.send(AudioEvent::ModelProgress(s));
        }));

        let queue = PlaybackQueue::new(48_000);
        let (idle_tx, idle_rx) = mpsc::channel::<()>();
        queue.set_idle_notifier(idle_tx);
        let itx = tx.clone();

        let threads = config.num_threads;
        let vad = config.vad.clone();
        let audio = Audio {
            inner: Arc::new(Inner {
                cfg: Mutex::new(config),
                events: Mutex::new(tx),
                models,
                stt: LocalStt::new(threads),
                tts: LocalTts::new(threads),
                capture: Mutex::new(None),
                output: Mutex::new(Output {
                    sink: None,
                    device_id: None,
                    is_device: false,
                }),
                queue,
                vad_cfg: Arc::new(Mutex::new(vad)),
                vad_version: Arc::new(AtomicU64::new(0)),
                source_factory: Mutex::new(None),
                sink_factory: Mutex::new(None),
            }),
        };
        // Playback went idle → `PlaybackIdle`, and the output device is released after
        // OUTPUT_IDLE_CLOSE of silence (an open PipeWire stream keeps the sound card awake and
        // shows the app as "playing" while it says nothing).
        let weak = Arc::downgrade(&audio.inner);
        std::thread::Builder::new()
            .name("od-audio-idle".into())
            .spawn(move || {
                let mut close_at: Option<std::time::Instant> = None;
                loop {
                    let wait = close_at
                        .map(|t| t.saturating_duration_since(std::time::Instant::now()))
                        .unwrap_or(Duration::from_secs(3600));
                    match idle_rx.recv_timeout(wait) {
                        Ok(()) => {
                            if itx.send(AudioEvent::PlaybackIdle).is_err() {
                                break;
                            }
                            close_at = Some(std::time::Instant::now() + OUTPUT_IDLE_CLOSE);
                        }
                        Err(mpsc::RecvTimeoutError::Timeout) => {
                            close_at = None;
                            match weak.upgrade() {
                                Some(inner) => close_output_if_idle(&inner),
                                None => break,
                            }
                        }
                        Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    }
                }
            })
            .expect("spawn od-audio idle thread");
        audio
    }

    /// Replaces how capture sources are created (tests).
    pub fn set_source_factory(&self, f: SourceFactory) {
        *self.inner.source_factory.lock().unwrap() = Some(f);
    }

    /// Replaces how the output sink is created (tests). Takes effect at the next sink open.
    pub fn set_sink_factory(&self, f: SinkFactory) {
        let mut out = self.inner.output.lock().unwrap();
        if let Some(mut s) = out.sink.take() {
            s.stop();
        }
        *self.inner.sink_factory.lock().unwrap() = Some(f);
    }

    pub fn models(&self) -> &ModelManager {
        &self.inner.models
    }

    pub fn config(&self) -> AudioConfig {
        self.inner.cfg.lock().unwrap().clone()
    }

    pub fn set_default_models(&self, stt: Option<String>, tts: Option<String>) {
        let mut c = self.inner.cfg.lock().unwrap();
        if let Some(s) = stt {
            c.stt_model = s;
        }
        if let Some(t) = tts {
            c.tts_model = t;
        }
    }

    // ───────────── devices ─────────────

    pub fn input_devices(&self) -> Result<Vec<AudioDevice>> {
        list_input_devices()
    }

    pub fn output_devices(&self) -> Result<Vec<AudioDevice>> {
        list_output_devices()
    }

    // ───────────── capture + VAD ─────────────

    /// Live VAD tuning (`VoiceSettings.endOfSpeechMs`…); applies to a running capture.
    pub fn set_vad_config(&self, cfg: VadConfig) {
        *self.inner.vad_cfg.lock().unwrap() = cfg;
        self.inner.vad_version.fetch_add(1, Ordering::SeqCst);
    }

    pub fn set_end_of_speech_ms(&self, ms: u32) {
        let mut c = self.inner.vad_cfg.lock().unwrap().clone();
        c.end_of_speech_ms = ms.clamp(200, 5000);
        self.set_vad_config(c);
    }

    pub fn vad_config(&self) -> VadConfig {
        self.inner.vad_cfg.lock().unwrap().clone()
    }

    /// Live change of the voice isolation (running capture and microphone probe).
    pub fn set_isolation(&self, level: IsolationLevel) {
        let mut c = self.vad_config();
        if c.isolation != level {
            c.isolation = level;
            self.set_vad_config(c);
        }
    }

    pub fn is_capturing(&self) -> bool {
        self.inner.capture.lock().unwrap().is_some()
    }

    fn make_source(&self, opts: &CaptureOptions) -> Result<Box<dyn AudioSource>> {
        let f = self.inner.source_factory.lock().unwrap();
        if let Some(f) = f.as_ref() {
            f(opts)
        } else if let Some(wav) = self.inner.cfg.lock().unwrap().input_wav.clone() {
            Ok(Box::new(BufferSource::from_wav(wav)?.realtime(true)))
        } else {
            Ok(Box::new(MicSource::new(opts.device_id.clone())))
        }
    }

    /// Microphone check independent of the running capture (it opens its own stream, so a
    /// hands-free session keeps listening): records nothing, measures continuity and level for
    /// `duration`, calling `on_level` (0..1) ~10 times a second. BLOCKS for `duration`.
    pub fn probe_input(
        &self,
        device_id: Option<String>,
        duration: Duration,
        on_level: impl FnMut(f32),
    ) -> Result<InputProbe> {
        let opts = CaptureOptions {
            device_id: device_id.filter(|s| !s.is_empty()),
            ..Default::default()
        };
        probe_source(self.make_source(&opts)?, duration, on_level)
    }

    /// [`probe_input`](Self::probe_input) that also runs the voice isolation at the live level
    /// (`set_isolation` applies at once) and reports what it takes for voice / noise ~10 Hz.
    pub fn probe_input_activity(
        &self,
        device_id: Option<String>,
        duration: Duration,
        on_level: impl FnMut(f32),
        mut on_activity: impl FnMut(crate::isolation::VoiceActivity),
    ) -> Result<InputProbe> {
        let opts = CaptureOptions {
            device_id: device_id.filter(|s| !s.is_empty()),
            ..Default::default()
        };
        let cfg = self.inner.vad_cfg.clone();
        let mut level = cfg.lock().unwrap().isolation;
        let mut iso = Isolator::new(level);
        let mut meter = ActivityMeter::default();
        let mut to16: Option<Resampler> = None;
        let mut cond = InputConditioner::new(SPEECH_RATE);
        let mut plain = LevelMeter::new(SPEECH_RATE);
        let mut on_block = |rate: u32, data: &[f32]| {
            let l = cfg.lock().unwrap().isolation;
            if l != level {
                level = l;
                if l == IsolationLevel::Off {
                    iso = None;
                } else if let Some(i) = iso.as_mut() {
                    i.set_level(l);
                } else {
                    iso = Isolator::new(l);
                }
            }
            if to16.as_ref().map(|r| r.from_rate()) != Some(rate) {
                to16 = Some(Resampler::new(rate, SPEECH_RATE));
            }
            let s16 = cond.process(&to16.as_mut().unwrap().process(data));
            match iso.as_mut() {
                Some(i) => {
                    for w in i.push(rate, data, &s16) {
                        if let Some(a) = meter.push(&w, level) {
                            on_activity(a);
                        }
                    }
                }
                None => {
                    // isolation off: everything loud enough is "voice" for the plain detector
                    for r in plain.push_rms(&s16) {
                        on_activity(crate::isolation::VoiceActivity {
                            level: meter_level(r),
                            voice: 0.0,
                            speech: false,
                            level_dbfs: dbfs(r),
                            noise_dbfs: -100.0,
                            isolation: IsolationLevel::Off,
                        });
                    }
                }
            }
        };
        crate::probe::probe_source_observed(
            self.make_source(&opts)?,
            duration,
            on_level,
            &mut on_block,
        )
    }

    /// Opens the mic (or the configured WAV / injected source) and starts emitting `Level`,
    /// plus `SpeechStart`/`SpeechEnd` when `opts.vad`, plus `RawAudio` (~100 ms chunks) when
    /// `opts.raw`. Restarts the capture if one is running.
    pub fn start_capture(&self, opts: CaptureOptions) -> Result<()> {
        self.stop_capture();
        if let Some(ms) = opts.end_of_speech_ms {
            self.set_end_of_speech_ms(ms);
        }
        if opts.isolation.is_some() || opts.send_denoised.is_some() {
            let mut c = self.vad_config();
            if let Some(l) = opts.isolation {
                c.isolation = l;
            }
            if let Some(d) = opts.send_denoised {
                c.send_denoised = d;
            }
            self.set_vad_config(c);
        }
        let source = self.make_source(&opts)?;
        let vad_model = {
            let c = self.inner.cfg.lock().unwrap();
            let p = self
                .inner
                .models
                .model_dir(&c.vad_model)
                .join("silero_vad.onnx");
            self.inner.models.is_installed(&c.vad_model).then_some(p)
        };
        let segmenter = if opts.vad {
            let s = Segmenter::new(
                make_detector(vad_model.as_deref()),
                self.inner.vad_cfg.lock().unwrap().clone(),
            );
            log::info!("od-audio: VAD = {}", s.detector_name());
            Some(s)
        } else {
            None
        };
        let (tx, rx) = mpsc::channel::<SourceMsg>();
        let stop = Arc::new(AtomicBool::new(false));
        let worker = {
            let stop = stop.clone();
            let events = self.inner.events.lock().unwrap().clone();
            let queue = self.inner.queue.clone();
            let vad_cfg = self.inner.vad_cfg.clone();
            let vad_version = self.inner.vad_version.clone();
            let out_rate = opts
                .sample_rate
                .filter(|r| *r >= 8000)
                .unwrap_or(SPEECH_RATE);
            let raw = opts.raw.unwrap_or(false);
            std::thread::Builder::new()
                .name("od-audio-capture".into())
                .spawn(move || {
                    capture_loop(
                        rx,
                        stop,
                        events,
                        queue,
                        segmenter,
                        vad_cfg,
                        vad_version,
                        out_rate,
                        raw,
                    );
                })
                .map_err(AudioError::Io)?
        };
        let mut source = source;
        if let Err(e) = source.start(tx) {
            stop.store(true, Ordering::SeqCst);
            let _ = worker.join();
            return Err(e);
        }
        *self.inner.capture.lock().unwrap() = Some(Capture {
            source,
            stop,
            worker,
        });
        Ok(())
    }

    /// Stops the capture. An utterance in progress is closed and emitted as `SpeechEnd`.
    pub fn stop_capture(&self) {
        let cap = self.inner.capture.lock().unwrap().take();
        if let Some(mut c) = cap {
            c.source.stop();
            c.stop.store(true, Ordering::SeqCst);
            let _ = c.worker.join();
        }
    }

    // ───────────── playback ─────────────

    /// Opens the output if needed. Called with the output lock held, so the idle closer cannot
    /// close it between this and the enqueue that follows.
    fn ensure_sink(&self, out: &mut Output) -> Result<()> {
        if out.sink.is_some() {
            return Ok(());
        }
        let mut device = false;
        let mut sink: Box<dyn AudioSink> = {
            let f = self.inner.sink_factory.lock().unwrap();
            if let Some(f) = f.as_ref() {
                f(out.device_id.as_deref())
            } else {
                match self.inner.cfg.lock().unwrap().output.clone() {
                    OutputMode::Device => {
                        device = true;
                        Box::new(DeviceSink::new(out.device_id.clone()))
                    }
                    OutputMode::Null => Box::new(MemorySink::null(24_000)),
                    OutputMode::Wav(p) => Box::new(MemorySink::wav_file(24_000, p)),
                }
            }
        };
        let q = self.inner.queue.clone();
        // Rate first (so nothing is rendered at the wrong rate), then start.
        let rate = sink.start(Arc::new(move |buf: &mut [f32]| q.render(buf)))?;
        self.inner.queue.set_rate(rate);
        // Real device: jitter buffer against network chunks arriving just in time.
        if device {
            self.inner
                .queue
                .set_prebuffer(DEVICE_PREBUFFER_MS, DEVICE_PREBUFFER_WAIT_MS);
        } else {
            self.inner.queue.set_prebuffer(0, 0);
        }
        log::info!("od-audio: playback on {} @ {rate} Hz", sink.describe());
        out.sink = Some(sink);
        out.is_device = device;
        Ok(())
    }

    /// Queues PCM (any sample rate) for playback. Returns once queued.
    pub fn play(&self, chunk: &PcmChunk) -> Result<()> {
        let (samples, rate) = decode_chunk(chunk)?;
        self.play_samples(&samples, rate)
    }

    pub fn play_samples(&self, samples: &[f32], rate: u32) -> Result<()> {
        let mut out = self.inner.output.lock().unwrap();
        self.ensure_sink(&mut out)?;
        self.inner.queue.enqueue(samples, rate);
        Ok(())
    }

    /// True while an output stream is open (it is closed after [`OUTPUT_IDLE_CLOSE`] of silence).
    pub fn is_output_open(&self) -> bool {
        self.inner.output.lock().unwrap().sink.is_some()
    }

    /// Stops and drops everything queued (barge-in). Emits `PlaybackIdle` if something was
    /// playing.
    pub fn stop_playback(&self) {
        self.inner.queue.stop();
    }

    /// "The agent is speaking": audio queued/playing, or played less than 300 ms ago.
    pub fn is_speaking(&self) -> bool {
        self.inner.queue.is_speaking()
    }

    /// Selects the output device (`None` = system default). Closes the current output; the
    /// next `play` reopens it on the new device.
    pub fn set_output_device(&self, id: Option<String>) {
        self.inner.queue.stop();
        let mut out = self.inner.output.lock().unwrap();
        if let Some(mut s) = out.sink.take() {
            s.stop();
        }
        out.device_id = id.filter(|s| !s.is_empty());
    }

    /// Closes the output device (e.g. when voice is turned off).
    pub fn close_output(&self) {
        self.inner.queue.stop();
        if let Some(mut s) = self.inner.output.lock().unwrap().sink.take() {
            s.stop();
        }
    }

    // ───────────── local engines ─────────────

    /// Offline transcription. BLOCKS (see type docs).
    pub fn local_transcribe(
        &self,
        audio: &PcmChunk,
        opts: &TranscribeOptions,
    ) -> Result<TranscribeResult> {
        let (samples, rate) = decode_chunk(audio)?;
        self.transcribe_samples(&samples, rate, opts)
    }

    pub fn transcribe_samples(
        &self,
        samples: &[f32],
        rate: u32,
        opts: &TranscribeOptions,
    ) -> Result<TranscribeResult> {
        let model = opts
            .model
            .clone()
            .unwrap_or_else(|| self.inner.cfg.lock().unwrap().stt_model.clone());
        self.inner.stt.transcribe(
            &self.inner.models,
            &model,
            samples,
            rate,
            opts.language.as_deref(),
        )
    }

    /// Offline synthesis of one sentence/paragraph. BLOCKS. Returns 16-bit PCM at the model rate.
    pub fn local_synthesize(&self, text: &str, opts: &SynthesizeOptions) -> Result<PcmChunk> {
        let (samples, rate) = self.synthesize_samples(text, opts)?;
        Ok(encode_chunk(&samples, rate))
    }

    pub fn synthesize_samples(
        &self,
        text: &str,
        opts: &SynthesizeOptions,
    ) -> Result<(Vec<f32>, u32)> {
        let model = opts
            .model
            .clone()
            .unwrap_or_else(|| self.inner.cfg.lock().unwrap().tts_model.clone());
        self.inner
            .tts
            .synthesize(&self.inner.models, &model, text, opts)
    }

    /// Voices of a local TTS model.
    pub fn local_voices(&self, model: Option<&str>) -> Result<Vec<String>> {
        let m = model
            .map(str::to_string)
            .unwrap_or_else(|| self.inner.cfg.lock().unwrap().tts_model.clone());
        LocalTts::voices(&self.inner.models, &m)
    }

    /// Loads the default (or given) local models in the background-friendly way: call from a
    /// worker thread when voice is enabled so the first utterance is fast. BLOCKS.
    pub fn preload(&self, stt: bool, tts: bool) -> Result<()> {
        let c = self.config();
        if stt && self.inner.models.is_installed(&c.stt_model) {
            self.inner.stt.preload(&self.inner.models, &c.stt_model)?;
        }
        if tts && self.inner.models.is_installed(&c.tts_model) {
            self.inner.tts.preload(&self.inner.models, &c.tts_model)?;
        }
        Ok(())
    }

    // ───────────── models ─────────────

    pub fn local_models(&self) -> Vec<LocalModelStatus> {
        self.inner.models.statuses()
    }

    /// Downloads + verifies + installs. BLOCKS for the whole download; emits `ModelProgress`.
    pub fn download_local_model(&self, id: &str) -> Result<()> {
        self.inner.models.download(id)
    }

    pub fn delete_local_model(&self, id: &str) -> Result<()> {
        self.inner.stt.unload(id);
        self.inner.tts.unload(id);
        self.inner.models.delete(id)
    }
}

#[allow(clippy::too_many_arguments)]
fn capture_loop(
    rx: mpsc::Receiver<SourceMsg>,
    stop: Arc<AtomicBool>,
    events: mpsc::Sender<AudioEvent>,
    queue: Arc<PlaybackQueue>,
    mut segmenter: Option<Segmenter>,
    vad_cfg: Arc<Mutex<VadConfig>>,
    vad_version: Arc<AtomicU64>,
    out_rate: u32,
    raw: bool,
) {
    let mut resampler: Option<Resampler> = None;
    let mut decim: Option<Decimate3> = None;
    let mut seen_version = vad_version.load(Ordering::SeqCst);
    let mut meter = LevelMeter::new(SPEECH_RATE);
    let mut raw_buf: Vec<f32> = Vec::new();
    let mut raw_resampler = if out_rate != SPEECH_RATE {
        Some(Resampler::new(SPEECH_RATE, out_rate))
    } else {
        None
    };
    let started_at = std::time::Instant::now();
    let mut stats = CaptureStats::default();
    let mut cond = InputConditioner::new(SPEECH_RATE);
    // Voice isolation (RNNoise + near-voice gate), only with the VAD; follows the live setting.
    let mut iso_level = vad_cfg.lock().unwrap().isolation;
    let mut isolator = segmenter.as_ref().and_then(|_| Isolator::new(iso_level));
    let mut activity = ActivityMeter::default();
    let mut iso_cost = (Duration::ZERO, Duration::ZERO);
    let mut iso_counts = (0u32, 0u32); // windows: speech, total
    if segmenter.is_some() {
        log::info!("od-audio: voice isolation {}", iso_level.as_str());
    }
    let mut pending_stats: Option<SegmentStats> = None;
    let send_segment = |samples: Vec<f32>,
                        stats: Option<SegmentStats>,
                        events: &mpsc::Sender<AudioEvent>| {
        let (r, p) = level_stats(&samples);
        match &stats {
            Some(s) => log::info!(
                "od-audio: utterance {} ms (VAD, isolation {}), rms {:.1} dBFS, peak {:.1} dBFS, near voice {} ms at {:.1} dBFS over {:.1} dBFS, snr {:.1} dB, voice prob {:.2}, audio {}",
                samples.len() as u64 * 1000 / SPEECH_RATE as u64,
                s.isolation.as_str(),
                r,
                p,
                s.voiced_ms,
                s.voice_dbfs,
                s.noise_dbfs,
                s.snr_db,
                s.voice_prob,
                if s.denoised {
                    "denoised"
                } else {
                    "conditioned"
                }
            ),
            None => log::info!(
                "od-audio: utterance {} ms (VAD), rms {:.1} dBFS, peak {:.1} dBFS",
                samples.len() as u64 * 1000 / SPEECH_RATE as u64,
                r,
                p
            ),
        }
        let audio = if out_rate == SPEECH_RATE {
            samples
        } else {
            resample(&samples, SPEECH_RATE, out_rate)
        };
        let duration_ms = (audio.len() as u64 * 1000) / out_rate as u64;
        let _ = events.send(AudioEvent::SpeechEnd(SpeechSegment {
            audio: encode_chunk(&audio, out_rate),
            duration_ms,
            stats,
        }));
    };
    let handle = |evs: Vec<VadEvent>,
                  pending_stats: &mut Option<SegmentStats>,
                  events: &mpsc::Sender<AudioEvent>| {
        for e in evs {
            match e {
                VadEvent::Start => {
                    let _ = events.send(AudioEvent::SpeechStart);
                }
                VadEvent::Stats(s) => *pending_stats = Some(s),
                VadEvent::End(s) => send_segment(s, pending_stats.take(), events),
            }
        }
    };
    loop {
        if stop.load(Ordering::SeqCst) {
            break;
        }
        let msg = match rx.recv_timeout(Duration::from_millis(50)) {
            Ok(m) => m,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        };
        match msg {
            SourceMsg::Samples { rate, data } => {
                if resampler.as_ref().map(|r| r.from_rate()) != Some(rate) {
                    resampler = Some(Resampler::new(rate, SPEECH_RATE));
                    decim = (rate == 3 * SPEECH_RATE).then(Decimate3::new);
                }
                if stats.input_rate == 0 {
                    stats.input_rate = rate;
                }
                // 48 kHz (the usual microphone rate): the exact ÷3 decimator, much cheaper
                let s16 = match decim.as_mut() {
                    Some(d) => {
                        let mut o = Vec::with_capacity(data.len() / 3 + 1);
                        d.process(&data, &mut o);
                        o
                    }
                    None => resampler.as_mut().unwrap().process(&data),
                };
                if s16.is_empty() {
                    continue;
                }
                stats.push_raw(&s16);
                // Start-up transient + DC / rumble removed before anything sees the signal.
                let s16 = cond.process(&s16);
                stats.push(&s16);
                // level meter, ~10 Hz (DC offset removed, see probe.rs)
                for l in meter.push(&s16) {
                    let _ = events.send(AudioEvent::Level(l));
                }
                if raw {
                    match raw_resampler.as_mut() {
                        Some(r) => raw_buf.extend(r.process(&s16)),
                        None => raw_buf.extend_from_slice(&s16),
                    }
                    let block = (out_rate / 10) as usize;
                    while raw_buf.len() >= block {
                        let chunk: Vec<f32> = raw_buf.drain(..block).collect();
                        let _ = events.send(AudioEvent::RawAudio(encode_chunk(&chunk, out_rate)));
                    }
                }
                if let Some(seg) = segmenter.as_mut() {
                    let v = vad_version.load(Ordering::SeqCst);
                    if v != seen_version {
                        seen_version = v;
                        let c = vad_cfg.lock().unwrap().clone();
                        if c.isolation != iso_level {
                            log::info!(
                                "od-audio: voice isolation {} -> {}",
                                iso_level.as_str(),
                                c.isolation.as_str()
                            );
                            iso_level = c.isolation;
                            if iso_level == IsolationLevel::Off {
                                if let Some(i) = isolator.take() {
                                    add_cost(&mut iso_cost, i.cost());
                                }
                            } else if let Some(i) = isolator.as_mut() {
                                i.set_level(iso_level);
                            } else {
                                isolator = Isolator::new(iso_level);
                            }
                        }
                        seg.set_config(c);
                    }
                    let playing = queue.is_speaking();
                    let evs = match isolator.as_mut() {
                        Some(iso) => {
                            let wins = iso.push(rate, &data, &s16);
                            for w in &wins {
                                iso_counts.1 += 1;
                                if w.speech {
                                    iso_counts.0 += 1;
                                }
                                if let Some(a) = activity.push(w, iso_level) {
                                    let _ = events.send(AudioEvent::Activity(a));
                                }
                            }
                            seg.push_windows(&wins, playing)
                        }
                        None => seg.push(&s16, playing),
                    };
                    handle(evs, &mut pending_stats, &events);
                }
            }
            SourceMsg::End => {
                if let Some(seg) = segmenter.as_mut() {
                    handle(seg.flush(), &mut pending_stats, &events);
                }
            }
            SourceMsg::Error(m) => {
                let _ = events.send(AudioEvent::Error(m));
            }
        }
    }
    // Drain what the source already produced, then close an utterance in progress.
    while let Ok(SourceMsg::Samples { rate: _, data: _ }) = rx.try_recv() {}
    if raw && !raw_buf.is_empty() {
        let _ = events.send(AudioEvent::RawAudio(encode_chunk(&raw_buf, out_rate)));
    }
    if let Some(seg) = segmenter.as_mut() {
        handle(seg.flush(), &mut pending_stats, &events);
    }
    if let Some(i) = isolator.take() {
        add_cost(&mut iso_cost, i.cost());
    }
    if iso_cost.1 > Duration::ZERO {
        log::info!(
            "od-audio: voice isolation cost {} ms of CPU for {} ms of audio ({:.2} % of one core), {} of {} windows taken for near speech",
            iso_cost.0.as_millis(),
            iso_cost.1.as_millis(),
            100.0 * iso_cost.0.as_secs_f64() / iso_cost.1.as_secs_f64(),
            iso_counts.0,
            iso_counts.1
        );
    }
    log::info!(
        "od-audio: capture stopped after {} ms: {} ms of audio received (input {} Hz), rms {:.1} dBFS, peak {:.1} dBFS, loudest 100 ms {:.1} dBFS (after conditioning); raw input peak {:.1} dBFS, start-up transient: {} ms at full scale, first {} ms muted",
        started_at.elapsed().as_millis(),
        stats.samples as u64 * 1000 / SPEECH_RATE as u64,
        stats.input_rate,
        dbfs(stats.rms()),
        dbfs(stats.peak),
        dbfs(stats.loudest_block),
        dbfs(stats.raw_peak),
        cond.saturated_ms(),
        cond.muted_ms()
    );
}

/// Level statistics of a whole capture (16 kHz mono), for the app log.
#[derive(Default)]
struct CaptureStats {
    input_rate: u32,
    samples: usize,
    sum_sq: f64,
    peak: f32,
    block: Vec<f32>,
    loudest_block: f32,
    /// Peak of the input before conditioning.
    raw_peak: f32,
}

impl CaptureStats {
    fn push_raw(&mut self, s: &[f32]) {
        self.raw_peak = s.iter().fold(self.raw_peak, |m, v| m.max(v.abs()));
    }
    fn push(&mut self, s: &[f32]) {
        for &v in s {
            self.samples += 1;
            self.sum_sq += (v as f64) * (v as f64);
            self.peak = self.peak.max(v.abs());
            self.block.push(v);
            if self.block.len() >= (SPEECH_RATE / 10) as usize {
                self.loudest_block = self.loudest_block.max(rms(&self.block));
                self.block.clear();
            }
        }
    }
    fn rms(&self) -> f32 {
        if self.samples == 0 {
            0.0
        } else {
            (self.sum_sq / self.samples as f64).sqrt() as f32
        }
    }
}

fn add_cost(acc: &mut (Duration, Duration), c: (Duration, Duration)) {
    acc.0 += c.0;
    acc.1 += c.1;
}

/// (rms dBFS, peak dBFS) of a buffer.
fn level_stats(s: &[f32]) -> (f32, f32) {
    let peak = s.iter().fold(0.0f32, |m, v| m.max(v.abs()));
    (dbfs(rms(s)), dbfs(peak))
}
