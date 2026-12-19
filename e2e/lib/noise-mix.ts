/// <reference types="node" />
/**
 * Noisy test signals for the voice isolation (bench + scenario 13 noisy cases). Deterministic.
 *
 *   tsx e2e/lib/noise-mix.ts mix <out.wav> --bg <kind> --bg-db <dBFS> --secs <s> [--channels 2] [--seed 1]
 *        [--speech <file.wav>@<atMs>@<voiceDbfs>]...      → prints JSON: { regions: [{file,startMs,endMs}] }
 *
 * Background kinds (level = RMS of the background, or the active level of its voices):
 *   quiet     white noise (a quiet room)                 fan     pink noise (a fan, a hood, traffic)
 *   room      the user's measured laptop-mic room: -41 dBFS hiss + broadband bursts (door, chair…)
 *   keyboard  typing: 6–10 keystrokes a second, short resonant clicks (level = click peak level)
 *   music     instrumental: chords, bass, hi-hat (no vocals)
 *   tv        one far voice (another person / a TV across the room): low-passed + reverberated
 *   babble    three far voices at once (a café, an open space)
 *   none      digital silence
 * Speech is placed so that its ACTIVE level (20 ms frames within 30 dB of its loudest) equals
 * the given dBFS (the user's voice measured −21…−23 dBFS at the internal microphone).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const RATE = 48000;
const HERE = dirname(fileURLToPath(import.meta.url));
export const FX = join(HERE, '..', 'fixtures', 'isolation');

export function rng(seed: number) {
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

export function readMono(path: string): Float32Array {
  const b = readFileSync(path);
  let off = 12;
  let rate = 0;
  let ch = 1;
  let bits = 16;
  while (off + 8 <= b.length) {
    const id = b.toString('latin1', off, off + 4);
    let size = b.readUInt32LE(off + 4);
    if (id === 'fmt ') {
      ch = b.readUInt16LE(off + 10);
      rate = b.readUInt32LE(off + 12);
      bits = b.readUInt16LE(off + 22);
    } else if (id === 'data') {
      if (off + 8 + size > b.length) size = b.length - off - 8;
      if (bits !== 16) throw new Error(`${path}: only 16-bit WAV`);
      const frames = Math.floor(size / 2 / ch);
      const m = new Float32Array(frames);
      for (let f = 0; f < frames; f++) {
        let s = 0;
        for (let c = 0; c < ch; c++) s += b.readInt16LE(off + 8 + (f * ch + c) * 2) / 32768;
        m[f] = s / ch;
      }
      return resample(m, rate, RATE);
    }
    off += 8 + size + (size & 1);
  }
  throw new Error(`${path}: no data`);
}

/** Windowed-sinc resampling (test-signal quality). */
export function resample(x: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return x;
  const ratio = to / from;
  const n = Math.floor(x.length * ratio);
  const y = new Float32Array(n);
  const cutoff = Math.min(1, ratio) * 0.95;
  const half = 12;
  for (let i = 0; i < n; i++) {
    const t = i / ratio;
    const c = Math.floor(t);
    let acc = 0;
    let ws = 0;
    for (let k = c - half + 1; k <= c + half; k++) {
      if (k < 0 || k >= x.length) continue;
      const d = t - k;
      const s = d === 0 ? 1 : Math.sin(Math.PI * d * cutoff) / (Math.PI * d * cutoff);
      const w = 0.42 + 0.5 * Math.cos((Math.PI * d) / half) + 0.08 * Math.cos((2 * Math.PI * d) / half);
      acc += x[k]! * s * w;
      ws += s * w;
    }
    y[i] = ws ? acc / ws : 0;
  }
  return y;
}

export function writeWav(path: string, x: Float32Array, channels = 1, rate = RATE): void {
  const n = x.length;
  const out = Buffer.alloc(44 + n * 2 * channels);
  out.write('RIFF', 0, 'latin1');
  out.writeUInt32LE(36 + n * 2 * channels, 4);
  out.write('WAVE', 8, 'latin1');
  out.write('fmt ', 12, 'latin1');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(channels, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * channels * 2, 28);
  out.writeUInt16LE(channels * 2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 'latin1');
  out.writeUInt32LE(n * 2 * channels, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.max(-32768, Math.min(32767, Math.round(x[i]! * 32767)));
    for (let c = 0; c < channels; c++) out.writeInt16LE(v, 44 + (i * channels + c) * 2);
  }
  writeFileSync(path, out);
}

const dbToAmp = (db: number) => 10 ** (db / 20);
const rmsOf = (x: Float32Array) => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / Math.max(1, x.length));

/** RMS of the 20 ms frames within 30 dB of the loudest one (what a listener calls the voice level). */
export function activeRms(x: Float32Array): number {
  const f = Math.round(RATE * 0.02);
  const lv: number[] = [];
  for (let o = 0; o + f <= x.length; o += f) lv.push(rmsOf(x.subarray(o, o + f)));
  const top = Math.max(...lv, 1e-9);
  const act = lv.filter((l) => l > top * 10 ** (-30 / 20));
  return Math.sqrt(act.reduce((a, l) => a + l * l, 0) / Math.max(1, act.length));
}

function scaleTo(x: Float32Array, db: number, active = true): Float32Array {
  const r = active ? activeRms(x) : rmsOf(x);
  const g = r > 0 ? dbToAmp(db) / r : 0;
  return x.map((v) => v * g);
}

/** One-pole low-pass + a few early reflections + a diffuse tail: a voice 3–4 m away. */
export function farVoice(x: Float32Array, seed = 3): Float32Array {
  const a = Math.exp((-2 * Math.PI * 2500) / RATE);
  const lp = new Float32Array(x.length);
  let y = 0;
  for (let i = 0; i < x.length; i++) lp[i] = y = (1 - a) * x[i]! + a * y;
  const tail = Math.round(RATE * 0.6);
  const out = new Float32Array(x.length + tail);
  const taps: Array<[number, number]> = [
    [0, 0.6],
    [0.011, 0.45],
    [0.023, 0.35],
    [0.037, 0.3],
    [0.051, 0.22],
  ];
  for (const [d, g] of taps) {
    const k = Math.round(d * RATE);
    for (let i = 0; i < lp.length; i++) out[i + k]! += lp[i]! * g;
  }
  // diffuse tail: noise-modulated exponential decay convolved sparsely
  const r = rng(seed);
  for (let t = 0; t < 40; t++) {
    const k = Math.round(RATE * (0.06 + r() * 0.5 + 0.25));
    const g = 0.18 * Math.exp(-k / (RATE * 0.18)) * (r() > 0 ? 1 : -1);
    for (let i = 0; i < lp.length && i + k < out.length; i++) out[i + k]! += lp[i]! * g;
  }
  return out;
}

function loopTo(x: Float32Array, n: number, gapS = 0.6): Float32Array {
  const out = new Float32Array(n);
  const gap = Math.round(gapS * RATE);
  for (let o = 0; o < n; o += x.length + gap) out.set(x.subarray(0, Math.min(x.length, n - o)), o);
  return out;
}

export type Background = 'quiet' | 'fan' | 'room' | 'keyboard' | 'music' | 'tv' | 'babble' | 'none';

export function background(kind: Background, secs: number, db: number, seed = 1): Float32Array {
  const n = Math.round(secs * RATE);
  const r = rng(seed);
  const out = new Float32Array(n);
  switch (kind) {
    case 'none':
      return out;
    case 'quiet': {
      for (let i = 0; i < n; i++) out[i] = r();
      return scaleTo(out, db, false);
    }
    case 'fan': {
      // Paul Kellet's pink filter + a 120 Hz hum
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < n; i++) {
        const w = r();
        b0 = 0.99886 * b0 + w * 0.0555179;
        b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.969 * b2 + w * 0.153852;
        b3 = 0.8665 * b3 + w * 0.3104856;
        b4 = 0.55 * b4 + w * 0.5329522;
        b5 = -0.7616 * b5 - w * 0.016898;
        out[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362 + 0.05 * Math.sin((2 * Math.PI * 120 * i) / RATE);
        b6 = w * 0.115926;
      }
      return scaleTo(out, db, false);
    }
    case 'room': {
      // the user's room: steady hiss at `db`, a broadband burst (-16 dB above) every 0.8–2.5 s
      for (let i = 0; i < n; i++) out[i] = r() * dbToAmp(db) * Math.sqrt(12);
      let t = Math.round(RATE * 0.5);
      while (t < n) {
        const len = Math.round(RATE * (0.08 + (r() + 0.5) * 0.25));
        const amp = dbToAmp(db + 16) * Math.sqrt(12);
        for (let i = 0; i < len && t + i < n; i++) out[t + i]! += r() * amp * Math.exp(-i / (len * 0.4));
        t += Math.round(RATE * (0.8 + (r() + 0.5) * 1.7));
      }
      return out;
    }
    case 'keyboard': {
      let t = Math.round(RATE * 0.2);
      const peak = dbToAmp(db);
      while (t < n) {
        // a keystroke: press click + release click, resonant (2.5–4 kHz), 4–8 ms
        for (const [d, g] of [[0, 1], [0.05 + (r() + 0.5) * 0.04, 0.6]] as Array<[number, number]>) {
          const f0 = 2500 + (r() + 0.5) * 1500;
          const len = Math.round(RATE * (0.004 + (r() + 0.5) * 0.004));
          const s = t + Math.round(d * RATE);
          for (let i = 0; i < len * 4 && s + i < n; i++) {
            const env = Math.exp(-i / len);
            out[s + i]! += peak * g * env * (0.6 * Math.sin((2 * Math.PI * f0 * i) / RATE) + 0.8 * r());
          }
        }
        // space bar / pauses between words
        t += Math.round(RATE * (r() > 0.35 ? 0.1 + (r() + 0.5) * 0.08 : 0.35 + (r() + 0.5) * 0.4));
      }
      return out;
    }
    case 'music': {
      const chords = [
        [220, 277.2, 329.6],
        [174.6, 220, 261.6],
        [196, 246.9, 293.7],
        [164.8, 207.7, 246.9],
      ];
      const beat = 0.5;
      for (let i = 0; i < n; i++) {
        const tt = i / RATE;
        const bar = Math.floor(tt / (beat * 4)) % chords.length;
        const inBeat = (tt % beat) / beat;
        let v = 0;
        for (const f of chords[bar]!) {
          for (let h = 1; h <= 4; h++) v += (Math.sin(2 * Math.PI * f * h * tt) / h) * Math.exp(-inBeat * 2.2);
        }
        v += 1.2 * Math.sin(2 * Math.PI * (chords[bar]![0]! / 2) * tt) * Math.exp(-inBeat * 3);
        const hat = (tt % (beat / 2)) / (beat / 2);
        v += 0.5 * r() * Math.exp(-hat * 40);
        out[i] = v;
      }
      return scaleTo(out, db, false);
    }
    case 'tv': {
      const v = farVoice(readMono(join(FX, 'tv-1.wav')), seed);
      const v2 = farVoice(readMono(join(FX, 'tv-2.wav')), seed + 1);
      const both = new Float32Array(v.length + v2.length + RATE);
      both.set(v, 0);
      both.set(v2, v.length + Math.round(RATE * 0.8));
      return scaleTo(loopTo(both, n), db);
    }
    case 'babble': {
      const vs = ['tv-1', 'tv-2', 'tv-3'].map((f, k) => scaleTo(farVoice(readMono(join(FX, `${f}.wav`)), seed + k), 0));
      vs.forEach((v, k) => {
        const l = loopTo(v, n + RATE * 3, 0.3 + k * 0.2);
        const off = Math.round(RATE * (0.4 + k * 0.9));
        for (let i = 0; i < n; i++) out[i]! += l[i + off]!;
      });
      return scaleTo(out, db);
    }
  }
}

export interface Region {
  file: string;
  startMs: number;
  endMs: number;
}

/** Places `speech` (active level `db`) at `atMs`; returns its region (first..last active frame). */
export function place(dst: Float32Array, speech: Float32Array, atMs: number, db: number, file = ''): Region {
  const s = scaleTo(speech, db);
  const at = Math.round((atMs / 1000) * RATE);
  for (let i = 0; i < s.length && at + i < dst.length; i++) dst[at + i]! += s[i]!;
  const f = Math.round(RATE * 0.02);
  const top = activeRms(s) * 10 ** (-25 / 20);
  let first = -1;
  let last = -1;
  for (let o = 0, k = 0; o + f <= s.length; o += f, k++) {
    if (rmsOf(s.subarray(o, o + f)) > top) {
      if (first < 0) first = k;
      last = k;
    }
  }
  return { file, startMs: Math.round(atMs + first * 20), endMs: Math.round(atMs + (last + 1) * 20) };
}

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

function main() {
  const [cmd, out, ...args] = process.argv.slice(2);
  if (cmd !== 'mix' || !out) {
    console.error('usage: noise-mix.ts mix <out.wav> --bg <kind> --bg-db <dBFS> --secs <s> [--channels 2] [--seed 1] [--speech file@atMs@dB]...');
    process.exit(2);
  }
  const secs = Number(arg(args, 'secs') ?? 10);
  const bg = background((arg(args, 'bg') ?? 'quiet') as Background, secs, Number(arg(args, 'bg-db') ?? -50), Number(arg(args, 'seed') ?? 1));
  const regions: Region[] = [];
  for (let i = 0; i < args.length; i++) {
    // --speech: a near voice as recorded; --far-speech: the same through farVoice (across the room)
    if (args[i] !== '--speech' && args[i] !== '--far-speech') continue;
    // file@atMs@dB[@fadeDb]: fadeDb = the take trails off, its gain falling by that much to its end
    const [file, at, db, fade] = args[i + 1]!.split('@');
    const path = file!.includes('/') ? file! : join(FX, `${file}.wav`);
    let s = readMono(path);
    if (fade) {
      const f = Number(fade);
      const n = s.length;
      s = s.map((v, k) => v * 10 ** ((-f * (k / n)) / 20));
    }
    regions.push(place(bg, args[i] === '--far-speech' ? farVoice(s) : s, Number(at), Number(db), file));
  }
  let peak = 0;
  for (const v of bg) peak = Math.max(peak, Math.abs(v));
  if (peak > 0.98) for (let i = 0; i < bg.length; i++) bg[i] = (bg[i]! * 0.98) / peak;
  writeWav(out, bg, Number(arg(args, 'channels') ?? 1));
  console.log(JSON.stringify({ out, secs, regions, peakDbfs: Math.round(200 * Math.log10(Math.max(peak, 1e-9))) / 10 }));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
