/// <reference types="node" />
/**
 * Voice-isolation bench: false triggers and STT word accuracy, per noise condition and per
 * isolation level, through the REAL native capture chain (crates/od-audio/examples/isolation_bench)
 * and the REAL OpenAI recogniser (whisper-1, French). Needs OPENAI_API_KEY (key wrapper) and the
 * example built (`cargo build -p od-audio --example isolation_bench`).
 *
 *   tsx e2e/lib/isolation-bench.ts <out-dir> [--max-stt 170] [--only cond1,cond2] [--levels off,standard]
 *
 * "before" = level off: the energy VAD + the speech check + the noise-transcript filter that
 * shipped before this change; the other levels = RNNoise + near-voice gate + the new filter.
 * Writes <out>/results.json and <out>/table.md; STT answers are cached in
 * ~/.cache/opendive/lotI/stt-cache.json (same audio → no second call).
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { SegmentStats, VoiceIsolation } from '../../packages/core/src/contracts/platform';
import { analyseSpeech, base64ToBytes, focusNearVoice, gateUtterance, isNoiseTranscript, NearVoiceTracker, normaliseSpeech, pcmChunkFromInt16 } from '../../packages/core/src/voice/index';
import { registerVoicePhrasesFromLocales } from '../../packages/core/test/support/voice-phrases';

// the noise-transcript patterns are per language (locales/<lang>/voice.json), as in the app
registerVoicePhrasesFromLocales();

function wavHead(n: number): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'latin1');
  h.writeUInt32LE(36 + n, 4);
  h.write('WAVEfmt ', 8, 'latin1');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24);
  h.writeUInt32LE(32000, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36, 'latin1');
  h.writeUInt32LE(n, 40);
  return h;
}
import { background, FX, place, readMono, writeWav, type Background, type Region } from './noise-mix';

const key = process.env.OPENAI_API_KEY;
const argv = process.argv.slice(2);
const OUT = argv[0];
if (!OUT) {
  console.error('usage: isolation-bench.ts <out-dir> [--max-stt N] [--only a,b] [--levels off,standard]');
  process.exit(2);
}
const opt = (n: string) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const MAX_STT = Number(opt('max-stt') ?? 170);
const PER_RUN_STT = 6;
const LEVELS = (opt('levels') ?? 'off,light,standard,strict,max').split(',') as VoiceIsolation[];
const ONLY = opt('only')?.split(',');
const BIN = join(process.env.CARGO_TARGET_DIR ?? join(homedir(), '.cache/opendive/target'), 'debug/examples/isolation_bench');
const CACHE = join(homedir(), '.cache/opendive/lotI/stt-cache.json');
mkdirSync(OUT, { recursive: true });
mkdirSync(join(homedir(), '.cache/opendive/lotI'), { recursive: true });

const REF: Record<string, string> = {
  'u-meteo': 'Ouvre le navigateur et cherche la météo de demain à Lyon.',
  'u-capitale': "Quelle est la capitale de l'Italie ?",
};

interface Cond {
  name: string;
  bg: Background;
  db: number;
  speechDb?: number;
  secs: number;
  /** noise only: false triggers with the user's voice level already learnt (a session in progress) */
  noiseOnly?: boolean;
}
const CONDS: Cond[] = [
  { name: 'quiet', bg: 'quiet', db: -55, secs: 14 },
  { name: 'fan-snr15', bg: 'fan', db: -37, secs: 14 },
  { name: 'fan-snr8', bg: 'fan', db: -30, secs: 14 },
  { name: 'room-bursts', bg: 'room', db: -41, secs: 14 },
  { name: 'keyboard', bg: 'keyboard', db: -24, secs: 14 },
  { name: 'music', bg: 'music', db: -32, secs: 14 },
  { name: 'tv-voice-14dB', bg: 'tv', db: -36, secs: 14 },
  { name: 'babble', bg: 'babble', db: -34, secs: 14 },
  { name: 'quiet-mic', bg: 'quiet', db: -66, speechDb: -44, secs: 14 },
  { name: 'only-room', bg: 'room', db: -41, secs: 20, noiseOnly: true },
  { name: 'only-keyboard', bg: 'keyboard', db: -24, secs: 20, noiseOnly: true },
  { name: 'only-music', bg: 'music', db: -32, secs: 20, noiseOnly: true },
  { name: 'only-tv', bg: 'tv', db: -36, secs: 20, noiseOnly: true },
  { name: 'only-babble', bg: 'babble', db: -34, secs: 20, noiseOnly: true },
  { name: 'only-fan', bg: 'fan', db: -30, secs: 20, noiseOnly: true },
];

// ── the filter that shipped before (speech.ts, Lot V2) ──
const OLD_NOISE = [/sous-?titr(es|age)/i, /amara\.org/i, /merci d'avoir regard/i, /thanks? (you )?for watching/i, /subtitles? by/i, /please subscribe/i, /^\W*(you|thank you|merci)\W*$/i];
function oldNoise(t: string): boolean {
  t = t.trim();
  if (!t) return false;
  if (OLD_NOISE.some((r) => r.test(t))) return true;
  const w = t.toLowerCase().split(/[\s.,!?;:…、。！？]+/u).filter(Boolean);
  if (w.length >= 3) {
    const c = new Map<string, number>();
    for (const x of w) c.set(x, (c.get(x) ?? 0) + 1);
    if (c.size <= 2 && Math.max(...c.values()) >= 3) return true;
  }
  return false;
}

// ── STT with cache ──
const cache: Record<string, string> = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, 'utf8')) : {};
let sttCalls = 0;
async function stt(path: string): Promise<string | null> {
  const data = readFileSync(path);
  const h = createHash('sha1').update(data).digest('hex');
  if (h in cache) return cache[h]!;
  if (!key || sttCalls >= MAX_STT) return null;
  sttCalls++;
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(data)], { type: 'audio/wav' }), 'utterance.wav');
  form.append('model', 'whisper-1');
  form.append('language', 'fr');
  form.append('response_format', 'json');
  const res = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: form });
  const body = await res.text();
  if (!res.ok) throw new Error(`STT HTTP ${res.status}: ${body.slice(0, 200)}`);
  const text = ((JSON.parse(body) as { text?: string }).text ?? '').trim();
  cache[h] = text;
  writeFileSync(CACHE, JSON.stringify(cache));
  return text;
}

function chunkOf(path: string) {
  const b = readFileSync(path);
  const n = (b.length - 44) >> 1;
  const s = new Int16Array(n);
  for (let i = 0; i < n; i++) s[i] = b.readInt16LE(44 + i * 2);
  return pcmChunkFromInt16(s, 16000);
}

const NUM: Record<string, string> = { douze: '12', trente: '30' };
const words = (t: string) =>
  t
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[’']/g, ' ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((w) => NUM[w] ?? w);
function wer(ref: string, hyp: string): number {
  const r = words(ref);
  const h = words(hyp);
  const d = Array.from({ length: r.length + 1 }, (_, i) => [i, ...Array<number>(h.length).fill(0)]);
  for (let j = 1; j <= h.length; j++) d[0]![j] = j;
  for (let i = 1; i <= r.length; i++)
    for (let j = 1; j <= h.length; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (r[i - 1] === h[j - 1] ? 0 : 1));
  return r.length ? d[r.length]![h.length]! / r.length : 0;
}

interface Seg {
  type: 'segment';
  file: string;
  level: VoiceIsolation;
  index: number;
  startMs: number;
  endMs: number;
  durationMs: number;
  stats: SegmentStats | null;
  light: string;
  clean: string;
}
interface Run {
  type: 'run';
  file: string;
  level: VoiceIsolation;
  audioMs: number;
  segments: number;
  wallMs: number;
  isolationCpuMs: number;
  cpuPercentOfOneCore: number;
}

async function main() {
  const conds = CONDS.filter((c) => !ONLY || ONLY.includes(c.name));
  const regions: Record<string, Region[]> = {};
  const files: string[] = [];
  for (const c of conds) {
    const x = background(c.bg, c.secs, c.db, 11);
    const r: Region[] = [];
    if (!c.noiseOnly) {
      r.push(place(x, readMono(join(FX, 'u-meteo.wav')), 2500, c.speechDb ?? -22, 'u-meteo'));
      // (the onyx take of this sentence is misheard by Whisper even alone: the alloy one is used)
      r.push(place(x, readMono(join(FX, '..', 'fr-capitale.wav')), 9000, c.speechDb ?? -22, 'u-capitale'));
    }
    const p = join(OUT, `${c.name}.wav`);
    writeWav(p, x);
    files.push(p);
    regions[c.name] = r;
  }
  const lines = execFileSync(BIN, [join(OUT, 'segments'), ...files, '--levels', LEVELS.join(',')], { encoding: 'utf8', maxBuffer: 64 << 20 })
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Seg | Run);
  const rows: Array<Record<string, unknown>> = [];
  for (const c of conds) {
    for (const level of LEVELS) {
      const segs = lines.filter((l): l is Seg => l.type === 'segment' && l.file === c.name && l.level === level);
      const run = lines.find((l): l is Run => l.type === 'run' && l.file === c.name && l.level === level)!;
      const tracker = new NearVoiceTracker(() => 0);
      if (c.noiseOnly) tracker.learn({ voiceDbfs: -22, voicedMs: 1000 });
      let falseTriggers = 0;
      let noiseStt = 0;
      let unverified = 0;
      let perRun = 0;
      const hyp: Record<string, string[]> = {};
      const hypClean: Record<string, string[]> = {};
      const decisions: string[] = [];
      for (const s of segs) {
        const reg = regions[c.name]!.find((r) => s.startMs < r.endMs + 300 && s.endMs > r.startMs - 300);
        const a = analyseSpeech(chunkOf(s.light));
        const g = level === 'off' ? { ok: true as const } : gateUtterance(s.stats ?? undefined, level, tracker.level());
        const sent = a.hasSpeech && g.ok;
        if (!sent) {
          decisions.push(`${s.startMs}-${s.endMs}${reg ? '*' : ''}:drop(${g.ok ? 'no-voice' : g.why})`);
          continue;
        }
        if (perRun >= PER_RUN_STT && !reg) {
          unverified++;
          decisions.push(`${s.startMs}-${s.endMs}:unverified`);
          continue;
        }
        perRun++;
        // what the app sends: automatic gain, then (standard and stricter) the near-voice focus
        const sentPath = s.light.replace(/-light\.wav$/, '-sent.wav');
        let ch = normaliseSpeech(chunkOf(s.light), a).chunk;
        if (level !== 'off') ch = focusNearVoice(ch, level).chunk;
        writeFileSync(sentPath, Buffer.concat([wavHead(base64ToBytes(ch.dataBase64).length), Buffer.from(base64ToBytes(ch.dataBase64))]));
        const text = await stt(sentPath);
        if (text === null) {
          unverified++;
          continue;
        }
        const noise = level === 'off' ? oldNoise(text) : isNoiseTranscript(text, 'fr');
        if (!reg) noiseStt++;
        decisions.push(`${s.startMs}-${s.endMs}${reg ? '*' : ''}:${noise ? 'noise-text' : 'TEXT'}(${text.slice(0, 40)})`);
        if (noise || !text) continue;
        if (!reg) {
          falseTriggers++;
          continue;
        }
        if (s.stats) tracker.learn(s.stats);
        (hyp[reg.file] ??= []).push(text);
        if (s.clean && !argv.includes('--no-denoised') && (level === 'standard' || level === 'strict')) {
          const t2 = await stt(s.clean);
          if (t2 !== null) (hypClean[reg.file] ??= []).push(t2);
        }
      }
      const acc = (h: Record<string, string[]>) =>
        regions[c.name]!.length ? regions[c.name]!.map((r) => 1 - Math.min(1, wer(REF[r.file]!, (h[r.file] ?? []).join(' ')))).reduce((a, b) => a + b, 0) / regions[c.name]!.length : null;
      rows.push({
        condition: c.name,
        level,
        segments: segs.length,
        sttOnNoise: noiseStt,
        falseTriggers,
        unverified,
        wordAccuracy: acc(hyp),
        wordAccuracyDenoised: level === 'standard' || level === 'strict' ? acc(hypClean) : null,
        cpuPercent: run.cpuPercentOfOneCore,
        decisions,
        transcripts: hyp,
        transcriptsDenoised: hypClean,
      });
      console.log(`${c.name.padEnd(14)} ${level.padEnd(8)} segs ${segs.length} fts ${falseTriggers} sttNoise ${noiseStt} acc ${acc(hyp)?.toFixed(2) ?? '-'} cpu ${run.cpuPercentOfOneCore}%  ${decisions.join(' | ')}`);
    }
  }
  writeFileSync(join(OUT, 'results.json'), JSON.stringify({ sttCalls, rows }, null, 1));
  const pct = (x: unknown) => (typeof x === 'number' ? `${Math.round(x * 100)} %` : '–');
  const md = ['| condition | level | utterances cut | STT calls on noise | false triggers | word accuracy (sent audio) | word accuracy (denoised audio) | isolation CPU |', '|---|---|---|---|---|---|---|---|'];
  for (const r of rows) md.push(`| ${r.condition} | ${r.level} | ${r.segments} | ${r.sttOnNoise}${r.unverified ? ` (+${r.unverified} not checked)` : ''} | ${r.falseTriggers} | ${pct(r.wordAccuracy)} | ${pct(r.wordAccuracyDenoised)} | ${r.cpuPercent} % |`);
  writeFileSync(join(OUT, 'table.md'), `${md.join('\n')}\n\nSTT calls made: ${sttCalls}\n`);
  console.log(`STT calls made this run: ${sttCalls}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
