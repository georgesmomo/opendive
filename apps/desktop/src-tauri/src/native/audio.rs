//! Native audio (od-audio): one `Audio` service in managed state, models in
//! `<app data dir>/models`. Events go out as `od://audio/<name>`
//! (`speech-start`, `speech-end`, `raw`, `level`, `playback-idle`, `model-progress`, `error`).

use crate::error::{CmdError, CmdResult, blocking};
use od_audio::{
    Audio, AudioConfig, AudioDevice, AudioError, AudioEvent, CaptureOptions, LocalModelStatus,
    PcmChunk, SynthesizeOptions, TranscribeOptions, TranscribeResult,
};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

pub type AudioHandle = Arc<Audio>;

fn map_err(e: AudioError) -> CmdError {
    let code = match &e {
        AudioError::ModelNotInstalled(_) => "model-not-installed",
        AudioError::UnknownModel(_) => "not-found",
        AudioError::Device(_) => "device",
        AudioError::InvalidInput(_) => "invalid-input",
        AudioError::Download(_) => "network",
        AudioError::Engine(_) => "internal",
        AudioError::Io(_) => "io",
    };
    CmdError::new(code, e.to_string())
}

pub fn event_name(e: &AudioEvent) -> String {
    let n = match e.name() {
        "raw-audio" => "raw",
        n => n,
    };
    format!("od://audio/{n}")
}

pub fn init<R: Runtime>(app: &AppHandle<R>) -> CmdResult<AudioHandle> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| CmdError::internal(e.to_string()))?
        .join("models");
    let h = app.clone();
    let audio = Audio::new(
        AudioConfig::new(dir).with_env(),
        Arc::new(move |e: AudioEvent| {
            let _ = h.emit(&event_name(&e), e.payload());
        }),
    );
    Ok(Arc::new(audio))
}

#[tauri::command]
pub async fn audio_input_devices(s: State<'_, AudioHandle>) -> CmdResult<Vec<AudioDevice>> {
    let a = s.inner().clone();
    blocking(move || a.input_devices().map_err(map_err)).await
}

#[tauri::command]
pub async fn audio_output_devices(s: State<'_, AudioHandle>) -> CmdResult<Vec<AudioDevice>> {
    let a = s.inner().clone();
    blocking(move || a.output_devices().map_err(map_err)).await
}

#[tauri::command]
pub async fn audio_start_capture(s: State<'_, AudioHandle>, opts: CaptureOptions) -> CmdResult<()> {
    let a = s.inner().clone();
    blocking(move || a.start_capture(opts).map_err(map_err)).await
}

/// "Test microphone": opens its own stream on the device for `ms` (≤ 15 s), records nothing,
/// emits `od://audio/test-level` (0..1) ~10×/s and returns continuity + level statistics. Does
/// not disturb a running capture (hands-free keeps listening).
#[tauri::command]
pub async fn audio_probe_input<R: Runtime>(
    app: AppHandle<R>,
    s: State<'_, AudioHandle>,
    device_id: Option<String>,
    ms: Option<u64>,
) -> CmdResult<od_audio::InputProbe> {
    let a = s.inner().clone();
    let ms = ms.unwrap_or(3000).clamp(200, 15_000);
    blocking(move || {
        // also runs the voice isolation at the live level: `od://audio/test-activity` tells what
        // it takes for voice and for noise (Settings → Voice meter)
        let app2 = app.clone();
        let p = a
            .probe_input_activity(
                device_id,
                std::time::Duration::from_millis(ms),
                |l| {
                    let _ = app.emit("od://audio/test-level", l);
                },
                |act| {
                    let _ = app2.emit("od://audio/test-activity", act);
                },
            )
            .map_err(map_err)?;
        log::info!(
            "od-audio: mic test on {}: {} blocks, {} samples @ {} Hz, longest gap {} ms, rms {:.1} dBFS, peak {:.1} dBFS, dc {:.4}",
            p.device,
            p.blocks,
            p.samples,
            p.sample_rate,
            p.max_gap_ms,
            p.rms_dbfs,
            p.peak_dbfs,
            p.dc_offset
        );
        Ok(p)
    })
    .await
}

/// Frontend diagnostics (window errors, voice phase changes) → the app log (`OPENDIVE_LOG`,
/// log file). The webview console goes nowhere in a packaged app. Messages are truncated.
#[tauri::command]
pub fn log_from_webview(level: String, scope: String, message: String) {
    let mut m = message;
    if m.len() > 2000 {
        let mut cut = 2000;
        while !m.is_char_boundary(cut) {
            cut -= 1;
        }
        m.truncate(cut);
        m.push('…');
    }
    let scope: String = scope.chars().take(40).collect();
    match level.as_str() {
        "error" => log::error!("webview[{scope}]: {m}"),
        "warn" => log::warn!("webview[{scope}]: {m}"),
        "debug" => log::debug!("webview[{scope}]: {m}"),
        _ => log::info!("webview[{scope}]: {m}"),
    }
}

/// Live change of the voice isolation strictness (running capture and microphone test).
#[tauri::command]
pub fn audio_set_isolation(s: State<'_, AudioHandle>, level: od_audio::IsolationLevel) {
    log::info!("od-audio: voice isolation set to {}", level.as_str());
    s.set_isolation(level);
}

#[tauri::command]
pub async fn audio_stop_capture(s: State<'_, AudioHandle>) -> CmdResult<()> {
    let a = s.inner().clone();
    blocking(move || {
        a.stop_capture();
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn audio_play(s: State<'_, AudioHandle>, chunk: PcmChunk) -> CmdResult<()> {
    let a = s.inner().clone();
    blocking(move || a.play(&chunk).map_err(map_err)).await
}

#[tauri::command]
pub fn audio_stop_playback(s: State<'_, AudioHandle>) {
    s.stop_playback();
}

#[tauri::command]
pub async fn audio_local_transcribe(
    s: State<'_, AudioHandle>,
    audio: PcmChunk,
    opts: Option<TranscribeOptions>,
) -> CmdResult<TranscribeResult> {
    let a = s.inner().clone();
    blocking(move || {
        a.local_transcribe(&audio, &opts.unwrap_or_default())
            .map_err(map_err)
    })
    .await
}

#[tauri::command]
pub async fn audio_local_synthesize(
    s: State<'_, AudioHandle>,
    text: String,
    opts: Option<SynthesizeOptions>,
) -> CmdResult<PcmChunk> {
    let a = s.inner().clone();
    blocking(move || {
        a.local_synthesize(&text, &opts.unwrap_or_default())
            .map_err(map_err)
    })
    .await
}

#[tauri::command]
pub fn audio_local_models(s: State<'_, AudioHandle>) -> Vec<LocalModelStatus> {
    s.local_models()
}

/// Downloads in the background (progress via `od://audio/model-progress`); resolves when done.
#[tauri::command]
pub async fn audio_download_local_model(s: State<'_, AudioHandle>, id: String) -> CmdResult<()> {
    let a = s.inner().clone();
    blocking(move || a.download_local_model(&id).map_err(map_err)).await
}

#[tauri::command]
pub async fn audio_delete_local_model(s: State<'_, AudioHandle>, id: String) -> CmdResult<()> {
    let a = s.inner().clone();
    blocking(move || a.delete_local_model(&id).map_err(map_err)).await
}
