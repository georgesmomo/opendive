/** Native audio (od-audio): commands `audio_*`, events `od://audio/*`. */
import type { AudioApi, InputProbe, LocalModelStatus, PcmChunk, SpeechSegment, VoiceActivity } from '@opendive/core';
import { EV, invoke, on } from './ipc';

export function createAudioApi(): AudioApi {
  return {
    inputDevices: () => invoke('audio_input_devices'),
    outputDevices: () => invoke('audio_output_devices'),
    startCapture: (opts) => invoke('audio_start_capture', { opts }),
    stopCapture: () => invoke('audio_stop_capture'),
    onSpeechStart: (cb) => on<unknown>(EV.speechStart, () => cb()),
    onSpeechEnd: (cb) => on<SpeechSegment>(EV.speechEnd, cb),
    onRawAudio: (cb) => on<PcmChunk>(EV.rawAudio, cb),
    onLevel: (cb) => on<number | { level: number }>(EV.level, (p) => cb(typeof p === 'number' ? p : p.level)),
    onActivity: (cb) => on<VoiceActivity>(EV.activity, cb),
    setIsolation: (level) => invoke('audio_set_isolation', { level }),
    play: (chunk) => invoke('audio_play', { chunk }),
    stopPlayback: () => invoke('audio_stop_playback'),
    onPlaybackIdle: (cb) => on<unknown>(EV.playbackIdle, () => cb()),
    onError: (cb) => on<unknown>(EV.audioError, (p) => cb(typeof p === 'string' ? p : String(p))),
    async probeInput(opts, onLevel, onActivity) {
      const off = onLevel ? on<number>(EV.testLevel, (l) => onLevel(typeof l === 'number' ? l : 0)) : () => {};
      const offA = onActivity ? on<VoiceActivity>(EV.testActivity, onActivity) : () => {};
      try {
        return await invoke<InputProbe>('audio_probe_input', { deviceId: opts.deviceId ?? null, ms: opts.ms ?? null });
      } finally {
        off();
        offA();
      }
    },
    localTranscribe: (audio, opts) => invoke('audio_local_transcribe', { audio, opts: opts ?? null }),
    localSynthesize: (text, opts) => invoke('audio_local_synthesize', { text, opts: opts ?? null }),
    localModels: () => invoke('audio_local_models'),
    downloadLocalModel: (id) => invoke('audio_download_local_model', { id }),
    onLocalModelProgress: (cb) => on<LocalModelStatus>(EV.modelProgress, cb),
  };
}
