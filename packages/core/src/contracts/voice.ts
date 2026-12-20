/**
 * Voice layer contract. Two engines behind one controller:
 *  - pipeline: native VAD → STT engine → AgentSession.send → TTS engine → native playback
 *  - realtime: a speech-to-speech model that calls the same agent tools
 */
import type { PcmChunk, SegmentStats, Unsubscribe, VoiceActivity } from './platform';

export interface SttEngine {
  readonly id: string;
  transcribe(audio: PcmChunk, opts?: { language?: string; signal?: AbortSignal }): Promise<{ text: string; language?: string }>;
}

export interface TtsEngine {
  readonly id: string;
  /** Yields PCM as soon as available so playback starts before synthesis ends. */
  /** `language` (ISO 639-1) is a hint for multilingual voices; engines may ignore it. */
  synthesize(text: string, opts?: { voice?: string; speed?: number; language?: string; signal?: AbortSignal }): AsyncIterable<PcmChunk>;
}

export type VoiceState = 'off' | 'idle' | 'armed' | 'listening' | 'transcribing' | 'waiting-agent' | 'speaking';

/**
 * Machine-readable cause of a voice `error` event (the UI translates it; `message` is the English
 * detail, e.g. the provider's error text).
 *  - voice-disabled / realtime-unavailable: configuration
 *  - no-device / permission / device: the microphone could not be opened or failed
 *  - no-audio: the microphone delivered no sound at all (muted / wrong device / blocked)
 *  - no-speech: listening timed out without hearing speech
 *  - too-short: push-to-talk released before anything could be recorded
 *  - empty-transcript: speech was recorded but the recogniser returned no text
 *  - stt / stt-timeout: speech recognition failed / took too long
 *  - tts / playback: speech synthesis / the audio output failed
 *  - agent: the transcript could not be sent to the agent
 */
export type VoiceErrorCode =
  | 'voice-disabled'
  | 'realtime-unavailable'
  | 'no-device'
  | 'permission'
  | 'device'
  | 'no-audio'
  | 'no-speech'
  | 'too-short'
  | 'empty-transcript'
  | 'stt'
  | 'stt-timeout'
  | 'tts'
  | 'playback'
  | 'agent'
  /** The conversation mode ended by itself after several failures in a row. */
  | 'conversation-stopped';

/**
 * Measurements of one recorded utterance, before it is (or is not) sent to the speech recogniser.
 * For diagnostics (app log) and the "microphone too quiet" hint; never contains audio or text.
 */
export interface UtteranceInfo {
  /** tap | ptt | vad (hands-free / wake word / barge-in segments). */
  source: 'tap' | 'ptt' | 'vad';
  durationMs: number;
  sampleRate: number;
  rmsDbfs: number;
  peakDbfs: number;
  /** Level of the voice-like part (-100 = none). */
  speechDbfs: number;
  noiseDbfs: number;
  activeMs: number;
  /** Voiced (periodic) part of the active time. */
  voicedMs: number;
  /** Frames at full scale (microphone start-up transient) left out of the analysis and muted. */
  clippedMs?: number;
  /** Automatic gain applied before the STT (0 = none). */
  gainDb: number;
  /** Sent to the STT (false: no speech in it). */
  sent: boolean;
  /** Language passed to the STT (undefined = automatic detection). */
  language?: string;
  sttModel?: string;
  /** Voice isolation of the native side (absent when off / tap-to-talk). */
  isolation?: SegmentStats;
}

/**
 * Why an utterance was not acted on (shown discreetly, never as an error):
 *  - far-voice: quieter than the user's own voice (another person, a TV) or too little near voice
 *  - noise-transcript: the recogniser returned a typical noise text ("L.O.U.T.E.S.", "Merci.")
 *  - busy: a task is running and it was not a stop / pause / resume command
 *  - unclear: a task is running, steering is on, but the sentence is too short / unsure
 */
export type IgnoredReason = 'far-voice' | 'noise-transcript' | 'busy' | 'unclear';

export type VoiceEvent =
  | { type: 'state'; state: VoiceState }
  | { type: 'utterance'; info: UtteranceInfo }
  /**
   * Non-fatal hint: `low-input` = the voice reaches the app very quietly (input volume / wrong mic);
   * `noise-transcript` = the recogniser answered with a typical noise transcript ("Merci.",
   * "DESU DESU…"), which was dropped (for the log: the take counts as "nothing heard").
   */
  /**
   * `adapted` = a soft but clear take of the user's voice was accepted below the usual level: the
   * near-voice range widened by itself (0.3.1). `continuation` = conversation mode held a request
   * that sounded unfinished ("… and") for its continuation, then joined or sent it (for the log;
   * the message never holds the transcript).
   */
  | { type: 'notice'; code: 'low-input' | 'noise-transcript' | 'quiet-voice' | 'adapted' | 'continuation'; message: string }
  | { type: 'level'; level: number }
  /** Live voice / noise classification of the voice isolation (~10 Hz while listening). */
  | { type: 'activity'; activity: VoiceActivity }
  /**
   * Something was heard and deliberately not acted on. `text` = the transcript when one was made
   * (busy / unclear / noise-transcript), so the panel can show it discreetly.
   */
  | { type: 'ignored'; reason: IgnoredReason; text?: string; detail?: string }
  /**
   * A spoken command acted on the running task. `steer` (0.3.1) = a sentence heard while the task
   * ran was given to it as a new instruction; `mute` = "coupe le micro" muted the microphone.
   */
  | { type: 'task-command'; command: 'stop' | 'pause' | 'resume' | 'confirm' | 'deny' | 'steer' | 'mute' }
  /**
   * Additive (0.6.0): a spoken autonomy command ("mode supervisé", "passe en pilote automatique").
   * The host applies it; full autopilot waits for a spoken yes / no (`autonomy-answer`, within 20 s).
   */
  | { type: 'autonomy-command'; level: 'supervised' | 'semi' | 'full' }
  | { type: 'autonomy-answer'; yes: boolean }
  | { type: 'partial'; text: string }
  | { type: 'final'; text: string }
  | { type: 'wake'; phrase: string }
  | { type: 'barge-in' }
  /**
   * The spoken conversation mode started / stopped, or its microphone was muted / unmuted.
   * `reason` when it stops: `user` (left the mode), `errors` (repeated failures), `disabled`
   * (voice turned off), `device` (the microphone failed).
   */
  | {
      type: 'conversation'; active: boolean; muted: boolean; reason?: 'user' | 'errors' | 'disabled' | 'device';
      /** The microphone is muted by "mute while the agent works" (unmuted when the task ends). Additive (0.3.1). */
      autoMuted?: boolean;
    }
  | { type: 'error'; message: string; code?: VoiceErrorCode };

export interface VoiceController {
  readonly state: VoiceState;
  /** Open the mic according to the configured trigger (push-to-talk waits for pttDown). */
  start(): Promise<void>;
  stop(): Promise<void>;
  pttDown(): void;
  pttUp(): void;
  /**
   * Tap-to-talk (mic button): starts one listening turn, ended by the end of speech (VAD), a
   * second call, or a timeout; then transcribes and sends. Optional for simple implementations.
   */
  toggleListen?(): void;
  /**
   * Spoken conversation mode (the panel's "Switch to voice"; the `hands-free` trigger enters it by
   * itself on `start()`): the microphone opens at once and the loop runs hands-free — end of speech
   * → transcript → agent → spoken answer → listening again — until `stopConversation()`. While the
   * answer plays the microphone is closed (half-duplex) unless `voice.bargeIn` is on (headset).
   * In the mode, `toggleListen()` interrupts the answer while it plays, else mutes / unmutes.
   * Optional for simple implementations.
   */
  startConversation?(): Promise<void>;
  stopConversation?(): Promise<void>;
  /** Conversation mode: closes (true) / reopens the microphone without leaving the mode. */
  setMuted?(muted: boolean): Promise<void>;
  readonly conversation?: boolean;
  readonly muted?: boolean;
  /** Speak arbitrary text (used for assistant messages when speakResponses is on). */
  say(text: string): Promise<void>;
  /** Stop talking immediately. */
  interrupt(): Promise<void>;
  on(cb: (e: VoiceEvent) => void): Unsubscribe;
}
