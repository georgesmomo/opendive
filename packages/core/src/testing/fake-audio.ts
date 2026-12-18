/**
 * Scriptable in-memory `AudioApi` for voice tests: emit VAD/raw/level events, script local STT/TTS,
 * and simulate playback in (scaled) real time with idle notifications.
 */
import type { AudioApi, AudioDevice, LocalModelStatus, PcmChunk, SegmentStats, SpeechSegment, Unsubscribe, VoiceActivity, VoiceIsolation } from '../contracts/platform';
import { chunkDurationMs, pcmChunkFromInt16 } from '../voice/pcm';

type Cb<A extends unknown[]> = (...a: A) => void;
class Bus<A extends unknown[]> {
  private l = new Set<Cb<A>>();
  on(cb: Cb<A>): Unsubscribe {
    this.l.add(cb);
    return () => this.l.delete(cb);
  }
  emit(...a: A) {
    for (const cb of [...this.l]) cb(...a);
  }
  get size() {
    return this.l.size;
  }
}

export interface FakeAudioCall {
  method: string;
  args: unknown[];
  at: number;
}

/** Silent PCM of `ms` at `rate` (16-bit mono). */
export function silentPcm(ms: number, rate = 16000): PcmChunk {
  return pcmChunkFromInt16(new Int16Array(Math.round((rate * ms) / 1000)), rate);
}

export class ScriptableFakeAudio implements AudioApi {
  readonly calls: FakeAudioCall[] = [];
  readonly played: PcmChunk[] = [];
  capturing = false;
  captureOpts: Parameters<AudioApi['startCapture']>[0] | null = null;
  inputs: AudioDevice[] = [{ id: 'mic', name: 'Fake microphone', default: true }];
  outputs: AudioDevice[] = [{ id: 'spk', name: 'Fake speakers', default: true }];
  models: LocalModelStatus[] = [];
  /** Playback clock: real ms per ms of audio (0.05 = 20× faster than real time). 0 = manual (`finishPlayback`). */
  playbackSpeed = 0.05;
  stopPlaybackCount = 0;
  transcribeImpl: AudioApi['localTranscribe'] = async () => ({ text: '' });
  synthesizeImpl: AudioApi['localSynthesize'] = async () => silentPcm(200, 24000);
  startCaptureImpl: (opts: Parameters<AudioApi['startCapture']>[0]) => Promise<void> = async () => {};

  private pendingMs = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly t0 = Date.now();
  private readonly speechStart = new Bus<[]>();
  private readonly speechEnd = new Bus<[SpeechSegment]>();
  private readonly raw = new Bus<[PcmChunk]>();
  private readonly level = new Bus<[number]>();
  private readonly idle = new Bus<[]>();
  private readonly progress = new Bus<[LocalModelStatus]>();
  private readonly errors = new Bus<[string]>();
  private readonly activity = new Bus<[VoiceActivity]>();

  private log(method: string, ...args: unknown[]) {
    this.calls.push({ method, args, at: Date.now() - this.t0 });
  }
  callsOf(method: string): FakeAudioCall[] {
    return this.calls.filter((c) => c.method === method);
  }

  async inputDevices() {
    return this.inputs;
  }
  async outputDevices() {
    return this.outputs;
  }
  async startCapture(opts: Parameters<AudioApi['startCapture']>[0]) {
    this.log('startCapture', opts);
    await this.startCaptureImpl(opts);
    this.capturing = true;
    this.captureOpts = opts;
  }
  async stopCapture() {
    this.log('stopCapture');
    this.capturing = false;
  }
  onSpeechStart(cb: () => void) {
    return this.speechStart.on(cb);
  }
  onSpeechEnd(cb: (seg: SpeechSegment) => void) {
    return this.speechEnd.on(cb);
  }
  onRawAudio(cb: (c: PcmChunk) => void) {
    return this.raw.on(cb);
  }
  onLevel(cb: (l: number) => void) {
    return this.level.on(cb);
  }
  async play(chunk: PcmChunk) {
    this.log('play', chunk);
    this.played.push(chunk);
    this.pendingMs += chunkDurationMs(chunk);
    if (this.playbackSpeed > 0) this.schedule();
  }
  async stopPlayback() {
    this.log('stopPlayback');
    this.stopPlaybackCount++;
    const was = this.isPlaying;
    this.pendingMs = 0;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (was) this.idle.emit();
  }
  onPlaybackIdle(cb: () => void) {
    return this.idle.on(cb);
  }
  localTranscribe(audio: PcmChunk, opts?: { language?: string; model?: string }) {
    this.log('localTranscribe', audio, opts);
    return this.transcribeImpl(audio, opts);
  }
  localSynthesize(text: string, opts?: { voice?: string; speed?: number; model?: string; language?: string }) {
    this.log('localSynthesize', text, opts);
    return this.synthesizeImpl(text, opts);
  }
  async localModels() {
    return this.models;
  }
  async downloadLocalModel(id: string) {
    const m = this.models.find((x) => x.id === id);
    if (!m) throw new Error(`Unknown local voice model "${id}".`);
    this.progress.emit({ ...m, progress: 0.5 });
    m.installed = true;
    this.progress.emit({ ...m });
  }
  onLocalModelProgress(cb: (s: LocalModelStatus) => void) {
    return this.progress.on(cb);
  }

  // ── test drivers ──
  get isPlaying(): boolean {
    return this.pendingMs > 0;
  }
  emitSpeechStart() {
    this.speechStart.emit();
  }
  emitSpeechEnd(seg: SpeechSegment) {
    this.speechEnd.emit(seg);
  }
  /**
   * speech-start then speech-end with `ms` of audio (tag lets scripted STT tell utterances apart);
   * `stats` = the native voice-isolation statistics of the utterance.
   */
  utter(ms: number, tag = 0, stats?: SegmentStats) {
    this.emitSpeechStart();
    const pcm = pcmChunkFromInt16(new Int16Array(Math.round(16 * ms)).fill(tag), 16000);
    this.emitSpeechEnd({ audio: pcm, durationMs: ms, ...(stats ? { stats } : {}) });
  }
  /** Live isolation level set by the controller (`setIsolation`). */
  isolation: VoiceIsolation | null = null;
  async setIsolation(level: VoiceIsolation) {
    this.log('setIsolation', level);
    this.isolation = level;
  }
  onActivity(cb: (a: VoiceActivity) => void) {
    return this.activity.on(cb);
  }
  emitActivity(a: VoiceActivity) {
    this.activity.emit(a);
  }
  emitRaw(chunk: PcmChunk) {
    this.raw.emit(chunk);
  }
  emitLevel(l: number) {
    this.level.emit(l);
  }
  /** Native runtime error (`od://audio/error`). */
  emitError(message: string) {
    this.errors.emit(message);
  }
  onError(cb: (message: string) => void) {
    return this.errors.on(cb);
  }
  /** Manual clock: everything queued has been played. */
  finishPlayback() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const was = this.isPlaying;
    this.pendingMs = 0;
    if (was) this.idle.emit();
  }
  private schedule() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.finishPlayback(), this.pendingMs * this.playbackSpeed);
  }
}
