/**
 * Voice isolation, the app side. The native layer (crates/od-audio/src/isolation.rs) denoises the
 * microphone with RNNoise and decides, 30 ms by 30 ms, what is near voice; each utterance arrives
 * with its `SegmentStats`. Here:
 *
 *   gateUtterance(stats, level, tracker)  → is it the user's near voice, worth a transcription?
 *   tracker.learn(stats)                  → the user's own voice level, learnt from accepted turns
 *   taskCommand(text)                     → stop / pause / resume / yes / no, while a task runs
 *   isNoiseTranscript(text)               → recogniser output that is noise ("L.O.U.T.E.S.T.E.S.")
 *
 * What this is NOT: speaker identification. Two people speaking as close and as loud as each
 * other are both "near voice". What it does: it ignores what is quieter than the user's own voice
 * (someone across the room, a TV), what is not voice-like (keyboard, door, music without voice is
 * mostly rejected by RNNoise), and what is too short to be a request.
 */
import type { PcmChunk, SegmentStats, VoiceIsolation } from '../contracts/platform';
import type { VoiceSettings } from '../contracts/settings';
import { bytesToInt16, chunkBytes, pcmChunkFromInt16 } from './pcm';
import { normalizeText } from './wake';

export const ISOLATION_LEVELS: readonly VoiceIsolation[] = ['off', 'light', 'standard', 'strict', 'max'];
export const DEFAULT_ISOLATION: VoiceIsolation = 'strict';

export function resolveIsolation(v: Pick<VoiceSettings, 'isolation'>): VoiceIsolation {
  return v.isolation && ISOLATION_LEVELS.includes(v.isolation) ? v.isolation : DEFAULT_ISOLATION;
}

/** One level stricter (at least `strict`): what applies while a task is running. */
export function busyIsolation(level: VoiceIsolation): VoiceIsolation {
  if (level === 'off') return 'off';
  return level === 'max' ? 'max' : 'strict';
}

export interface GateParams {
  /** Near-voice windows needed (a short word is ~250 ms). */
  minVoicedMs: number;
  /**
   * The same while a task runs, where only a command can act ("Arrête !" holds ~240 ms of clear
   * voice): shorter, since anything that is not a stop / pause / resume is ignored anyway.
   */
  minCommandVoicedMs: number;
  /** Denoised voice above the denoised background. */
  minSnrDb: number;
  /** At most this many dB below the user's own voice level (once it is known). */
  belowUserDb: number;
  /** Absolute minimum voice level. */
  minVoiceDbfs: number;
  /** Mean RNNoise voice probability of the voiced windows. */
  minVoiceProb: number;
}

export const GATE: Record<Exclude<VoiceIsolation, 'off'>, GateParams> = {
  // belowUserDb is a few dB tighter than the native window gate (below_near_db 20/14/11/8): the
  // native side already dropped the quietest windows, so the mean of what is left sits ~3 dB higher.
  light: { minVoicedMs: 180, minCommandVoicedMs: 120, minSnrDb: 6, belowUserDb: 16, minVoiceDbfs: -62, minVoiceProb: 0.45 },
  standard: { minVoicedMs: 270, minCommandVoicedMs: 150, minSnrDb: 9, belowUserDb: 11, minVoiceDbfs: -55, minVoiceProb: 0.6 },
  strict: { minVoicedMs: 360, minCommandVoicedMs: 180, minSnrDb: 12, belowUserDb: 8, minVoiceDbfs: -48, minVoiceProb: 0.75 },
  max: { minVoicedMs: 450, minCommandVoicedMs: 210, minSnrDb: 15, belowUserDb: 5, minVoiceDbfs: -42, minVoiceProb: 0.85 },
};

/**
 * Before the user's voice has been heard once, `strict` and `max` assume a near voice at the
 * level measured on the user's laptop microphone (−21…−23 dBFS): a TV or a person across the room
 * talking first (more than 9 / 6 dB quieter) does not become a request. A user whose voice really reaches the app
 * quieter than that is told so (notice `quiet-voice`) and can choose `standard`.
 */
export const PRIOR_USER_DBFS: Partial<Record<VoiceIsolation, number>> = { strict: -24, max: -23 };

/**
 * The user's near-voice level, learnt from the utterances that were accepted and transcribed into
 * real words. Moves up quickly, down slowly, and relaxes (1 dB per minute, at most 10 dB) when
 * nothing was accepted for a while (the user moved away from the microphone).
 */
export class NearVoiceTracker {
  private ref: number | null = null;
  private at = 0;

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** Current reference level (dBFS), `null` until a first turn was accepted. */
  level(): number | null {
    if (this.ref === null) return null;
    const minutes = Math.max(0, (this.now() - this.at) / 60_000);
    return this.ref - Math.min(10, minutes);
  }

  learn(stats: Pick<SegmentStats, 'voiceDbfs' | 'voicedMs'>): void {
    if (!(stats.voicedMs >= 200) || !(stats.voiceDbfs > -90)) return;
    const cur = this.level();
    const v = stats.voiceDbfs;
    this.ref = cur === null ? v : v > cur ? 0.5 * cur + 0.5 * v : 0.85 * cur + 0.15 * v;
    this.at = this.now();
  }

  reset(): void {
    this.ref = null;
  }
}

export type GateResult = { ok: true } | { ok: false; why: 'short' | 'snr' | 'quiet' | 'far' | 'unsure'; detail: string; userLike?: boolean };


/** Is this utterance the user's near voice? `stats` absent (isolation off, older native) = yes. */
export function gateUtterance(stats: SegmentStats | undefined, level: VoiceIsolation, userDbfs: number | null, opts: { command?: boolean } = {}): GateResult {
  if (!stats || level === 'off' || stats.isolation === 'off') return { ok: true };
  const p = GATE[level];
  const r1 = (x: number) => Math.round(x * 10) / 10;
  const minVoiced = opts.command ? p.minCommandVoicedMs : p.minVoicedMs;
  if (stats.voicedMs < minVoiced) return { ok: false, why: 'short', detail: `near voice ${stats.voicedMs} ms < ${minVoiced} ms` };
  if (stats.voiceProb < p.minVoiceProb) return { ok: false, why: 'unsure', detail: `voice probability ${stats.voiceProb} < ${p.minVoiceProb}` };
  if (stats.snrDb < p.minSnrDb) return { ok: false, why: 'snr', detail: `snr ${r1(stats.snrDb)} dB < ${p.minSnrDb} dB` };
  if (stats.voiceDbfs < p.minVoiceDbfs) return { ok: false, why: 'quiet', detail: `voice ${r1(stats.voiceDbfs)} dBFS < ${p.minVoiceDbfs} dBFS` };
  if (userDbfs !== null && stats.voiceDbfs < userDbfs - p.belowUserDb) {
    return { ok: false, why: 'far', detail: `voice ${r1(stats.voiceDbfs)} dBFS, ${r1(userDbfs - stats.voiceDbfs)} dB below the user's ${r1(userDbfs)} dBFS (max ${p.belowUserDb})` };
  }
  return { ok: true };
}

// ───────────── near-voice focus of the audio sent to the recogniser ─────────────

/** dB below the utterance's loudest frames (90th percentile) under which a frame is "far". */
const FOCUS_DB: Record<VoiceIsolation, number | null> = { off: null, light: null, standard: 20, strict: 17, max: 13 };
const FOCUS_FRAME_MS = 20;
/** Frames kept around a near frame (consonants, word onsets). */
const FOCUS_HANG = 6;
const FOCUS_ATTEN = 10 ** (-30 / 20);

/**
 * What the recogniser receives, with the isolation at `standard` or stricter: the parts of the
 * utterance much quieter than its own loudest frames (a TV or another person talking before /
 * after / between the user's words) are attenuated by 30 dB, so Whisper transcribes the near voice
 * and not the room. It cannot separate two voices that overlap in time: those frames are kept.
 * Returns the chunk unchanged when nothing is far (or the level does not focus).
 */
export function focusNearVoice(chunk: PcmChunk, level: VoiceIsolation): { chunk: PcmChunk; attenuatedMs: number } {
  const focus = FOCUS_DB[level];
  if (focus === null) return { chunk, attenuatedMs: 0 };
  const { bytes, sampleRate } = chunkBytes(chunk);
  const s = bytesToInt16(bytes);
  const rate = sampleRate || 16000;
  const f = Math.max(1, Math.round((rate * FOCUS_FRAME_MS) / 1000));
  const frames = Math.floor(s.length / f);
  if (frames < 10) return { chunk, attenuatedMs: 0 };
  const lv = new Float32Array(frames);
  for (let k = 0; k < frames; k++) {
    let e = 0;
    for (let i = k * f; i < (k + 1) * f; i++) e += (s[i]! / 32768) ** 2;
    lv[k] = 10 * Math.log10(e / f + 1e-12);
  }
  const sorted = [...lv].sort((a, b) => a - b);
  const top = sorted[Math.floor(frames * 0.9)]!;
  const near = new Uint8Array(frames);
  for (let k = 0; k < frames; k++) {
    if (lv[k]! >= top - focus) for (let j = Math.max(0, k - FOCUS_HANG); j <= Math.min(frames - 1, k + FOCUS_HANG); j++) near[j] = 1;
  }
  const far = near.reduce((a, v) => a + (v ? 0 : 1), 0);
  if (!far) return { chunk, attenuatedMs: 0 };
  const out = new Int16Array(s.length);
  for (let k = 0; k <= frames; k++) {
    const g0 = k === 0 || k > frames ? 1 : near[k - 1] ? 1 : FOCUS_ATTEN;
    const g1 = k < frames ? (near[k] ? 1 : FOCUS_ATTEN) : g0;
    // linear crossfade over each frame from the previous frame's gain: no clicks
    for (let i = k * f; i < Math.min(s.length, (k + 1) * f); i++) {
      const t = (i - k * f) / f;
      const g = k === 0 ? g1 : g0 + (g1 - g0) * Math.min(1, t * 4);
      out[i] = Math.round(s[i]! * g);
    }
  }
  return { chunk: pcmChunkFromInt16(out, rate), attenuatedMs: far * FOCUS_FRAME_MS };
}

// ───────────── spoken commands while a task runs ─────────────

export type TaskCommand = 'stop' | 'pause' | 'resume' | 'yes' | 'no';

const PHRASES: Record<TaskCommand, string[]> = {
  stop: [
    'stop', 'stop it', 'stop that', 'stop now', 'stop the task', 'stop everything', 'please stop', 'cancel', 'cancel that', 'cancel it', 'cancel the task', 'abort', 'never mind', 'nevermind', 'enough', 'that s enough', 'thats enough',
    'arrete', 'arrete toi', 'arrete ca', 'arrete tout', 'arrete la tache', 'arretez', 'arretez tout', 'stoppe', 'stop la tache', 'annule', 'annuler', 'annule tout', 'annule la tache', 'laisse tomber', 'ca suffit', 'c est bon arrete', 'non arrete', 'non stop',
  ],
  pause: [
    'pause', 'wait', 'wait a second', 'wait a minute', 'hold on', 'hold on a second', 'pause it', 'pause the task', 'one moment', 'one second',
    'attends', 'attendez', 'attends une seconde', 'attends un peu', 'attends deux secondes', 'attends un instant', 'mets en pause', 'met en pause', 'pause s il te plait', 'un instant', 'une seconde', 'une minute', 'minute',
  ],
  resume: [
    'resume', 'continue', 'go on', 'carry on', 'keep going', 'go ahead',
    'reprends', 'reprend', 'reprenez', 'reprendre', 'continue', 'continuez', 'vas y', 'allez y', 'tu peux reprendre', 'tu peux continuer', 'c est bon reprends', 'c est bon continue', 'on continue', 'on reprend',
  ],
  yes: ['yes', 'yes please', 'yeah', 'yep', 'ok', 'okay', 'confirm', 'confirmed', 'go ahead', 'do it', 'oui', 'oui vas y', 'oui oui', 'ouais', 'd accord', 'daccord', 'ok vas y', 'vas y', 'confirme', 'je confirme', 'valide', 'c est bon', 'oui c est bon'],
  no: ['no', 'no thanks', 'nope', 'don t', 'dont', 'deny', 'non', 'non merci', 'surtout pas', 'refuse', 'je refuse', 'pas maintenant'],
};

const commandKey = (text: string) =>
  normalizeText(text.replace(/[-’']/g, ' '))
    .replace(/^(?:ok|okay|hey|please|stp|s il te plait|s il vous plait|euh|alors)\s+(?=\S)/, '')
    .replace(/\s+(?:please|stp|s il te plait|s il vous plait|now|maintenant|tout de suite)$/, '')
    // "arrête, arrête" / "stop stop stop"
    .replace(/\b(\w+)(?:\s+\1\b)+/g, '$1');

/**
 * The command a whole utterance is, or `null` ("arrête", "Stop !", "attends", "reprends",
 * "oui", "non"…). `for`: which commands count in this situation (a "continue" is not a "yes").
 */
export function taskCommand(text: string, allowed: readonly TaskCommand[] = ['stop', 'pause', 'resume']): TaskCommand | null {
  const k = commandKey(text);
  if (!k) return null;
  for (const c of allowed) if (PHRASES[c].includes(k)) return c;
  return null;
}

/**
 * Like `taskCommand`, but the command may be the first or the last clause of what was heard
 * ("Arrête !" said while a TV talks is cut together with it: "… la météo. Arrête !").
 */
export function taskCommandIn(text: string, allowed: readonly TaskCommand[] = ['stop', 'pause', 'resume']): TaskCommand | null {
  const whole = taskCommand(text, allowed);
  if (whole) return whole;
  const parts = text
    .split(/[.!?;…]+|,\s+/u)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 2) return null;
  return taskCommand(parts[parts.length - 1]!, allowed) ?? taskCommand(parts[0]!, allowed);
}

// ───────────── noise transcripts ─────────────

const NOISE_TEXT = [
  // subtitle credits / sign-offs Whisper produces on noise or silence
  /sous-?titr(es|age)/i,
  /amara\.org/i,
  /merci d'avoir regard/i,
  /thanks? (you )?for watching/i,
  /subtitles? by/i,
  /please subscribe/i,
  /abonnez-vous/i,
  /^\W*(you|thank you|thanks|merci|merci beaucoup|bye|au revoir|hmm+|mmh+|euh+|ah+|oh+|uh+|um+)\W*$/i,
  // sound descriptions: "[Musique]", "(applaudissements)", "*rires*", "♪"
  /^\s*[[(*♪].*[\])*♪]\s*$/u,
  /^[\s♪♫]+$/u,
];

/**
 * True when a transcript is what a recogniser returns for noise rather than speech:
 *  - a known subtitle-credit / filler phrase ("Merci.", "Sous-titrage…", "[Musique]");
 *  - the same short token repeated ("DESU DESU DESU", "대쓰 대쓰 대쓰");
 *  - spelled-out letters ("L.O.U.T.E.S.T.E.S.", "A. B. C. D.") — the user's first take of 18/12;
 *  - no letter at all, or a script that cannot be the spoken language (Hangul for French).
 */
export function isNoiseTranscript(text: string, language?: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (!/\p{L}/u.test(t)) return true;
  if (NOISE_TEXT.some((r) => r.test(t))) return true;
  // Spelled-out single letters: 4 or more letters each followed by a dot / space / dash.
  const compact = t.replace(/\s+/g, '');
  if (/^(?:\p{L}[.\-·]){3,}\p{L}?[.!?]?$/u.test(compact)) return true;
  if (/^(?:\p{L}\s+){3,}\p{L}[.!?]?$/u.test(t)) return true;
  const words = t
    .toLowerCase()
    .split(/[\s.,!?;:…、。！？]+/u)
    .filter(Boolean);
  if (words.length >= 3) {
    const counts = new Map<string, number>();
    for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1);
    const top = Math.max(...counts.values());
    if (counts.size <= 2 && top >= 3) return true;
  }
  if (language && /^(fr|en|es|de|it|pt|nl)\b/i.test(language)) {
    const letters = [...t].filter((c) => /\p{L}/u.test(c));
    const foreign = letters.filter((c) => /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Arabic}\p{Script=Cyrillic}\p{Script=Thai}\p{Script=Hebrew}]/u.test(c));
    if (letters.length && foreign.length / letters.length > 0.5) return true;
  }
  return false;
}

/**
 * Enough words to be an instruction for a running task (default `duringTask: 'steer'`): two
 * words and six letters at least ("Plutôt Lyon", "Cherche le musée"). Noise transcripts are
 * already dropped by `isNoiseTranscript`; a lone "euh" / "ok" is not an instruction.
 */
export function isSteerSentence(text: string): boolean {
  const words = normalizeText(text).split(' ').filter((w) => w.length > 0);
  return words.length >= 2 && words.join('').length >= 6;
}

const MUTE_PHRASES = [
  'coupe le micro', 'coupe le micro s il te plait', 'coupe ton micro', 'coupe le son du micro', 'coupe le microphone', 'micro coupe', 'mets le micro en sourdine', 'ferme le micro', 'arrete d ecouter', 'arrete de m ecouter', 'n ecoute plus',
  'mute', 'mute the mic', 'mute the microphone', 'mute mic', 'stop listening', 'turn off the mic', 'turn off the microphone',
];

/** "Coupe le micro" / "mute the mic": mutes the conversation microphone (the task goes on). */
export function isMuteCommand(text: string): boolean {
  const k = normalizeText(text.replace(/[-’']/g, ' '))
    .replace(/^(?:ok|okay|hey|please|stp|alors|bon)\s+(?=\S)/, '')
    .replace(/\s+(?:please|stp|s il te plait|s il vous plait|maintenant)$/, '');
  return MUTE_PHRASES.includes(k);
}

/** A sentence clear enough to steer a running task (opt-in `duringTask: 'steer'`). */
export function isClearSentence(text: string): boolean {
  const words = normalizeText(text).split(' ').filter((w) => w.length > 0);
  return words.length >= 3 && words.filter((w) => w.length >= 3).length >= 2;
}
