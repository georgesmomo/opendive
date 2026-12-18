//! # od-audio
//!
//! Microphone capture, audio playback, voice activity detection, local STT/TTS for OpenDive.
//!
//! - [`Audio`]: the `Send + Sync` handle mirroring the TypeScript `AudioApi` (see `engine.rs`
//!   for which calls block and for how long). Events go to one callback; the Tauri layer emits
//!   them as `od://audio/<AudioEvent::name()>` with `AudioEvent::payload()`.
//! - Capture: cpal microphone or a WAV/buffer source ([`capture::BufferSource`],
//!   `OPENDIVE_AUDIO_INPUT_WAV`), mono 16 kHz, level meter, VAD ([`vad`]).
//! - Playback: gapless queue at any sample rate, instant stop, idle event, speaking signal
//!   ([`playback`]); real device, null, WAV or in-memory sink (`OPENDIVE_AUDIO_OUTPUT`).
//! - Local models ([`models`]): Whisper (STT), Supertonic 3 (TTS), Silero (VAD) via
//!   sherpa-onnx (static, prebuilt, no system dependency); resumable verified downloads.

pub mod capture;
pub mod condition;
pub mod engine;
pub mod isolation;
pub mod models;
pub mod pcm;
pub mod playback;
pub mod probe;
pub mod stt;
pub mod tts;
pub mod types;
pub mod vad;

pub use engine::{Audio, AudioConfig, ENV_INPUT_WAV, ENV_OUTPUT, EventCallback, OutputMode};
pub use isolation::{IsolationLevel, SegmentStats, VoiceActivity};
pub use probe::InputProbe;
pub use types::*;

/// Crate name, handy for logging / smoke tests.
pub const CRATE_NAME: &str = env!("CARGO_PKG_NAME");

#[cfg(test)]
mod tests {
    #[test]
    fn crate_name_is_set() {
        assert_eq!(super::CRATE_NAME, "od-audio");
    }

    #[test]
    fn audio_is_send_sync() {
        fn check<T: Send + Sync + Clone>() {}
        check::<super::Audio>();
    }
}
