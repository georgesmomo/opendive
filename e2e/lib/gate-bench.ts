/// <reference types="node" />
/**
 * Near-voice gate bench (Lot V3): how many of the USER's utterances the voice isolation rejects, and
 * how many noise / far-voice utterances it lets through to the recogniser, per condition and per
 * isolation level, through the REAL native capture chain (crates/od-audio/examples/isolation_bench)
 * and the app's gate (packages/core/src/voice/isolation.ts). No network: the gate decides before
 * any STT call, so "passed" = "would have been sent to the recogniser".
 *
 *   tsx e2e/lib/gate-bench.ts <out-dir> --gate after|before [--bin <isolation_bench>] [--levels strict]
 *        [--only cond,...] [--dump]
 *
 * --gate before = the 0.3.0 rule (NearVoiceTracker + gateUtterance with its 8 dB margin, frozen
 * below) on the segments cut by --bin (pass the 0.3.0 example binary for a true "before");
 * --gate after  = the current UserVoiceRange + judgeUtterance.
 * Human-variation conditions: the same near voice (onyx fixtures) at −15, −22, −28, −32 dBFS in a
 * shuffled order, short replies ("Oui.", "Non.", "Stop.", "Vas-y."), sentences trailing off by 14 dB,
 * over a laptop room floor (−50 dBFS hiss, or the user's room with bursts).
 * Writes <out>/results-<gate>.json and prints one line per condition × level.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { SegmentStats, VoiceIsolation } from '../../packages/core/src/contracts/platform';
import { analyseSpeech, judgeUtterance, pcmChunkFromInt16, UserVoiceRange } from '../../packages/core/src/voice/index';
import { background, farVoice, FX, place, RATE, readMono, writeWav, type Region } from './noise-mix';

const argv = process.argv.slice(2);
const OUT = argv[0];
const opt = (n: string) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
if (!OUT || !opt('gate')) {
  console.error('usage: gate-bench.ts <out-dir> --gate after|before [--bin path] [--levels strict] [--only a,b] [--dump]');
  process.exit(2);
}
const GATE_KIND = opt('gate') as 'after' | 'before';
const LEVELS = (opt('levels') ?? 'light,standard,strict,max').split(',') as VoiceIsolation[];
const ONLY = opt('only')?.split(',');
const DUMP = argv.includes('--dump');
/** --busy: as if a task were running (no doubt zone). */
const BUSY = argv.includes('--busy');
const BIN = opt('bin') ?? join(process.env.CARGO_TARGET_DIR ?? join(homedir(), '.cache/opendive/target'), 'debug/examples/isolation_bench');
mkdirSync(OUT, { recursive: true });

// ───────────── the 0.3.0 gate, frozen (for "before") ─────────────
const OLD_GATE: Record<string, { minVoicedMs: number; minSnrDb: number; belowUserDb: number; minVoiceDbfs: number; minVoiceProb: number }> = {
  light: { minVoicedMs: 180, minSnrDb: 6, belowUserDb: 16, minVoiceDbfs: -62, minVoiceProb: 0.45 },
  standard: { minVoicedMs: 270, minSnrDb: 9, belowUserDb: 11, minVoiceDbfs: -55, minVoiceProb: 0.6 },
  strict: { minVoicedMs: 360, minSnrDb: 12, belowUserDb: 8, minVoiceDbfs: -48, minVoiceProb: 0.75 },
  max: { minVoicedMs: 450, minSnrDb: 15, belowUserDb: 5, minVoiceDbfs: -42, minVoiceProb: 0.85 },
};
const OLD_PRIOR: Record<string, number> = { strict: -24, max: -23 };
class OldTracker {
  ref: number | null = null;
  learn(s: SegmentStats) {
    if (!(s.voicedMs >= 200) || !(s.voiceDbfs > -90)) return;
    const v = s.voiceDbfs;
    const cur = this.ref;
    this.ref = cur === null ? v : v > cur ? 0.5 * cur + 0.5 * v : 0.85 * cur + 0.15 * v;
  }
}
function oldGate(s: SegmentStats, level: string, user: number | null): { ok: boolean; why: string } {
  const p = OLD_GATE[level]!;
  if (s.voicedMs < p.minVoicedMs) return { ok: false, why: 'short' };
  if (s.voiceProb < p.minVoiceProb) return { ok: false, why: 'unsure' };
  if (s.snrDb < p.minSnrDb) return { ok: false, why: 'snr' };
  if (s.voiceDbfs < p.minVoiceDbfs) return { ok: false, why: 'quiet' };
  if (user !== null && s.voiceDbfs < user - p.belowUserDb) return { ok: false, why: 'far' };
  return { ok: true, why: '' };
}

// ───────────── conditions ─────────────
const USER_FX = ['u-meteo', 'u-calcul', 'u-oui', 'u-capitale', 'u-non', 'u-suite', 'u-vasy', 'u-paris', 'u-stop', 'u-mail', 'u-arrete', 'u-plutot', 'u-attends', 'u-reprends', 'u-coupe'];
const SHORT = new Set(['u-oui', 'u-non', 'u-vasy', 'u-stop', 'u-arrete', 'u-attends', 'u-reprends']);
/** Loudness of the same person between takes (dBFS), as measured on the user's laptop: −15…−32. */
const LEVEL_SEQ = [-15, -28, -22, -32, -18, -30, -25, -31, -16, -27, -21, -32, -24, -29, -15, -31];

interface Utt {
  fx: string;
  db: number;
  /** trailing off: the gain falls by this many dB from the start to the end of the take */
  fadeDb?: number;
}
interface Cond {
  name: string;
  /** user utterances in order (with gaps) */
  user?: Utt[];
  /** background: kind, level */
  bg: Array<{ kind: Parameters<typeof background>[0]; db: number }>;
  secs?: number;
  /** far voice saying stop (across the room) at this level, every few seconds */
  farStop?: number;
  /** pre-learnt user levels (a session already in progress) */
  learnt?: number[];
}

function humanSeq(n: number, offset = 0, fadeEvery = 4): Utt[] {
  const out: Utt[] = [];
  for (let i = 0; i < n; i++) {
    const fx = USER_FX[(i + offset) % USER_FX.length]!;
    const db = LEVEL_SEQ[(i + offset) % LEVEL_SEQ.length]!;
    out.push({ fx, db, ...(i % fadeEvery === fadeEvery - 1 && !SHORT.has(fx) ? { fadeDb: 14 } : {}) });
  }
  return out;
}
const SHORTS: Utt[] = ['u-oui', 'u-non', 'u-stop', 'u-vasy', 'u-oui', 'u-non', 'u-stop', 'u-vasy'].map((fx, i) => ({ fx, db: [-22, -28, -18, -30, -25, -32, -15, -27][i]! }));
/** Learnt levels are MEASURED levels (SegmentStats.voiceDbfs): a take placed at −22 measures ≈ −19. */
const WIDE = [-13, -19, -24, -28];

const CONDS: Cond[] = [
  { name: 'human-quiet-room', user: humanSeq(32), bg: [{ kind: 'quiet', db: -50 }] },
  { name: 'human-user-room', user: humanSeq(32, 5), bg: [{ kind: 'room', db: -46 }] },
  { name: 'human-quiet-first', user: [{ fx: 'u-paris', db: -30 }, { fx: 'u-oui', db: -32 }, ...humanSeq(10, 3)], bg: [{ kind: 'quiet', db: -50 }] },
  { name: 'human-fan', user: humanSeq(16, 9), bg: [{ kind: 'fan', db: -44 }] },
  { name: 'short-replies', user: [{ fx: 'u-meteo', db: -18 }, ...SHORTS], bg: [{ kind: 'quiet', db: -50 }] },
  // noise only, the user's voice already learnt at −22 (a session in progress) / over a wide range
  ...(['-22', 'wide'] as const).flatMap((k) => {
    const learnt = k === 'wide' ? WIDE : [-19];
    const sfx = k === 'wide' ? '-wide' : '';
    return [
      { name: `tv-40${sfx}`, bg: [{ kind: 'quiet' as const, db: -52 }, { kind: 'tv' as const, db: -40 }], secs: 30, learnt },
      { name: `tv-36${sfx}`, bg: [{ kind: 'quiet' as const, db: -52 }, { kind: 'tv' as const, db: -36 }], secs: 30, learnt },
      { name: `babble-34${sfx}`, bg: [{ kind: 'quiet' as const, db: -52 }, { kind: 'babble' as const, db: -34 }], secs: 30, learnt },
      { name: `keyboard-24${sfx}`, bg: [{ kind: 'quiet' as const, db: -52 }, { kind: 'keyboard' as const, db: -24 }], secs: 20, learnt },
      { name: `music-32${sfx}`, bg: [{ kind: 'quiet' as const, db: -52 }, { kind: 'music' as const, db: -32 }], secs: 20, learnt },
      { name: `room-40${sfx}`, bg: [{ kind: 'room' as const, db: -40 }], secs: 20, learnt },
      { name: `far-stop-36${sfx}`, bg: [{ kind: 'quiet' as const, db: -55 }], farStop: -36, secs: 20, learnt },
    ];
  }),
  // nothing learnt yet: the TV talks first
  { name: 'tv-40-first', bg: [{ kind: 'quiet', db: -52 }, { kind: 'tv', db: -40 }], secs: 30 },
  // the user talks while the TV plays
  { name: 'user-over-tv-40', user: humanSeq(12, 2), bg: [{ kind: 'quiet', db: -52 }, { kind: 'tv', db: -40 }] },
];

function fade(x: Float32Array, db: number): Float32Array {
  const n = x.length;
  return x.map((v, i) => v * 10 ** ((-db * (i / n)) / 20));
}

function build(c: Cond): { path: string; regions: Region[] } {
  const GAP = 2400;
  let secs = c.secs ?? 0;
  const user = c.user ?? [];
  const speech = user.map((u) => readMono(join(FX, `${u.fx}.wav`)));
  if (user.length) secs = Math.max(secs, (speech.reduce((a, s) => a + (s.length / RATE) * 1000 + GAP, 1500)) / 1000 + 1);
  const x = new Float32Array(Math.round(secs * RATE));
  for (const [k, b] of c.bg.entries()) {
    const y = background(b.kind, secs, b.db, 11 + k);
    for (let i = 0; i < x.length; i++) x[i]! += y[i] ?? 0;
  }
  if (c.farStop !== undefined) {
    const s = farVoice(readMono(join(FX, 'tv-stop.wav')));
    for (let t = 1500; t < secs * 1000 - 3000; t += 4500) place(x, s, t, c.farStop);
  }
  const regions: Region[] = [];
  let at = 1500;
  user.forEach((u, i) => {
    const s = speech[i]!;
    regions.push(place(x, u.fadeDb ? fade(s, u.fadeDb) : s, at, u.db, `${u.fx}@${u.db}${u.fadeDb ? 'v' : ''}`));
    at += (s.length / RATE) * 1000 + GAP;
  });
  const path = join(OUT, `${c.name}.wav`);
  writeWav(path, x);
  return { path, regions, activity: activityOf(x) };
}

/**
 * What the controller's "isolated" uses is the native activity meter (90 ms reports: level, noise,
 * voice probability). Offline proxy: 90 ms frames more than 12 dB over the file's 10th-percentile
 * level (energy only, so a keyboard counts as activity too: the pessimistic side for "isolated").
 */
function activityOf(x: Float32Array): boolean[] {
  const f = Math.round(RATE * 0.09);
  const lv: number[] = [];
  for (let o = 0; o + f <= x.length; o += f) {
    let e = 0;
    for (let i = o; i < o + f; i++) e += x[i]! * x[i]!;
    lv.push(10 * Math.log10(e / f + 1e-12));
  }
  const floor = [...lv].sort((a, b) => a - b)[Math.floor(lv.length * 0.1)] ?? -100;
  return lv.map((l) => l > floor + 12);
}
/** No activity in the 1.5 s before `startMs` (the segment start includes ≈ 300 ms of pre-roll). */
function isolatedAt(act: boolean[], startMs: number): boolean {
  const a = Math.max(0, Math.floor((startMs + 300 - 1200) / 90));
  const b = Math.max(0, Math.floor((startMs + 200) / 90));
  for (let k = a; k < b; k++) if (act[k]) return false;
  return true;
}

function chunkOf(path: string) {
  const b = readFileSync(path);
  const n = (b.length - 44) >> 1;
  const s = new Int16Array(n);
  for (let i = 0; i < n; i++) s[i] = b.readInt16LE(44 + i * 2);
  return pcmChunkFromInt16(s, 16000);
}

interface Seg {
  type: 'segment';
  file: string;
  level: VoiceIsolation;
  startMs: number;
  endMs: number;
  durationMs: number;
  stats: SegmentStats | null;
  light: string;
}

const conds = CONDS.filter((c) => !ONLY || ONLY.includes(c.name));
const built = conds.map((c) => ({ c, ...build(c) }));
const lines = execFileSync(BIN, [join(OUT, 'segments'), ...built.map((b) => b.path), '--levels', LEVELS.join(',')], { encoding: 'utf8', maxBuffer: 256 << 20 })
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l) as Seg | { type: 'run' });

const rows: Array<Record<string, unknown>> = [];
for (const { c, regions, activity } of built) {
  for (const level of LEVELS) {
    const segs = lines.filter((l): l is Seg => l.type === 'segment' && l.file === c.name && l.level === level);
    let clock = 0;
    const range = new UserVoiceRange(() => clock);
    const old = new OldTracker();
    for (const v of c.learnt ?? []) {
      const st = { isolation: level, voicedMs: 1200, voiceDbfs: v, noiseDbfs: -50, snrDb: 40, voiceProb: 0.97, denoised: false, brightnessDb: null };
      range.learn(st);
      old.learn(st);
    }
    // what the controller knows: the end of the previous utterance, the last accepted turn
    let prevEnd = -1e9;
    let lastTurn = c.learnt?.length ? 0 : -1e9;
    const accepted = new Set<number>();
    let noisePassed = 0;
    let noiseSegs = 0;
    const why: Record<string, number> = {};
    const out: string[] = [];
    for (const s of segs) {
      const ri = regions.findIndex((r) => s.startMs < r.endMs + 300 && s.endMs > r.startMs - 300);
      const a = analyseSpeech(chunkOf(s.light));
      let ok: boolean;
      let w = '';
      if (!s.stats) ok = a.hasSpeech;
      else if (GATE_KIND === 'before') {
        const g = oldGate(s.stats, level, old.ref ?? OLD_PRIOR[level] ?? null);
        ok = g.ok && a.hasSpeech;
        w = g.ok ? (a.hasSpeech ? '' : 'no-voice') : g.why;
        if (ok && ri >= 0) old.learn(s.stats);
      } else {
        clock = s.endMs;
        const ctx = { isolated: s.startMs >= 1700 && s.startMs - prevEnd >= 1200 && isolatedAt(activity, s.startMs), engaged: s.endMs - lastTurn <= 180_000, busy: BUSY };
        const g = judgeUtterance(s.stats, level, range, ctx);
        if (!g.ok) range.noteRejected(s.stats, g);
        // with the isolation's statistics the native already found clear voice: the controller
        // no longer requires the energy speech check (it still measures for the gain)
        const a2 = { hasSpeech: true };
        ok = g.ok && a2.hasSpeech;
        w = g.ok ? (a2.hasSpeech ? (g.doubt ? 'doubt' : '') : 'no-voice') : g.why;
        // a transcribed near-voice turn (noise would be rejected by the recogniser / the text
        // filter in most cases: counted here as passed, the pessimistic side)
        if (ok && ri >= 0) {
          range.learn(s.stats, g.ok && g.doubt === true);
          lastTurn = s.endMs;
        }
        if (ok && g.ok && g.doubt) why.doubt = (why.doubt ?? 0) + 1;
      }
      prevEnd = s.endMs;
      if (ri < 0) {
        noiseSegs++;
        if (ok) noisePassed++;
      } else if (ok) accepted.add(ri);
      if (!ok) why[w] = (why[w] ?? 0) + 1;
      const st = s.stats;
      if (DUMP)
        out.push(
          `${ri >= 0 ? regions[ri]!.file : 'NOISE'} ${s.startMs}-${s.endMs} ${ok ? 'PASS' : `drop(${w})`} ${st ? `v=${st.voicedMs} far=${st.farMs ?? '-'} db=${st.voiceDbfs} n=${st.noiseDbfs} snr=${st.snrDb} p=${st.voiceProb} br=${st.brightnessDb ?? '-'} dip=${st.dipDb ?? '-'} cdip=${st.cleanDipDb ?? '-'}` : ''}`,
        );
    }
    const userN = regions.length;
    const missed = regions.filter((_, i) => !accepted.has(i)).map((r) => r.file);
    rows.push({ condition: c.name, level, gate: GATE_KIND, userUtterances: userN, userRejected: missed.length, missed, noiseSegments: noiseSegs, noisePassed, why });
    console.log(`${c.name.padEnd(22)} ${level.padEnd(8)} user ${userN - missed.length}/${userN} rejected ${missed.length}${missed.length ? ` [${missed.join(' ')}]` : ''} | noise passed ${noisePassed}/${noiseSegs} | ${JSON.stringify(why)}`);
    if (DUMP) for (const l of out) console.log(`    ${l}`);
  }
}
writeFileSync(join(OUT, `results-${GATE_KIND}.json`), JSON.stringify(rows, null, 1));
