//! Public, serde-serialisable types. Their JSON form (camelCase) is exactly the shape of the
//! TypeScript contract in `packages/core/src/contracts/platform.ts` (`PcmChunk`, `AudioDevice`,
//! `SpeechSegment`, `LocalModelStatus`, `AudioApi` option bags), so the Tauri layer can pass
//! them through without a translation layer.

use serde::{Deserialize, Serialize};

/// Mono 16-bit little-endian PCM, base64 encoded. (`PcmChunk` in the contract.)
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PcmChunk {
    pub sample_rate: u32,
    pub data_base64: String,
}

/// (`AudioDevice` in the contract.)
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDevice {
    pub id: String,
    pub name: String,
    pub default: bool,
}

/// Complete utterance cut by the VAD. (`SpeechSegment` in the contract.)
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechSegment {
    pub audio: PcmChunk,
    pub duration_ms: u64,
    /// Voice-isolation statistics of the utterance (absent when the isolation is off).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stats: Option<crate::isolation::SegmentStats>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ModelKind {
    Stt,
    Tts,
    Vad,
    Kws,
}

/// (`LocalModelStatus` in the contract.)
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalModelStatus {
    pub id: String,
    pub kind: ModelKind,
    pub label: String,
    pub size_mb: f64,
    pub installed: bool,
    /// 0..1 while downloading.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub progress: Option<f64>,
}

/// Options of `AudioApi.startCapture`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureOptions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_id: Option<String>,
    #[serde(default)]
    pub vad: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw: Option<bool>,
    /// Sample rate of the raw frames and speech segments. Default 16000.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sample_rate: Option<u32>,
    /// Silence that ends an utterance (`VoiceSettings.endOfSpeechMs`). Additive optional field
    /// of the contract; absent = keep the current VAD setting.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_of_speech_ms: Option<u32>,
    /// Voice isolation strictness (`VoiceSettings.isolation`); absent = keep the current one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub isolation: Option<crate::isolation::IsolationLevel>,
    /// Send the denoised audio in speech segments instead of the conditioned one (measurements).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub send_denoised: Option<bool>,
}

/// Options of `AudioApi.localTranscribe`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeOptions {
    /// BCP-47 / ISO-639-1 code ("fr", "en-US"), "auto"/absent = detect. A comma list
    /// ("fr,en") restricts auto-detection to those languages.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    /// Catalogue id of the STT model; absent = the configured default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeResult {
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
}

/// Options of `AudioApi.localSynthesize`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SynthesizeOptions {
    /// Model-specific voice name ("F1", "M2", "af_heart") or speaker number.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voice: Option<String>,
    /// 1.0 = normal; 0.5..2.0.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speed: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Language of the text ("fr", "en"); absent/"auto" = guessed from the text.
    /// (Additive optional field of the contract.)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
}

/// Everything the native side pushes to the UI. The Tauri layer emits each one as
/// `od://audio/<name()>` with `payload()` as the event payload.
#[derive(Clone, Debug, PartialEq)]
pub enum AudioEvent {
    SpeechStart,
    SpeechEnd(SpeechSegment),
    RawAudio(PcmChunk),
    /// 0..1, ~10 Hz while capturing.
    Level(f32),
    /// Voice / noise classification for the live meter, ~10 Hz while capturing with the
    /// isolation on (also while probing the microphone).
    Activity(crate::isolation::VoiceActivity),
    PlaybackIdle,
    ModelProgress(LocalModelStatus),
    /// Non-fatal runtime problem (device lost, stream error). Not part of the TS contract;
    /// the Tauri layer may log it or forward it as `od://audio/error`.
    Error(String),
}

impl AudioEvent {
    /// Event name used in `od://audio/<name>`.
    pub fn name(&self) -> &'static str {
        match self {
            AudioEvent::SpeechStart => "speech-start",
            AudioEvent::SpeechEnd(_) => "speech-end",
            AudioEvent::RawAudio(_) => "raw-audio",
            AudioEvent::Level(_) => "level",
            AudioEvent::Activity(_) => "activity",
            AudioEvent::PlaybackIdle => "playback-idle",
            AudioEvent::ModelProgress(_) => "model-progress",
            AudioEvent::Error(_) => "error",
        }
    }

    /// JSON payload (contract shape): `null`, `SpeechSegment`, `PcmChunk`, number,
    /// `LocalModelStatus`, or a string for errors.
    pub fn payload(&self) -> serde_json::Value {
        use serde_json::{Value, to_value};
        match self {
            AudioEvent::SpeechStart | AudioEvent::PlaybackIdle => Value::Null,
            AudioEvent::SpeechEnd(s) => to_value(s).unwrap_or(Value::Null),
            AudioEvent::RawAudio(c) => to_value(c).unwrap_or(Value::Null),
            AudioEvent::Level(l) => serde_json::json!(l),
            AudioEvent::Activity(a) => to_value(a).unwrap_or(Value::Null),
            AudioEvent::ModelProgress(s) => to_value(s).unwrap_or(Value::Null),
            AudioEvent::Error(m) => Value::String(m.clone()),
        }
    }
}

/// Errors returned by the public API. `Display` is a user-presentable sentence.
#[derive(Debug)]
pub enum AudioError {
    /// A local model is required but not installed. Carries the model id.
    ModelNotInstalled(String),
    UnknownModel(String),
    Device(String),
    InvalidInput(String),
    Download(String),
    Engine(String),
    Io(std::io::Error),
}

impl std::fmt::Display for AudioError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            AudioError::ModelNotInstalled(id) => write!(
                f,
                "The local voice model \"{id}\" is not installed. Download it in Settings → Voice."
            ),
            AudioError::UnknownModel(id) => write!(f, "Unknown local voice model \"{id}\"."),
            AudioError::Device(m) => write!(f, "Audio device error: {m}"),
            AudioError::InvalidInput(m) => write!(f, "Invalid audio input: {m}"),
            AudioError::Download(m) => write!(f, "Model download failed: {m}"),
            AudioError::Engine(m) => write!(f, "Local speech engine error: {m}"),
            AudioError::Io(e) => write!(f, "File error: {e}"),
        }
    }
}

impl std::error::Error for AudioError {}

impl From<std::io::Error> for AudioError {
    fn from(e: std::io::Error) -> Self {
        AudioError::Io(e)
    }
}

pub type Result<T, E = AudioError> = std::result::Result<T, E>;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn json_shapes_match_the_ts_contract() {
        let seg = SpeechSegment {
            audio: PcmChunk {
                sample_rate: 16000,
                data_base64: "AAA=".into(),
            },
            duration_ms: 1200,
            stats: None,
        };
        assert_eq!(
            serde_json::to_value(&seg).unwrap(),
            json!({ "audio": { "sampleRate": 16000, "dataBase64": "AAA=" }, "durationMs": 1200 })
        );
        let st = LocalModelStatus {
            id: "whisper-base".into(),
            kind: ModelKind::Stt,
            label: "Whisper base".into(),
            size_mb: 153.5,
            installed: false,
            progress: Some(0.5),
        };
        assert_eq!(
            serde_json::to_value(&st).unwrap(),
            json!({ "id": "whisper-base", "kind": "stt", "label": "Whisper base", "sizeMb": 153.5, "installed": false, "progress": 0.5 })
        );
        let st2 = LocalModelStatus {
            progress: None,
            ..st
        };
        assert!(
            serde_json::to_value(&st2)
                .unwrap()
                .get("progress")
                .is_none()
        );
        let dev = AudioDevice {
            id: "alsa:default".into(),
            name: "Default".into(),
            default: true,
        };
        assert_eq!(
            serde_json::to_value(&dev).unwrap(),
            json!({ "id": "alsa:default", "name": "Default", "default": true })
        );
        let opts: CaptureOptions = serde_json::from_value(
            json!({ "deviceId": "x", "vad": true, "raw": false, "sampleRate": 16000 }),
        )
        .unwrap();
        assert_eq!(opts.device_id.as_deref(), Some("x"));
        let opts: CaptureOptions = serde_json::from_value(json!({ "vad": false })).unwrap();
        assert_eq!(opts, CaptureOptions::default());
        let s: SynthesizeOptions =
            serde_json::from_value(json!({ "voice": "F1", "speed": 1.2 })).unwrap();
        assert_eq!(s.voice.as_deref(), Some("F1"));
        let r = TranscribeResult {
            text: "hi".into(),
            language: None,
        };
        assert_eq!(serde_json::to_value(&r).unwrap(), json!({ "text": "hi" }));
        assert_eq!(AudioEvent::Level(0.5).payload(), json!(0.5));
        assert_eq!(AudioEvent::SpeechStart.payload(), serde_json::Value::Null);
        assert_eq!(AudioEvent::SpeechEnd(seg).name(), "speech-end");
    }
}
