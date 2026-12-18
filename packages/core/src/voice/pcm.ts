/**
 * PCM helpers without Node APIs (run in the webview and in Node): base64 ⇄ bytes, 16-bit PCM,
 * WAV encode/parse (including incremental parsing of a streamed WAV body).
 */
import type { PcmChunk } from '../contracts/platform';

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INV = (() => {
  const t = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64.length; i++) t[B64.charCodeAt(i)] = i;
  t['-'.charCodeAt(0)] = 62; // base64url tolerance
  t['_'.charCodeAt(0)] = 63;
  return t;
})();

export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + B64[n & 63]!;
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i]! << 16;
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + '==';
  } else if (rest === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + '=';
  }
  return out;
}

export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[\s=]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let buf = 0;
  let bits = 0;
  let o = 0;
  for (let i = 0; i < clean.length; i++) {
    const c = clean.charCodeAt(i);
    const v = c < 128 ? B64_INV[c]! : -1;
    if (v < 0) throw new Error('Invalid base64 audio data');
    buf = (buf << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (buf >> bits) & 0xff;
    }
  }
  return out.subarray(0, o);
}

/** Bytes of 16-bit little-endian PCM → samples. A trailing odd byte is ignored. */
export function bytesToInt16(bytes: Uint8Array): Int16Array {
  const n = bytes.length >> 1;
  const out = new Int16Array(n);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, n * 2);
  for (let i = 0; i < n; i++) out[i] = dv.getInt16(i * 2, true);
  return out;
}

export function int16ToBytes(samples: Int16Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) dv.setInt16(i * 2, samples[i]!, true);
  return out;
}

export function pcmChunkFromBytes(bytes: Uint8Array, sampleRate: number): PcmChunk {
  return { sampleRate, dataBase64: bytesToBase64(bytes) };
}

export function pcmChunkFromInt16(samples: Int16Array, sampleRate: number): PcmChunk {
  return pcmChunkFromBytes(int16ToBytes(samples), sampleRate);
}

/** Raw PCM bytes of a chunk (a base64 WAV payload is unwrapped). */
export function chunkBytes(chunk: PcmChunk): { bytes: Uint8Array; sampleRate: number } {
  const raw = base64ToBytes(chunk.dataBase64);
  if (isWav(raw)) {
    const w = parseWav(raw);
    return { bytes: w.data, sampleRate: w.sampleRate };
  }
  return { bytes: raw, sampleRate: chunk.sampleRate };
}

export function chunkDurationMs(chunk: PcmChunk): number {
  const b = base64ToBytes(chunk.dataBase64);
  if (isWav(b)) {
    const w = parseWav(b);
    return (w.data.length / 2 / w.sampleRate) * 1000;
  }
  return chunk.sampleRate > 0 ? (b.length / 2 / chunk.sampleRate) * 1000 : 0;
}

/** Concatenates chunks of the same rate (rates are assumed equal; the first one wins). */
export function concatChunks(chunks: PcmChunk[]): PcmChunk | null {
  if (chunks.length === 0) return null;
  const parts = chunks.map(chunkBytes);
  const total = parts.reduce((n, p) => n + p.bytes.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p.bytes, o);
    o += p.bytes.length;
  }
  return pcmChunkFromBytes(out, parts[0]!.sampleRate);
}

export function isWav(b: Uint8Array): boolean {
  return b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x41 && b[10] === 0x56 && b[11] === 0x45;
}

/** Mono 16-bit WAV file bytes for PCM bytes. */
export function wavFromPcm(pcm: Uint8Array, sampleRate: number): Uint8Array {
  const out = new Uint8Array(44 + pcm.length);
  const dv = new DataView(out.buffer);
  const str = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[o + i] = s.charCodeAt(i);
  };
  str(0, 'RIFF');
  dv.setUint32(4, 36 + pcm.length, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, 1, true); // mono
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  str(36, 'data');
  dv.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}

export function wavFromChunk(chunk: PcmChunk): Uint8Array {
  const { bytes, sampleRate } = chunkBytes(chunk);
  return wavFromPcm(bytes, sampleRate);
}

export interface WavHeader {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  /** Offset of the PCM data. */
  dataOffset: number;
}

/** Parses a WAV header; returns null when more bytes are needed. Throws on unsupported formats. */
export function parseWavHeader(b: Uint8Array): WavHeader | null {
  if (b.length < 12) return null;
  if (!isWav(b)) throw new Error('Not a WAV stream');
  const dv = new DataView(b.buffer, b.byteOffset, b.length);
  let off = 12;
  let fmt: Omit<WavHeader, 'dataOffset'> | null = null;
  while (off + 8 <= b.length) {
    const id = String.fromCharCode(b[off]!, b[off + 1]!, b[off + 2]!, b[off + 3]!);
    const size = dv.getUint32(off + 4, true);
    if (id === 'fmt ') {
      if (off + 8 + 16 > b.length) return null;
      const format = dv.getUint16(off + 8, true);
      const channels = dv.getUint16(off + 10, true);
      const sampleRate = dv.getUint32(off + 12, true);
      const bitsPerSample = dv.getUint16(off + 22, true);
      if ((format !== 1 && format !== 0xfffe) || bitsPerSample !== 16) {
        throw new Error(`Unsupported WAV format (format ${format}, ${bitsPerSample} bits): 16-bit PCM expected`);
      }
      fmt = { sampleRate, channels, bitsPerSample };
    } else if (id === 'data') {
      if (!fmt) throw new Error('WAV data before fmt chunk');
      return { ...fmt, dataOffset: off + 8 };
    }
    // Streamed WAVs often carry 0xFFFFFFFF sizes for RIFF/data; other chunks have real sizes.
    off += 8 + size + (size & 1);
  }
  return null;
}

/** Whole WAV → mono 16-bit PCM bytes (multi-channel is down-mixed). */
export function parseWav(b: Uint8Array): { sampleRate: number; data: Uint8Array } {
  const h = parseWavHeader(b);
  if (!h) throw new Error('Truncated WAV data');
  const data = b.subarray(h.dataOffset);
  return { sampleRate: h.sampleRate, data: h.channels > 1 ? downmixBytes(data, h.channels) : data.subarray(0, data.length & ~1) };
}

function downmixBytes(data: Uint8Array, channels: number): Uint8Array {
  const s = bytesToInt16(data);
  const frames = Math.floor(s.length / channels);
  const out = new Int16Array(frames);
  for (let f = 0; f < frames; f++) {
    let acc = 0;
    for (let c = 0; c < channels; c++) acc += s[f * channels + c]!;
    out[f] = Math.round(acc / channels);
  }
  return int16ToBytes(out);
}

/**
 * Turns a streamed HTTP body (raw 16-bit PCM or a WAV file) into PCM chunks as bytes arrive.
 * Keeps sample alignment across network chunks.
 */
export class PcmStreamDecoder {
  private head: Uint8Array = new Uint8Array(0);
  private header: WavHeader | null = null;
  private mode: 'unknown' | 'wav' | 'raw' = 'unknown';
  private carry: Uint8Array = new Uint8Array(0);

  constructor(private readonly rawSampleRate: number) {}

  /** Returns 0 or 1 chunk for these bytes. */
  push(bytes: Uint8Array): PcmChunk[] {
    if (this.mode === 'unknown') {
      this.head = concat(this.head, bytes);
      if (this.head.length < 12) return [];
      this.mode = isWav(this.head) ? 'wav' : 'raw';
      bytes = this.head;
      this.head = new Uint8Array(0);
      if (this.mode === 'raw') return this.emit(bytes);
    }
    if (this.mode === 'wav' && !this.header) {
      this.head = concat(this.head, bytes);
      const h = parseWavHeader(this.head);
      if (!h) return [];
      this.header = h;
      if (h.channels !== 1) throw new Error('Only mono WAV streams are supported');
      bytes = this.head.subarray(h.dataOffset);
      this.head = new Uint8Array(0);
    }
    return this.emit(bytes);
  }

  /** Flushes a pending (≤ 11 bytes) raw head. */
  end(): PcmChunk[] {
    if (this.mode === 'unknown' && this.head.length >= 2) {
      this.mode = 'raw';
      const b = this.head;
      this.head = new Uint8Array(0);
      return this.emit(b);
    }
    return [];
  }

  get sampleRate(): number {
    return this.header?.sampleRate ?? this.rawSampleRate;
  }

  private emit(bytes: Uint8Array): PcmChunk[] {
    const all = concat(this.carry, bytes);
    const even = all.length & ~1;
    this.carry = all.slice(even);
    if (even === 0) return [];
    return [pcmChunkFromBytes(all.subarray(0, even), this.sampleRate)];
  }
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
