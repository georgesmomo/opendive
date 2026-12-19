/**
 * What happens to a recording between the microphone and the speech recogniser:
 *
 *   const a = analyseSpeech(chunk);          // level, noise floor, how much of it looks like voice
 *   if (!a.hasSpeech) → "nothing heard", nothing is sent to the STT
 *   const ready = normaliseSpeech(chunk, a); // automatic gain: quiet but real speech → ≈ -20 dBFS
 *   if (isLikelyHallucination(text)) → treated as "nothing heard" (Whisper on noise: "DESU DESU…")
 *
 * Pure functions, no Node / DOM APIs (16-bit mono PCM chunks as produced by the native layer).
 */
import type { PcmChunk } from '../contracts/platform';
import { isNoiseTranscript } from './isolation';
import { bytesToInt16, chunkBytes, pcmChunkFromInt16 } from './pcm';

export interface SpeechAnalysis {
  sampleRate: number;
  durationMs: number;
  /** Whole recording, DC removed. */
  rmsDbfs: number;
  peakDbfs: number;
  /** Level of the loudest 20 ms frames that count as voice (-100 when none). */
  speechDbfs: number;
  /** Background level (15th percentile of the 20 ms frames). */
  noiseDbfs: number;
  /** Time spent clearly above the background. */
  activeMs: number;
  /** Part of it that is voiced (periodic, pitch 60–400 Hz): what tells a voice from a noise burst. */
  voicedMs: number;
  /** Frames mostly at full scale (a microphone start-up transient): ignored, muted before the STT. */
  clippedMs: number;
  /** Enough voice-like activity to be worth transcribing. */
  hasSpeech: boolean;
  /** The voice is very quiet (input volume too low): show a hint. */
  lowLevel: boolean;
}

const FRAME_MS = 20;
/** dB above the background a frame must reach to count as voice. */
const ACTIVE_MARGIN_DB = 10;
/** Below this the frame is digital silence / hiss whatever the background. */
const ABS_FLOOR_DBFS = -78;
/** Activity needed (a word is ≥ ~250 ms; clicks and breaths are shorter). */
const MIN_ACTIVE_MS = 240;
/**
 * Voiced activity needed. Loudness alone cannot tell a voice from a keyboard, a door or a fan
 * burst (the laptop microphone of the first manual test: -38 dBFS background with -22 dBFS bursts,
 * each one an 800 ms "utterance" for an energy VAD); vowels are periodic, noise is not.
 */
const MIN_VOICED_MS = 120;
/** Normalised autocorrelation at the pitch period above which a frame is voiced. */
const VOICED_CORR = 0.5;
/** Speech quieter than this is flagged "low level" (normal laptop speech: -30…-18 dBFS). */
export const LOW_LEVEL_DBFS = -42;
/** Target level of the normalised speech and the gain limits. */
const TARGET_DBFS = -20;
const MAX_GAIN_DB = 36;
const PEAK_LIMIT = 0.89; // -1 dBFS

const toDb = (x: number) => (x <= 1e-5 ? -100 : 20 * Math.log10(x));

function samples(chunk: PcmChunk): { s: Int16Array; rate: number } {
  const { bytes, sampleRate } = chunkBytes(chunk);
  return { s: bytesToInt16(bytes), rate: sampleRate || 16000 };
}

/** |sample| at or above this is full scale (≈ -0.2 dBFS). */
const CLIP = 32000;
/** High-pass corner (two one-pole passes): DC offset, decaying offsets, rumble. */
const HIGH_PASS_HZ = 60;

/**
 * The recording as the analysis and the recogniser should see it: high-passed at 60 Hz (a DC
 * offset or the decaying offset of a microphone that just powered up is not sound) and with every
 * 20 ms frame that is mostly at full scale replaced by silence. The laptop microphone of the user
 * starts a cold capture with up to 350 ms pinned at ±1.0 followed by a decaying offset (see
 * crates/od-audio/src/condition.rs): taken as "the voice", it made the real voice look like
 * background and a spoken take was thrown away. The native layer now removes it before anything
 * else; this is the same protection for any other source (older builds, other platforms).
 */
function conditioned(s: Int16Array, rate: number, frame: number): { x: Float32Array; clipped: Uint8Array } {
  const n = s.length;
  const frames = Math.floor(n / frame);
  const clipped = new Uint8Array(frames);
  for (let k = 0; k < frames; k++) {
    let c = 0;
    for (let i = k * frame; i < (k + 1) * frame; i++) if (Math.abs(s[i]!) >= CLIP) c++;
    if (c * 4 >= frame) clipped[k] = 1;
  }
  const a = Math.exp((-2 * Math.PI * HIGH_PASS_HZ) / rate);
  const x = new Float32Array(n);
  let x1 = 0;
  let y1 = 0;
  let z1 = 0;
  let w1 = 0;
  let prime = true;
  for (let i = 0; i < n; i++) {
    const k = Math.floor(i / frame);
    if (k < frames && clipped[k]) {
      x[i] = 0;
      prime = true;
      continue;
    }
    const v = s[i]! / 32768;
    if (prime) {
      // start from a steady state: no step when the signal resumes away from 0
      x1 = v;
      y1 = 0;
      z1 = 0;
      w1 = 0;
      prime = false;
    }
    const y = a * (y1 + v - x1);
    x1 = v;
    y1 = y;
    const w = a * (w1 + y - z1);
    z1 = y;
    w1 = w;
    x[i] = w;
  }
  return { x, clipped };
}

/**
 * `short`: the native voice isolation already found clear near voice in this utterance (its
 * `SegmentStats`): a one-word reply ("Oui.", "Stop.") holds less activity than a sentence, so
 * the minimums are lower (160 ms active, 80 ms voiced).
 */
export function analyseSpeech(chunk: PcmChunk, opts: { short?: boolean } = {}): SpeechAnalysis {
  const { s, rate } = samples(chunk);
  const n = s.length;
  const durationMs = rate > 0 ? (n / rate) * 1000 : 0;
  const frame = Math.max(1, Math.round((rate * FRAME_MS) / 1000));
  const { x, clipped } = conditioned(s, rate, frame);
  let sum = 0;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const v = x[i]!;
    sum += v * v;
    peak = Math.max(peak, Math.abs(v));
  }
  const levels: number[] = [];
  let clippedFrames = 0;
  for (let o = 0, k = 0; o + frame <= n; o += frame, k++) {
    if (clipped[k]) {
      clippedFrames++;
      levels.push(Number.NaN); // not part of the analysis
      continue;
    }
    let e = 0;
    for (let i = o; i < o + frame; i++) e += x[i]! * x[i]!;
    levels.push(toDb(Math.sqrt(e / frame)));
  }
  const sorted = levels.filter((l) => !Number.isNaN(l)).sort((a, b) => a - b);
  const noise = sorted.length ? sorted[Math.floor(sorted.length * 0.15)]! : -100;
  const threshold = Math.max(noise + ACTIVE_MARGIN_DB, ABS_FLOOR_DBFS);
  const active = levels.filter((l) => l > threshold);
  const activeMs = active.length * FRAME_MS;
  let voiced = 0;
  levels.forEach((l, k) => {
    if (l > threshold && isVoiced(x, k * frame, rate)) voiced++;
  });
  const voicedMs = voiced * FRAME_MS;
  let speech = -100;
  if (active.length) {
    const e = active.reduce((acc, l) => acc + 10 ** (l / 10), 0) / active.length;
    speech = 10 * Math.log10(e);
  }
  const hasSpeech = opts.short ? activeMs >= 160 && voicedMs >= 80 : activeMs >= MIN_ACTIVE_MS && voicedMs >= MIN_VOICED_MS;
  return {
    sampleRate: rate,
    durationMs: Math.round(durationMs),
    rmsDbfs: round1(toDb(Math.sqrt(sum / Math.max(1, n)))),
    peakDbfs: round1(toDb(peak)),
    speechDbfs: round1(speech),
    noiseDbfs: round1(noise),
    activeMs,
    voicedMs,
    clippedMs: clippedFrames * FRAME_MS,
    hasSpeech,
    lowLevel: hasSpeech && speech < LOW_LEVEL_DBFS,
  };
}

const round1 = (x: number) => Math.round(x * 10) / 10;

/**
 * Is the 32 ms window starting at `start` periodic with a pitch between 60 and 400 Hz? Normalised
 * autocorrelation, computed on every other sample above 12 kHz (cost ≈ 10 ms per second of audio).
 */
function isVoiced(s: Float32Array, start: number, rate: number): boolean {
  const step = rate >= 12000 ? 2 : 1;
  const len = Math.round(rate * 0.032);
  if (start + len + Math.ceil(rate / 60) > s.length) return false;
  const minLag = Math.floor(rate / 400);
  const maxLag = Math.ceil(rate / 60);
  let e0 = 0;
  for (let i = start; i < start + len; i += step) e0 += s[i]! ** 2;
  if (e0 <= 0) return false;
  let best = 0;
  for (let lag = minLag; lag <= maxLag; lag += step) {
    let c = 0;
    let e1 = 0;
    for (let i = start; i < start + len; i += step) {
      const a = s[i]!;
      const b = s[i + lag]!;
      c += a * b;
      e1 += b * b;
    }
    if (e1 > 0) best = Math.max(best, c / Math.sqrt(e0 * e1));
    if (best >= VOICED_CORR) return true;
  }
  return false;
}

/** Gain (dB) that brings the voice to the target level without clipping; 0 when not needed. */
export function speechGainDb(a: SpeechAnalysis): number {
  if (!a.hasSpeech || a.speechDbfs <= -100) return 0;
  const want = TARGET_DBFS - a.speechDbfs;
  const headroom = toDb(PEAK_LIMIT) - a.peakDbfs;
  const g = Math.min(want, headroom, MAX_GAIN_DB);
  return g > 1 ? round1(g) : 0;
}

/**
 * What is sent to the recogniser: high-passed, full-scale frames muted (see `conditioned`) and the
 * automatic gain applied. Returns the chunk unchanged when it needs neither gain nor clean-up.
 */
export function normaliseSpeech(chunk: PcmChunk, a: SpeechAnalysis = analyseSpeech(chunk)): { chunk: PcmChunk; gainDb: number } {
  const gainDb = speechGainDb(a);
  if (!gainDb && !a.clippedMs) return { chunk, gainDb: 0 };
  const { s, rate } = samples(chunk);
  const { x } = conditioned(s, rate, Math.max(1, Math.round((rate * FRAME_MS) / 1000)));
  const g = 10 ** (gainDb / 20) * 32768;
  const out = new Int16Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(x[i]! * g)));
  return { chunk: pcmChunkFromInt16(out, rate), gainDb };
}

/**
 * True when a transcript is what a recogniser returns for noise rather than speech (see
 * `isNoiseTranscript` in ./isolation: subtitle credits, fillers, repeated tokens, spelled-out
 * letters such as "L.O.U.T.E.S.T.E.S.", a script that cannot be the spoken language).
 */
export function isLikelyHallucination(text: string, language?: string): boolean {
  return isNoiseTranscript(text, language);
}
