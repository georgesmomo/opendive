/// <reference types="node" />
/**
 * Small WAV toolbox for the real-audio rig (no ffmpeg/sox on the test machine).
 *
 *   tsx e2e/lib/wav-tool.ts stats <file.wav|file.pcm>            one JSON line: rate, channels, duration,
 *                                                                 RMS/peak dBFS (whole file and speech part),
 *                                                                 digital-silence gaps inside the sound
 *   tsx e2e/lib/wav-tool.ts shape <in> <out.wav> [--rate 48000] [--channels 2] [--gain-db -34]
 *                                  [--noise-db -62] [--lead-ms 600] [--trail-ms 1500] [--seed 1]
 *                                                                 resample / attenuate / add white noise /
 *                                                                 pad with (noisy) silence, 16-bit PCM out
 *   tsx e2e/lib/wav-tool.ts silence <out.wav> [--secs 6] [--noise-db -70] [--rate 48000] [--channels 2]
 *                                  [--burst-db -22] [--burst-every-ms 1200]   noise only (+ 300 ms bursts)
 *   tsx e2e/lib/wav-tool.ts concat <out.wav> <a.wav> <b.wav> ...  same format required
 *   tsx e2e/lib/wav-tool.ts coldstart <out.wav> [--sat-ms 340] [--polarity 1] [--tau-ms 190]
 *                                  [--total-ms 1400] [--noise-db -45]   the laptop mic's start-up transient
 *
 * `.pcm` input = raw 16-bit mono 24 kHz (OpenAI `response_format=pcm`).
 */
import { readFileSync, writeFileSync } from 'node:fs';

interface Audio {
  rate: number;
  channels: number;
  /** Interleaved, -1..1. */
  data: Float32Array;
}

function readAudio(path: string): Audio {
  const b = readFileSync(path);
  if (path.endsWith('.pcm')) {
    const n = b.length >> 1;
    const data = new Float32Array(n);
    for (let i = 0; i < n; i++) data[i] = b.readInt16LE(i * 2) / 32768;
    return { rate: 24000, channels: 1, data };
  }
  if (b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WAVE') throw new Error(`${path}: not a WAV file`);
  let off = 12;
  let rate = 0;
  let channels = 0;
  let bits = 0;
  let format = 0;
  while (off + 8 <= b.length) {
    const id = b.toString('latin1', off, off + 4);
    let size = b.readUInt32LE(off + 4);
    if (id === 'fmt ') {
      format = b.readUInt16LE(off + 8);
      channels = b.readUInt16LE(off + 10);
      rate = b.readUInt32LE(off + 12);
      bits = b.readUInt16LE(off + 22);
    } else if (id === 'data') {
      if (size === 0xffffffff || off + 8 + size > b.length) size = b.length - off - 8;
      const bytes = b.subarray(off + 8, off + 8 + size);
      const fmt = format === 0xfffe ? (bits === 32 ? 3 : 1) : format;
      let data: Float32Array;
      if (fmt === 3 && bits === 32) {
        data = new Float32Array(bytes.length >> 2);
        for (let i = 0; i < data.length; i++) data[i] = bytes.readFloatLE(i * 4);
      } else if (fmt === 1 && bits === 16) {
        data = new Float32Array(bytes.length >> 1);
        for (let i = 0; i < data.length; i++) data[i] = bytes.readInt16LE(i * 2) / 32768;
      } else if (fmt === 1 && bits === 32) {
        data = new Float32Array(bytes.length >> 2);
        for (let i = 0; i < data.length; i++) data[i] = bytes.readInt32LE(i * 4) / 2147483648;
      } else if (fmt === 1 && bits === 24) {
        data = new Float32Array(Math.floor(bytes.length / 3));
        for (let i = 0; i < data.length; i++) data[i] = bytes.readIntLE(i * 3, 3) / 8388608;
      } else throw new Error(`${path}: unsupported WAV format ${format}/${bits} bits`);
      return { rate, channels, data };
    }
    off += 8 + size + (size & 1);
  }
  throw new Error(`${path}: no data chunk`);
}

function writeWav(path: string, a: Audio): void {
  const n = a.data.length;
  const out = Buffer.alloc(44 + n * 2);
  out.write('RIFF', 0, 'latin1');
  out.writeUInt32LE(36 + n * 2, 4);
  out.write('WAVE', 8, 'latin1');
  out.write('fmt ', 12, 'latin1');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(a.channels, 22);
  out.writeUInt32LE(a.rate, 24);
  out.writeUInt32LE(a.rate * a.channels * 2, 28);
  out.writeUInt16LE(a.channels * 2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 'latin1');
  out.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(a.data[i]! * 32767))), 44 + i * 2);
  writeFileSync(path, out);
}

function mono(a: Audio): Float32Array {
  if (a.channels === 1) return a.data;
  const frames = Math.floor(a.data.length / a.channels);
  const m = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let s = 0;
    for (let c = 0; c < a.channels; c++) s += a.data[f * a.channels + c]!;
    m[f] = s / a.channels;
  }
  return m;
}

const db = (x: number) => (x <= 1e-7 ? -140 : 20 * Math.log10(x));

function stats(path: string) {
  const a = readAudio(path);
  const m = mono(a);
  const frames = m.length;
  let sum = 0;
  let peak = 0;
  let mean = 0;
  for (const s of m) mean += s;
  mean /= Math.max(1, frames);
  for (const s of m) {
    sum += (s - mean) * (s - mean);
    peak = Math.max(peak, Math.abs(s));
  }
  // Left/right correlation of a stereo file (−1 = opposite phase: averaging cancels the signal).
  let lr = 0;
  if (a.channels === 2) {
    let sl = 0;
    let sr = 0;
    let slr = 0;
    for (let f = 0; f < frames; f++) {
      const l = a.data[2 * f]!;
      const r = a.data[2 * f + 1]!;
      sl += l * l;
      sr += r * r;
      slr += l * r;
    }
    lr = sl && sr ? slr / Math.sqrt(sl * sr) : 0;
  }
  // 20 ms windows: loudest-window based "speech" threshold (-25 dB under the loudest window).
  const win = Math.max(1, Math.round(a.rate * 0.02));
  const levels: number[] = [];
  for (let i = 0; i + win <= frames; i += win) {
    let e = 0;
    for (let j = i; j < i + win; j++) e += m[j]! * m[j]!;
    levels.push(Math.sqrt(e / win));
  }
  const loud = levels.length ? Math.max(...levels) : 0;
  const active = levels.filter((l) => db(l) > db(loud) - 25 && db(l) > -75);
  const activeRms = active.length ? Math.sqrt(active.reduce((n, l) => n + l * l, 0) / active.length) : 0;
  // Gaps of digital silence (exact zeros ≥ 5 ms) between the first and last non-zero sample:
  // what an underrun leaves in a recording of the output.
  let first = -1;
  let last = -1;
  for (let i = 0; i < frames; i++) {
    if (Math.abs(m[i]!) > 1 / 32768) {
      if (first < 0) first = i;
      last = i;
    }
  }
  let gaps = 0;
  let shortGaps = 0;
  let longestGapMs = 0;
  /** "<ms after the first sound>+<gap ms>" */
  const gapList: string[] = [];
  let run = 0;
  const minRun = Math.round(a.rate * 0.005);
  for (let i = Math.max(0, first); i <= last; i++) {
    if (Math.abs(m[i]!) <= 1 / 32768) run++;
    else {
      if (run >= minRun) {
        gaps++;
        // 10 ms … 1 s: a hole inside a sentence (the under-runs of the first manual test left 80 to
        // 125 ms holes), not the pause between two answers. Shorter zero runs (once 6 ms, with no
        // under-run reported by the app) are counted in zeroGaps only: jitter of the test rig.
        if (run < a.rate && run >= a.rate / 100) shortGaps++;
        longestGapMs = Math.max(longestGapMs, (run / a.rate) * 1000);
        if (gapList.length < 8) gapList.push(`${Math.round(((i - run - first) / a.rate) * 1000)}+${Math.round((run / a.rate) * 1000)}`);
      }
      run = 0;
    }
  }
  const r = {
    file: path,
    rate: a.rate,
    channels: a.channels,
    durationMs: Math.round((frames / a.rate) * 1000),
    rmsDbfs: +db(Math.sqrt(sum / Math.max(1, frames))).toFixed(1),
    peakDbfs: +db(peak).toFixed(1),
    dcOffset: +mean.toFixed(5),
    ...(a.channels === 2 ? { lrCorrelation: +lr.toFixed(3) } : {}),
    speechRmsDbfs: +db(activeRms).toFixed(1),
    activeMs: active.length * 20,
    soundStartMs: first < 0 ? -1 : Math.round((first / a.rate) * 1000),
    soundEndMs: last < 0 ? -1 : Math.round((last / a.rate) * 1000),
    zeroGaps: gaps,
    longestZeroGapMs: Math.round(longestGapMs),
    zeroGapsAt: gapList.join(' '),
    shortZeroGaps: shortGaps,
  };
  console.log(JSON.stringify(r));
}

/** Deterministic white noise. */
function rng(seed: number) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x / 4294967296 - 0.5;
  };
}

/** Windowed-sinc resampling of a mono buffer (test-signal quality). */
function resampleMono(x: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return x;
  const ratio = to / from;
  const n = Math.floor(x.length * ratio);
  const y = new Float32Array(n);
  const cutoff = Math.min(1, ratio) * 0.95;
  const half = 16;
  for (let i = 0; i < n; i++) {
    const t = i / ratio;
    const c = Math.floor(t);
    let acc = 0;
    let wsum = 0;
    for (let k = c - half + 1; k <= c + half; k++) {
      if (k < 0 || k >= x.length) continue;
      const d = t - k;
      const s = d === 0 ? 1 : Math.sin(Math.PI * d * cutoff) / (Math.PI * d * cutoff);
      const w = 0.42 + 0.5 * Math.cos((Math.PI * d) / half) + 0.08 * Math.cos((2 * Math.PI * d) / half);
      acc += x[k]! * s * w;
      wsum += s * w;
    }
    y[i] = wsum ? acc / wsum : 0;
  }
  return y;
}

function opt(args: string[], name: string, def: number): number {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? Number(args[i + 1]) : def;
}

function shape(inPath: string, outPath: string, args: string[]) {
  const a = readAudio(inPath);
  const rate = opt(args, 'rate', 48000);
  const channels = opt(args, 'channels', 2);
  const gain = 10 ** (opt(args, 'gain-db', 0) / 20);
  const noiseDb = opt(args, 'noise-db', -140);
  const noise = noiseDb <= -139 ? 0 : 10 ** (noiseDb / 20) * Math.sqrt(12); // uniform → RMS = 10^(dB/20)
  const lead = Math.round((opt(args, 'lead-ms', 600) / 1000) * rate);
  const trail = Math.round((opt(args, 'trail-ms', 1500) / 1000) * rate);
  const rnd = rng(opt(args, 'seed', 1));
  const m = resampleMono(mono(a), a.rate, rate);
  const frames = lead + m.length + trail;
  const data = new Float32Array(frames * channels);
  for (let f = 0; f < frames; f++) {
    const s = f >= lead && f - lead < m.length ? m[f - lead]! * gain : 0;
    for (let c = 0; c < channels; c++) data[f * channels + c] = s + noise * rnd();
  }
  writeWav(outPath, { rate, channels, data });
  stats(outPath);
}

function silence(outPath: string, args: string[]) {
  const rate = opt(args, 'rate', 48000);
  const channels = opt(args, 'channels', 2);
  const frames = Math.round(opt(args, 'secs', 6) * rate);
  const noiseDb = opt(args, 'noise-db', -70);
  const noise = noiseDb <= -139 ? 0 : 10 ** (noiseDb / 20) * Math.sqrt(12);
  const rnd = rng(opt(args, 'seed', 7));
  // --burst-db: louder noise bursts (keyboard, fan, door…) of 300 ms every --burst-every-ms.
  const burstDb = opt(args, 'burst-db', -140);
  const burst = burstDb <= -139 ? 0 : 10 ** (burstDb / 20) * Math.sqrt(12);
  const every = Math.round((opt(args, 'burst-every-ms', 1200) / 1000) * rate);
  const blen = Math.round(0.3 * rate);
  const data = new Float32Array(frames * channels);
  for (let f = 0; f < frames; f++) {
    const amp = burst && f % every >= every - blen ? burst : noise;
    for (let c = 0; c < channels; c++) data[f * channels + c] = amp * rnd();
  }
  writeWav(outPath, { rate, channels, data });
  stats(outPath);
}

/**
 * The start-up transient of the user's laptop microphone (Realtek ALC257, measured through the
 * app's own capture path on 6 cold starts out of 6 after ≥ 3 s of idle — the codec powers down
 * after 1 s, `snd_hda_intel power_save=1`): the first samples sit at full scale (+1.0 or -1.0) for
 * 90 to 350 ms, then the offset decays exponentially (time constant ≈ 190 ms, below -20 dBFS after
 * ≈ 650 ms). Written in 32-bit float so the full-scale part is really at ±1.0 (and above: the
 * user's log showed +0.7 dBFS peaks).
 */
function coldstart(outPath: string, args: string[]) {
  const rate = opt(args, 'rate', 48000);
  const channels = opt(args, 'channels', 2);
  const satMs = opt(args, 'sat-ms', 340);
  const tauMs = opt(args, 'tau-ms', 190);
  const totalMs = opt(args, 'total-ms', 1400);
  const polarity = opt(args, 'polarity', 1) >= 0 ? 1 : -1;
  const level = 10 ** (opt(args, 'level-db', 0.7) / 20);
  const noiseDb = opt(args, 'noise-db', -45);
  const noise = noiseDb <= -139 ? 0 : 10 ** (noiseDb / 20) * Math.sqrt(12);
  const rnd = rng(opt(args, 'seed', 3));
  const frames = Math.round((totalMs / 1000) * rate);
  const sat = Math.round((satMs / 1000) * rate);
  const tau = (tauMs / 1000) * rate;
  const data = new Float32Array(frames * channels);
  for (let f = 0; f < frames; f++) {
    const dc = f < sat ? level : 0.95 * Math.exp(-(f - sat) / tau);
    for (let c = 0; c < channels; c++) data[f * channels + c] = polarity * dc + (f < sat ? 0 : noise * rnd());
  }
  writeWavFloat(outPath, { rate, channels, data });
  stats(outPath);
}

function writeWavFloat(path: string, a: Audio): void {
  const n = a.data.length;
  const out = Buffer.alloc(44 + n * 4);
  out.write('RIFF', 0, 'latin1');
  out.writeUInt32LE(36 + n * 4, 4);
  out.write('WAVE', 8, 'latin1');
  out.write('fmt ', 12, 'latin1');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(3, 20);
  out.writeUInt16LE(a.channels, 22);
  out.writeUInt32LE(a.rate, 24);
  out.writeUInt32LE(a.rate * a.channels * 4, 28);
  out.writeUInt16LE(a.channels * 4, 32);
  out.writeUInt16LE(32, 34);
  out.write('data', 36, 'latin1');
  out.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) out.writeFloatLE(a.data[i]!, 44 + i * 4);
  writeFileSync(path, out);
}

/**
 * `squeeze <in> <out.wav>`: keeps the sound and drops every stretch of near-silence (< -55 dBFS
 * over 20 ms) longer than 400 ms down to 400 ms. A recording of the speaker that is mostly silence
 * makes Whisper invent text ("…est Omm. …est Omm."); the round-trip only needs the speech.
 */
function squeeze(inPath: string, outPath: string) {
  const a = readAudio(inPath);
  const m = mono(a);
  const win = Math.max(1, Math.round(a.rate * 0.02));
  const keepQuiet = Math.round(0.4 * a.rate);
  const out: number[] = [];
  let quiet = 0;
  for (let i = 0; i < m.length; i += win) {
    const seg = m.subarray(i, Math.min(m.length, i + win));
    let e = 0;
    for (const s of seg) e += s * s;
    const loud = db(Math.sqrt(e / Math.max(1, seg.length))) > -55;
    quiet = loud ? 0 : quiet + seg.length;
    if (loud || quiet <= keepQuiet) for (const s of seg) out.push(s);
  }
  writeWav(outPath, { rate: a.rate, channels: 1, data: Float32Array.from(out) });
  stats(outPath);
}

function concat(outPath: string, inputs: string[]) {
  const parts = inputs.map(readAudio);
  const { rate, channels } = parts[0]!;
  if (parts.some((p) => p.rate !== rate || p.channels !== channels)) throw new Error('concat: inputs differ in rate/channels');
  const total = parts.reduce((n, p) => n + p.data.length, 0);
  const data = new Float32Array(total);
  let o = 0;
  for (const p of parts) {
    data.set(p.data, o);
    o += p.data.length;
  }
  writeWav(outPath, { rate, channels, data });
  stats(outPath);
}

const [cmd, a1, a2, ...rest] = process.argv.slice(2);
try {
  if (cmd === 'stats' && a1) stats(a1);
  else if (cmd === 'shape' && a1 && a2) shape(a1, a2, rest);
  else if (cmd === 'silence' && a1) silence(a1, [a2 ?? '', ...rest].filter(Boolean));
  else if (cmd === 'concat' && a1 && a2) concat(a1, [a2, ...rest]);
  else if (cmd === 'squeeze' && a1 && a2) squeeze(a1, a2);
  else if (cmd === 'coldstart' && a1) coldstart(a1, [a2 ?? '', ...rest].filter(Boolean));
  else {
    console.error('usage: wav-tool.ts stats <f> | shape <in> <out> [opts] | silence <out> [opts] | concat <out> <in…>');
    process.exit(2);
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
