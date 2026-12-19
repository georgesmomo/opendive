/**
 * The near-voice decision (Lot V3): is this utterance the user talking to OpenDive, or a noise, a
 * TV, someone across the room? It replaces the 0.3.0 rule "at most 8 dB below the user's learnt
 * level, at least 360 ms of near voice", which rejected the user's own voice again and again on
 * their laptop (18/12, 22:07–22:10 UTC): the same person, in the same chair, reached the
 * microphone anywhere between −15 and −32 dBFS from one take to the next, with a voice probability
 * of 0.92–0.99 and 40–60 dB over the background every time.
 *
 *   const range = new UserVoiceRange();
 *   const g = judgeUtterance(stats, 'strict', range, { isolated, engaged, busy });
 *   if (g.ok) { …transcribe…; range.learn(stats) } else range.noteRejected(stats, g);
 *
 * Cues, together:
 *  1. hard floors: clear-voice duration (a "oui" holds 120–250 ms), RNNoise voice probability,
 *     denoised signal-to-noise, absolute level;
 *  2. level against the user's TYPICAL level (median of their accepted takes; an assumed one
 *     before the first take): plainly near down to `belowTypicalDb` under it, and down to
 *     `extendDb` under the quietest take actually accepted;
 *  3. a doubt zone below that, down to `belowTypicalDb + doubtDb` under the typical level: a soft
 *     take is accepted when everything else says "the user" — voice probability ≥ 0.9, ≥ 30 dB
 *     over the background, ≥ 12 dB over the room — and nothing else was heard in the 1.2 s before
 *     it (a TV or people talking on and on never are), while a conversation is going on (a turn
 *     accepted or an answer spoken in the last 3 minutes). Before any conversation, the second
 *     such take within 3 minutes is accepted (the app adapts by itself after one miss, the user
 *     never has to change a setting); once accepted, a take extends the range;
 *  4. while a task runs the floor does not extend with soft takes and the doubt zone is half as
 *     deep (2 dB in "strict"): noise must never steer a task.
 * "A conversation is going on" = a turn accepted or an answer spoken in the last 3 minutes;
 * merely entering the voice mode is not (a TV already talking would be taken for the user).
 * What stays far: anything more than `belowTypicalDb + doubtDb` under the user's typical level
 * (14 dB in "strict"), a TV / people talking on and on (never isolated, no conversation turn),
 * anything that is not voice-like. Not speaker identification: two people as close and as loud
 * are both "near voice".
 */
import type { SegmentStats, VoiceIsolation } from '../contracts/platform';

export interface JudgeParams {
  /** Clear near-voice windows an utterance needs, ms. */
  minVoicedMs: number;
  /** The same for a stop / pause / yes / no while a task runs. */
  minCommandVoicedMs: number;
  /** Denoised voice over the denoised background, dB. */
  minSnrDb: number;
  /** Absolute level, dBFS. */
  minVoiceDbfs: number;
  /** Mean RNNoise voice probability of the voiced windows. */
  minVoiceProb: number;
  /** Plainly near down to this many dB under the user's typical level… */
  belowTypicalDb: number;
  /** …or this many under the quietest accepted take (never past the doubt zone's bottom). */
  extendDb: number;
  /** Doubt zone under that, dB (0 = none). */
  doubtDb: number;
  /** The user's typical level assumed before any take was accepted (null = no level rule). */
  priorTypicalDbfs: number | null;
}

/**
 * Per level, monotonic: each step up is stricter on every number. Chosen on the bench
 * (e2e/lib/gate-bench.ts, docs/PROGRESS.md « Lot V3 »).
 */
export const JUDGE: Record<Exclude<VoiceIsolation, 'off'>, JudgeParams> = {
  light: { minVoicedMs: 60, minCommandVoicedMs: 60, minSnrDb: 8, minVoiceDbfs: -62, minVoiceProb: 0.45, belowTypicalDb: 16, extendDb: 6, doubtDb: 8, priorTypicalDbfs: null },
  standard: { minVoicedMs: 90, minCommandVoicedMs: 90, minSnrDb: 16, minVoiceDbfs: -56, minVoiceProb: 0.6, belowTypicalDb: 11, extendDb: 4, doubtDb: 7, priorTypicalDbfs: -21 },
  strict: { minVoicedMs: 120, minCommandVoicedMs: 90, minSnrDb: 20, minVoiceDbfs: -50, minVoiceProb: 0.7, belowTypicalDb: 8, extendDb: 2, doubtDb: 6, priorTypicalDbfs: -21 },
  max: { minVoicedMs: 180, minCommandVoicedMs: 120, minSnrDb: 26, minVoiceDbfs: -44, minVoiceProb: 0.8, belowTypicalDb: 6, extendDb: 0, doubtDb: 0, priorTypicalDbfs: -21 },
};

/** What makes an utterance "user-like" apart from its level. */
export const USER_LIKE = { minProb: 0.9, minSnrDb: 30, minPresenceDb: 12, maxDoubtVoicedMs: 3000 };
/** A second isolated, user-like soft take within this long of a rejected one is accepted. */
const RETRY_MS = 3 * 60_000;

export interface VoiceRangeInfo {
  /** Median of the accepted takes (with the prior while fewer than 3), dBFS. */
  typical: number;
  /** Quietest accepted take, dBFS. */
  low: number;
  /** Loudest accepted take, dBFS. */
  high: number;
  /** Accepted takes it is learnt from. */
  takes: number;
}

export type JudgeResult =
  | { ok: true; doubt?: boolean; detail?: string }
  | { ok: false; why: 'short' | 'snr' | 'quiet' | 'far' | 'unsure'; detail: string; userLike?: boolean; doubtZone?: boolean; isolated?: boolean };

export interface JudgeContext {
  /** A stop / pause / yes / no is expected: shorter minimum duration. */
  command?: boolean;
  /** No other voice was heard in the 1.5 s before this utterance started. */
  isolated?: boolean;
  /** A conversation is going on: a turn was accepted, or the agent spoke, in the last 3 minutes. */
  engaged?: boolean;
  /** A task is running: plain floor only, no doubt zone. */
  busy?: boolean;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * The user's own voice, learnt over the accepted turns (the last 24, at most 20 minutes old).
 * Forgets slowly: after 2 minutes without an accepted turn everything drifts down by 1 dB a
 * minute (at most 10 dB: the user may have moved away from the microphone).
 */
export class UserVoiceRange {
  private takes: Array<{ db: number; at: number; soft?: true }> = [];
  private lastDoubtReject = -Infinity;

  constructor(private readonly now: () => number = () => Date.now()) {}

  /**
   * `soft`: a take accepted in the doubt zone. It extends the range downwards (`low`) but never
   * moves the typical level: one soft take must not open the door to the room.
   */
  learn(stats: Pick<SegmentStats, 'voiceDbfs' | 'voicedMs'>, soft = false): void {
    if (!(stats.voicedMs >= 60) || !(stats.voiceDbfs > -90)) return;
    const t = this.now();
    this.takes.push({ db: stats.voiceDbfs, at: t, ...(soft ? { soft: true } : {}) });
    this.takes = this.takes.filter((x) => t - x.at <= 20 * 60_000).slice(-24);
  }

  /**
   * Called with every rejection: an isolated user-like soft take missed in the doubt zone (no
   * conversation yet) arms the adaptation — the next one within 3 minutes is accepted.
   */
  noteRejected(_stats: Pick<SegmentStats, 'voiceDbfs'>, g: JudgeResult): void {
    if (!g.ok && g.userLike && g.doubtZone && g.isolated) this.lastDoubtReject = this.now();
  }

  /** An isolated, user-like soft take was rejected a moment ago: this is the second one. */
  retrying(): boolean {
    return this.now() - this.lastDoubtReject <= RETRY_MS;
  }

  range(prior: number | null): VoiceRangeInfo | null {
    const all = this.takes.map((x) => x.db);
    if (!all.length) return null;
    const dbs = this.takes.filter((x) => !x.soft).map((x) => x.db);
    const t = this.now();
    const last = Math.max(...this.takes.map((x) => x.at));
    const drift = Math.min(10, Math.max(0, (t - last) / 60_000 - 2));
    const pool = dbs.length >= 3 || prior === null ? dbs : [...dbs, prior];
    const high = dbs.length ? Math.max(...dbs) : Math.max(...all);
    // never more than 6 dB under the loudest take: many soft takes (or a TV merged into a take)
    // must not drag the reference down to the level of the room
    const typical = Math.max(pool.length ? median(pool) : high, high - 6);
    return { typical: typical - drift, low: Math.min(...all) - drift, high: high - drift, takes: all.length };
  }

  reset(): void {
    this.takes = [];
    this.lastDoubtReject = -Infinity;
  }
}

const r1 = (x: number) => Math.round(x * 10) / 10;

/** Is this utterance the user's near voice? `stats` absent (isolation off, older native) = yes. */
export function judgeUtterance(stats: SegmentStats | undefined, level: VoiceIsolation, range: UserVoiceRange | null, ctx: JudgeContext = {}): JudgeResult {
  if (!stats || level === 'off' || stats.isolation === 'off') return { ok: true };
  const p = JUDGE[level];
  const minVoiced = ctx.command ? p.minCommandVoicedMs : p.minVoicedMs;
  if (stats.voicedMs < minVoiced) return { ok: false, why: 'short', detail: `near voice ${stats.voicedMs} ms < ${minVoiced} ms` };
  if (stats.voiceProb < p.minVoiceProb) return { ok: false, why: 'unsure', detail: `voice probability ${stats.voiceProb} < ${p.minVoiceProb}` };
  if (stats.snrDb < p.minSnrDb) return { ok: false, why: 'snr', detail: `snr ${r1(stats.snrDb)} dB < ${p.minSnrDb} dB` };
  if (stats.voiceDbfs < p.minVoiceDbfs) return { ok: false, why: 'quiet', detail: `voice ${r1(stats.voiceDbfs)} dBFS < ${p.minVoiceDbfs} dBFS` };
  const r = range ? range.range(p.priorTypicalDbfs) : null;
  const typical = r ? r.typical : p.priorTypicalDbfs;
  if (typical === null) return { ok: true };
  // while a task runs the doubt zone is half as deep (noise must never steer a task; a TV is never "alone")
  const bottom = typical - p.belowTypicalDb - (ctx.busy ? p.doubtDb / 2 : p.doubtDb);
  let floor = Math.max(bottom, Math.min(typical - p.belowTypicalDb, r ? r.low - p.extendDb : Infinity));
  // Fewer than 3 takes: the range is not known yet; never stricter than the assumed level allows
  // (3 dB of extra room: a first loud take must not make the next, softer one "far").
  // (not while a task runs: then the plain floor holds, noise must never steer a task)
  if (p.priorTypicalDbfs !== null && !ctx.busy && (!r || r.takes < 3)) floor = Math.min(floor, p.priorTypicalDbfs - p.belowTypicalDb - 3);
  const presence = stats.voiceDbfs - stats.noiseDbfs;
  const userLike = stats.voiceProb >= USER_LIKE.minProb && stats.snrDb >= USER_LIKE.minSnrDb && presence >= USER_LIKE.minPresenceDb;
  // While a task runs with fewer than 3 takes learnt, one or two loud takes must not make the floor
  // stricter than it was before any take (the assumed level's plain floor): a user-like voice down
  // to there is the user (seen: one take at -14.6 dBFS, then a normal -26.2 dBFS one dropped 0.4 dB
  // under the floor). Noise is no closer to passing than with no take learnt at all.
  if (p.priorTypicalDbfs !== null && ctx.busy && r && r.takes < 3 && userLike && stats.voiceDbfs >= p.priorTypicalDbfs - p.belowTypicalDb) {
    floor = Math.min(floor, p.priorTypicalDbfs - p.belowTypicalDb);
  }
  // Before the user's voice is known, a voice more than 6 dB under the assumed level must be very
  // clear to count (a café or a TV already talking when the voice mode opens is not that clear).
  const unknownAndQuiet = !r && stats.voiceDbfs < typical - 6 && !(stats.voiceProb >= 0.95 && stats.snrDb >= 40);
  if (stats.voiceDbfs >= floor && !unknownAndQuiet) return { ok: true };
  // a soft take is a turn of a few seconds; a voice talking on for longer is a TV, a talk show…
  const doubtZone = p.doubtDb > 0 && stats.voiceDbfs >= bottom && stats.voicedMs <= USER_LIKE.maxDoubtVoicedMs;
  const where = `voice ${r1(stats.voiceDbfs)} dBFS, ${r1(typical - stats.voiceDbfs)} dB under the user's typical ${r1(typical)} dBFS${r ? ` (takes ${r1(r.low)}…${r1(r.high)}, ${r.takes})` : ' (assumed: no turn accepted yet)'}`;
  if (doubtZone && userLike && ctx.isolated && (ctx.engaged || range?.retrying())) {
    return { ok: true, doubt: true, detail: `${where}: soft but clear and alone${ctx.engaged ? '' : ', the second such take'}, taken for the user` };
  }
  return { ok: false, why: 'far', detail: `${where}, floor ${r1(floor)} dBFS${unknownAndQuiet && stats.voiceDbfs >= floor ? ', not clear enough before the user’s voice is known' : ''}${ctx.busy ? ' (a task runs)' : ''}`, userLike, doubtZone, isolated: ctx.isolated === true };
}
